// CI only: connects to the runner's disposable PostgreSQL, never external config.
import assert from 'node:assert/strict';
import pg from 'pg';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {buildRigAppCodeVerifier,createRigAppCodeAuth} from './rig-app-code.mjs';
import {createRigPostgresAppRegistry} from './rig-postgres-app-registry.mjs';
if(process.env.GITHUB_ACTIONS!=='true'||process.env.RIG_CI_DISPOSABLE_DB_FIXTURE!=='1')throw new Error('This check requires fresh runner-local disposable data services.');
const tenant='fixture-auth-one', otherTenant='fixture-auth-two', identity='fixture-member-one';
const code='FixtureAlphaCode12345678', replacement='UpdatedAlphaCode12345678';
const key=Buffer.alloc(32,9);
const params={host:'127.0.0.1',port:35432,user:'rig_ci_shard',password:'ci-fixture-shard',database:'rig_ci_shard'};
const SQL=new URL('./ops/rig-app-access-postgres.sql',import.meta.url);
const store=async(pool,row)=>pool.query(`INSERT INTO rig_access.member_codes(tenant,identity,scheme,code_index,salt,digest,revision,active)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8)
 ON CONFLICT (tenant,identity) DO UPDATE SET code_index=EXCLUDED.code_index,salt=EXCLUDED.salt,digest=EXCLUDED.digest,revision=EXCLUDED.revision,active=EXCLUDED.active`,
 [row.tenant,row.identity,row.scheme,row.codeIndex,row.salt,row.digest,row.revision,row.active]);
test('company-owned PostgreSQL keeps only app verifier data, rotates individual approvals and audits exact sessions', {timeout:45000},async t=>{
 const pool=new pg.Pool(params);t.after(()=>pool.end());
 assert.equal((await pool.query('SELECT current_database() AS name')).rows[0].name,params.database);
 await pool.query(await readFile(SQL,'utf8'));
 const initial=await buildRigAppCodeVerifier({tenant,identity,code,indexKey:key});
 const sameIdentityElsewhere=await buildRigAppCodeVerifier({tenant:otherTenant,identity,code,indexKey:key});
 await store(pool,initial);await store(pool,sameIdentityElsewhere);
 const r=createRigPostgresAppRegistry({tenant,pool,indexKey:key});
 const other=createRigPostgresAppRegistry({tenant:otherTenant,pool,indexKey:key});
 assert.equal(await other.readCodeByIndex({tenant:otherTenant,codeIndex:initial.codeIndex}),null);
 await assert.rejects(r.readCodeByIndex({tenant:otherTenant,codeIndex:initial.codeIndex}),/Wrong tenant/);
 const app=createRigAppCodeAuth({tenant,...r,readApprovedPoints:()=>['p01']});
 const first=await app.login({code,trustedSource:'ci-fixture-origin'});assert.equal(first.status,'verified');
 assert.equal((await app.verifyActor(first.opaqueSession)).identity,identity);
 const rows=(await pool.query('SELECT * FROM rig_access.sessions')).rows;assert.equal(rows.length,1);
 assert.notEqual(rows[0].session_key,first.opaqueSession);assert(!JSON.stringify(rows).includes(code));
 assert.equal(await app.logout(first.opaqueSession),true);assert.equal(await app.verifyActor(first.opaqueSession),null);
 const beforeRotation=await app.login({code,trustedSource:'ci-fixture-origin'});assert.equal(beforeRotation.status,'verified');
 const newRow=await buildRigAppCodeVerifier({tenant,identity,code:replacement,indexKey:key});await store(pool,newRow);
 assert.equal(await app.verifyActor(beforeRotation.opaqueSession),null);
 assert.equal(await r.createSession({tenant,identity,revision:initial.revision,sessionKey:'1'.repeat(64),expiresAt:Date.now()+600000}),false);
 assert.equal((await app.login({code,trustedSource:'ci-fixture-origin'})).status,'not_authorized');
 assert.equal((await app.login({code:replacement,trustedSource:'ci-fixture-origin'})).status,'verified');
 const audit=(await pool.query('SELECT tenant,identity,event FROM rig_access.auth_audit ORDER BY event_id')).rows;
 assert.deepEqual(audit,[{tenant,identity,event:'login'},{tenant,identity,event:'logout'},{tenant,identity,event:'login'},{tenant,identity,event:'login'}]);
 for(let i=0;i<8;i++)assert.equal(await r.takeSourceAttempt({tenant,trustedSource:'ci-other-source'}),true);
 assert.equal(await r.takeSourceAttempt({tenant,trustedSource:'ci-other-source'}),false);
 assert.equal(await other.takeSourceAttempt({tenant:otherTenant,trustedSource:'ci-other-source'}),true);
 assert.equal(await r.takeMemberAttempt({tenant,identity}),true);
 assert.equal(await r.takeMemberAttempt({tenant,identity}),false);
});
