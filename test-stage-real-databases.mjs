// Dedicated ephemeral CI services. No supplied hosts, connection strings or user data.
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import mysql from 'mysql2/promise';
import pg from 'pg';

if(process.env.GITHUB_ACTIONS!=='true'||process.env.RIG_CI_DISPOSABLE_DB_FIXTURE!=='1')throw new Error('This test requires fresh disposable GitHub Actions database services.');
const mariaSettings={host:'127.0.0.1',port:33306,user:'rig_ci_stage',password:'ci-fixture-stage',database:'rig_ci_stage'};
const pgSettings={host:'127.0.0.1',port:35432,user:'rig_ci_shard',password:'ci-fixture-shard',database:'rig_ci_shard'};
const north='fixture-north',south='fixture-south',collection='fixtures';
const stageKey=tenant=>`${tenant}:${collection}`;

test('real MariaDB stage to PostgreSQL shard: copy verified row, preserve changed, invalid and other-company rows', {timeout:45000},async t=>{
 const prior=process.cwd(), tmp=await mkdtemp(join(tmpdir(),'rig-stage-ci-'));
 process.chdir(tmp);
 t.after(async()=>{process.chdir(prior);await rm(tmp,{recursive:true,force:true});});
 for(const key of Object.keys(process.env)) if(/^LAB_|^MARIADB_|^BRIDGE_|^PG|^MYSQL|^NODE_ENV$/.test(key))delete process.env[key];
 process.env.LAB_SHARD_COUNT='1';
 process.env.LAB_POOLS_FILE=join(tmp,'pools.json');
 process.env.MARIADB_SOURCES_FILE=join(tmp,'mariadb-sources.json');
 const pool={stores:{1:{...pgSettings,db:pgSettings.database,ssl:false}}};
 await writeFile(process.env.LAB_POOLS_FILE,JSON.stringify({pools:{north:pool},tenant_pools:{[north]:'north'}}));
 await writeFile(process.env.MARIADB_SOURCES_FILE,JSON.stringify({sources:{'ci-stage':mariaSettings}}));
 const [{pushSource,ensureStageTable},{closeAllConnections,insertShardRecord},{clearSourceDisabled},{removeExactStagedPayload}]=await Promise.all([
  import('./mariadb-bridge.mjs'),import('./pool-db.mjs'),import('./mariadb-sources.mjs'),import('./stage-row-transfer.mjs')]);
 t.after(async()=>{clearSourceDisabled('ci-stage');await closeAllConnections();});
 const stage=await mysql.createConnection(mariaSettings);t.after(()=>stage.end());
 const destination=new pg.Client(pgSettings);await destination.connect();t.after(()=>destination.end());
 assert.equal((await destination.query('SELECT current_database() AS name')).rows[0].name,'rig_ci_shard');
 assert.equal((await stage.query('SELECT DATABASE() AS name'))[0][0].name,'rig_ci_stage');
 await ensureStageTable('ci-stage');
 await insertShardRecord(1,north,1,collection,{id:'preexisting',label:'never touch this'});
 await destination.query("ALTER TABLE store_1.records ADD CONSTRAINT only_fixture_rejection CHECK (id <> 'transfer-rejected')");
 const insert=(key,id,doc)=>stage.query('INSERT INTO stage_docs(collection,id,doc) VALUES (?,?,?)',[key,id,doc]);
 const good={detail:'مطابق',number:2,nested:[{key:true}]};
 await insert(stageKey(north),'transfer-good',JSON.stringify(good));
 await insert(stageKey(north),'transfer-rejected','{"fixture":true}');
 await insert(stageKey(north),'invalid-json','not JSON');
 await insert(stageKey(south),'transfer-good','{"fixture":"another tenant"}');
 const dry=await pushSource('ci-stage',{tenant:north,wipe:true,dryRun:true,batchSize:1});
 assert.equal(dry.purged,0);assert.equal((await stage.query('SELECT COUNT(*) AS total FROM stage_docs'))[0][0].total,4);
 assert.equal((await destination.query("SELECT count(*)::int AS total FROM store_1.records WHERE id='transfer-good'")).rows[0].total,0);
 const actual=await pushSource('ci-stage',{tenant:north,wipe:true,batchSize:1});
 assert.equal(actual.pushed,1);assert.equal(actual.failed,2);assert.equal(actual.purged,1);
 const [remaining]=await stage.query('SELECT collection,id,doc FROM stage_docs ORDER BY collection,id');
 assert.deepEqual(remaining.map(({collection,id})=>[collection,id]),[[stageKey(north),'invalid-json'],[stageKey(north),'transfer-rejected'],[stageKey(south),'transfer-good']]);
 const rows=(await destination.query('SELECT tenant,id,data FROM store_1.records ORDER BY tenant,id')).rows;
 assert.deepEqual(rows,[{tenant:north,id:'preexisting',data:{label:'never touch this'}},{tenant:north,id:'transfer-good',data:good}]);
 // The identity checks obey byte equality even though the staging table has an older case-insensitive collation.
 await insert(stageKey(north),'Exact-Key','{"fixture":true}');
 assert.equal(await removeExactStagedPayload(stage,stageKey(north),'exact-key','{"fixture":true}'),false);
 assert.equal(await removeExactStagedPayload(stage,stageKey(north),'Exact-Key','{"fixture":false}'),false);
 assert.equal(await removeExactStagedPayload(stage,stageKey(north),'Exact-Key','{"fixture":true}'),true);
});

