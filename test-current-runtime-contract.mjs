// CI exercises the actual current server in temporary loopback-only mode.
// It inherits no provider, database, exporter or production environment variables.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {chmod,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
const entry=fileURLToPath(new URL('./server.mjs',import.meta.url));
const keys={owner:'offline-owner-fixture-key',north:'offline-north-fixture-key',south:'offline-south-fixture-key'};
const digest=value=>createHash('sha256').update(value).digest('hex');
async function freePort(){
 const server=createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
 const port=server.address().port;await new Promise((resolve,reject)=>server.close(e=>e?reject(e):resolve()));return port;
}
async function fixture(t){
 const home=await mkdtemp(join(tmpdir(),'hosting-contract-'));
 const data=join(home,'registry'); await mkdir(data);
 const accounts=join(home,'access.json'), pools=join(home,'pools.json'), registry=join(data,'registry.json');
 await writeFile(accounts,JSON.stringify([{role:'owner',sha256:digest(keys.owner)},...['north','south'].map(tenant=>({role:'tenant',tenant,sha256:digest(keys[tenant])}))]),{mode:0o600});
 const port=await freePort();const origin=`http://127.0.0.1:${port}`;
 const child=spawn(process.execPath,[entry],{cwd:home,stdio:['ignore','pipe','pipe'],env:{HOME:home,PATH:process.env.PATH,
  LAB_TEST_FIXTURES:'1',LAB_DATA_DIR:data,LAB_ACCESS_FILE:accounts,LAB_POOLS_FILE:pools,SERVER_PORT:String(port),BRIDGE_BOT_DISABLE:'1',SYNC_BOT_DISABLE:'1'}});
 const exited=once(child,'exit');let logs='';
 for(const stream of [child.stdout,child.stderr])stream.on('data',d=>{logs=(logs+d).slice(-4000);});
 t.after(async()=>{child.kill();await exited;await rm(home,{recursive:true,force:true});});
 const call=(resource,opts={})=>fetch(origin+resource,{redirect:'manual',signal:AbortSignal.timeout(2500),...opts});
 const start=Date.now();
 for(;;){
  assert.equal(child.exitCode,null,logs);
  if((await call('/healthz').catch(()=>null))?.ok)break;
  if(Date.now()-start>45000)throw new Error(`Current runtime did not become ready: ${logs}`);
  await wait(100);
 }
 const post=(resource,data,cookie,requestOrigin=origin)=>call(resource,{method:'POST',headers:{origin:requestOrigin,...(cookie?{cookie}:{})},body:new URLSearchParams(data)});
 const login=async key=>{
  const response=await post('/session/login',{key});assert.equal(response.status,303);
  const session=response.headers.get('set-cookie');assert.match(session,/^lab_session=[A-Za-z0-9_-]{43};/);
  assert.match(session,/HttpOnly/);assert.match(session,/SameSite=Strict/);assert(!session.includes(key));
  return session.split(';')[0];
 };
 return {call,post,login,registry,pools,data};
}
test('current loopback runtime contract', {timeout:75000},async t=>{
 const {call,post,login,registry,pools,data}=await fixture(t);
 await t.test('health only claims process readiness; private routes require real sessions',async()=>{
 assert.deepEqual(await (await call('/healthz')).json(),{ok:true});
 assert.equal((await call('/')).headers.get('location'),'/session/login');
 assert.equal((await post('/companies',{id:'denied',name:'Never registered'})).status,401);
 assert.equal((await post('/session/login',{key:'invalid fixture'})).status,401);
 const owner=await login(keys.owner);
 const diag=await call('/diag/db',{headers:{cookie:owner}});assert.equal(diag.status,200);
 assert.deepEqual((await diag.json()).registry,{ok:true,companies:0});
 assert.match(diag.headers.get('cache-control'),/no-store/);
 assert.equal((await post('/companies',{id:'denied',name:'Never registered'},owner,'https://different.invalid')).status,403);
 assert.equal((await post('/session/logout',{},owner)).status,303);
 assert.equal((await call('/diag/db',{headers:{cookie:owner}})).headers.get('location'),'/session/login');
});
 await t.test('registration and replacement checks: separate company pools, correct access and no cross-tenant changes',async()=>{
 const owner=await login(keys.owner), north=await login(keys.north), south=await login(keys.south);
 for(const id of ['north','south']){
  const res=await post('/companies',{id,name:`Fixture company ${id}`},owner);
  assert.equal(res.status,303);assert.equal(res.headers.get('location'),`/companies/${id}`);
 }
 const reg=await readFile(registry,'utf8'), pool=await readFile(pools,'utf8');
 assert.deepEqual(Object.keys(JSON.parse(reg).companies).sort(),['north','south']);
 assert.deepEqual(JSON.parse(pool).tenant_pools,{north:'company-north',south:'company-south'});
 for(const [mine,other,cookie] of [['north','south',north],['south','north',south]]){
  const own=await call(`/companies/${mine}`,{headers:{cookie}});assert.equal(own.status,200);
  const page=await own.text();assert(page.includes(`Fixture company ${mine}`));assert(!page.includes(`Fixture company ${other}`));
  assert.equal((await call(`/companies/${other}`,{headers:{cookie}})).status,404);
  assert.equal((await call('/diag/db',{headers:{cookie}})).status,404);
  assert.equal((await post('/companies',{id:'forbidden',name:'Unapproved company'},cookie)).status,403);
  assert.equal((await post(`/companies/${other}/edit`,{name:'Unapproved edit'},cookie)).status,404);
  assert.equal((await post(`/companies/${other}/store/1/replace`,{},cookie)).status,404);
 }
 assert.equal((await post('/companies',{id:'north',name:'Duplicate'},owner)).status,409);
 assert.equal(await readFile(registry,'utf8'),reg);assert.equal(await readFile(pools,'utf8'),pool);
});
 await t.test('concurrent acknowledged registrations preserve both registry and separate pool entries',async()=>{
  const owner=await login(keys.owner);
  const ids=Array.from({length:6},(_,i)=>`parallel-fixture-${i+1}`);
  const replies=await Promise.all(ids.map(id=>post('/companies',{id,name:`Synthetic company ${id}`},owner)));
  assert.deepEqual(replies.map(r=>r.status),ids.map(()=>303));
  const master=JSON.parse(await readFile(registry,'utf8')).companies;
  const poolMap=JSON.parse(await readFile(pools,'utf8')).tenant_pools;
  assert.deepEqual(ids.filter(id=>master[id]?.id===id),ids,'every successful registration must survive in the persisted company registry');
  assert.deepEqual(ids.map(id=>poolMap[id]),ids.map(id=>`company-${id}`));
 });
 await t.test('duplicate and bridge registration do not lose existing registry records or bindings',async()=>{
  const owner=await login(keys.owner);
  const reply=await Promise.all(['one','two'].map(name=>post('/companies',{id:'same-company',name},owner)));
  assert.deepEqual(reply.map(r=>r.status).sort(),[303,409]);
  const synced=await call('/api/bridge/company/storage',{method:'POST',headers:{cookie:owner,'content-type':'application/json'},body:JSON.stringify({cid:'bridge-company',storage:'mariadb'})});
  assert.equal(synced.status,200);
  const edit=await post('/companies/same-company/edit',{name:'Retained name'},owner);
  assert.equal(edit.status,303);
  const reg=JSON.parse(await readFile(registry,'utf8')).companies;
  const poolMap=JSON.parse(await readFile(pools,'utf8')).tenant_pools;
  assert.equal(reg['same-company'].name,'Retained name');
  assert.equal(reg['bridge-company'].storage,'mariadb');
  for(const [id,binding] of Object.entries(poolMap)) {assert.equal(reg[id].id,id);assert.equal(binding,`company-${id}`);}
 });
 await t.test('binding and registry failures do not acknowledge or leave a partially registered company',async()=>{
  const owner=await login(keys.owner);
  const originalRegistry=await readFile(registry,'utf8'), originalPools=await readFile(pools,'utf8');
  await writeFile(pools,'malformed fixture');
  try {
   assert.equal((await post('/companies',{id:'pool-fail',name:'Synthetic'},owner)).status,500);
   assert.equal(await readFile(registry,'utf8'),originalRegistry);
   assert.equal(await readFile(pools,'utf8'),'malformed fixture');
  } finally {await writeFile(pools,originalPools);}
  await chmod(data,0o500);
  try {
   assert.equal((await post('/companies',{id:'registry-fail',name:'Synthetic'},owner)).status,500);
   assert.equal(await readFile(registry,'utf8'),originalRegistry);
   const actual=JSON.parse(await readFile(pools,'utf8'));
   assert.deepEqual(actual,JSON.parse(originalPools));
  } finally {await chmod(data,0o700);}
  assert.equal((await post('/companies',{id:'registry-fail',name:'Safe retry'},owner)).status,303);
  assert.equal(JSON.parse(await readFile(registry,'utf8')).companies['registry-fail'].name,'Safe retry');
  assert.equal(JSON.parse(await readFile(pools,'utf8')).tenant_pools['registry-fail'],'company-registry-fail');
 });
 await t.test('retired simulation endpoints are not reintroduced',async()=>{
 const cookie=await login(keys.owner);
 assert.equal((await call('/controller/status',{headers:{cookie}})).status,404);
 for(const p of ['/tenants/add','/provider/slots/store-1/replace'])assert.equal((await post(p,{},cookie)).status,404);
});
});