test('compatibility company registry uses an existing Postgres row transaction and preserves staged bindings', {timeout:30000}, async t => {
 const { readFile }=await import('node:fs/promises');
 const {spawn}=await import('node:child_process');
 const {once}=await import('node:events');
 const {fileURLToPath}=await import('node:url');
 const home=await mkdtemp(join(tmpdir(),'hosting-registry-ci-'));
 t.after(()=>rm(home,{recursive:true,force:true}));
 const pools=join(home,'pools.json');
 await writeFile(pools,JSON.stringify({pools:{lab:{stores:{1:{...pgSettings,db:pgSettings.database,ssl:false}}}},tenant_pools:{}}));
 const db=new pg.Client(pgSettings);await db.connect();t.after(()=>db.end());
 await db.query('CREATE SCHEMA IF NOT EXISTS lab_state; CREATE TABLE IF NOT EXISTS lab_state.docs (id text PRIMARY KEY,data jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());');
 assert.equal((await db.query("SELECT id FROM lab_state.docs WHERE id='registry'")).rowCount,0);
 await db.query("ALTER TABLE lab_state.docs ADD CONSTRAINT reject_synthetic_company CHECK (id <> 'registry' OR NOT ((data->'companies') ? 'db-reject'))");
 const registryModule=new URL('./company-registry.mjs',import.meta.url).href;
 const stateModule=new URL('./state-store.mjs',import.meta.url).href;
 const child=spawn(process.execPath,['--input-type=module','-e',`
  import assert from 'node:assert/strict';
  import {changeCompany,readCompanyRegistry} from ${JSON.stringify(registryModule)};
  import {stateChange,resetStatePool} from ${JSON.stringify(stateModule)};
  const home=process.env.HOME;
  try {
   await Promise.all(Array.from({length:6},(_,i)=>stateChange('fixture-row',{writes:[]},async doc=>{
    await new Promise(resolve=>setTimeout(resolve,10));doc.writes.push(i);return {changed:true,value:i};
   })));
   await stateChange('fixture-row',{writes:[]},doc=>{assert.deepEqual(doc.writes.sort(),[0,1,2,3,4,5]);return {changed:false};});
   await Promise.all(['db-company-one','db-company-two'].map(id=>changeCompany(home,id,()=>({id,name:id}))));
   await assert.rejects(changeCompany(home,'db-reject',()=>({id:'db-reject',name:'Rejected fixture'})));
   assert.deepEqual(Object.keys((await readCompanyRegistry(home)).companies).sort(),['db-company-one','db-company-two']);
  } finally {await resetStatePool();}
 `],{cwd:fileURLToPath(new URL('.',import.meta.url)),env:{PATH:process.env.PATH,HOME:home,LAB_STATE_IN_DB:'1',LAB_POOLS_FILE:pools},stdio:['ignore','pipe','pipe']});
 let output='';for(const stream of [child.stdout,child.stderr])stream.on('data',data=>output+=data);
 t.after(()=>{if(child.exitCode===null&&child.signalCode===null)child.kill();});
 const [code]=await once(child,'exit');assert.equal(code,0,output);
 const actual=JSON.parse(await readFile(pools,'utf8'));
 assert.deepEqual(actual.tenant_pools,{'db-company-one':'company-db-company-one','db-company-two':'company-db-company-two'});
});
