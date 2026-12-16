import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const data = await fs.mkdtemp(path.join(os.tmpdir(),'hosting-lab-operations-'));
const keys = {owner:'Z'.repeat(43), north:'N'.repeat(43), south:'S'.repeat(43)}; // fictional test accounts only
const portHint = net.createServer();
portHint.listen(0,'127.0.0.1'); await once(portHint,'listening');
const {port} = portHint.address(); await new Promise(resolve=>portHint.close(resolve));
const base = `http://127.0.0.1:${port}`;
const accounts = path.join(data,'test-access.json');
const hash = value=>createHash('sha256').update(value).digest('hex');
await fs.writeFile(accounts,JSON.stringify(Object.entries(keys).map(([tenant,k])=>({role:tenant==='owner'?'owner':'tenant',...(tenant==='owner'?{}:{tenant}),sha256:hash(k)}))),{mode:0o600});
let proc;
async function stop() {
  if (proc?.exitCode === null && proc.signalCode === null) { const exited=once(proc,'exit'); proc.kill(); await exited; }
}
async function start(access=accounts) {
  proc=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),LAB_DATA_DIR:data,LAB_ACCESS_FILE:access,LAB_DISABLE_PROVIDER_POLL:'1'},stdio:['ignore','pipe','inherit']});
  const timer=setTimeout(()=>proc.kill(),5000);
  try { await Promise.race([once(proc.stdout,'data'), once(proc,'exit').then(()=>{throw new Error('Lab exited before listening');})]); }
  finally { clearTimeout(timer); }
}
const req = (route, user, options={}) => fetch(base+route,{...options,redirect:'manual',headers:{accept:'application/json',...(user?{authorization:`Bearer ${keys[user]}`} : {}),...options.headers}});
const form = data => new URLSearchParams(data);
const post = (route,user,values) => req(route,user,{method:'POST',body:values ? form(values) : undefined});
const state = async (user, tenant) => (await req(`/operations${tenant ? `?account=${tenant}`:''}`,user)).json();

before(async ()=>{
  await start();
  for (const [id,name] of [['north','North Fictional Company'],['south','South Fictional Company']]) {
    assert.equal((await post('/tenants/add','owner',{id,name,siteTitle:name})).status,201);
    assert.equal((await post(`/pipeline/run?account=${id}&kind=db`,'owner')).status,200);
  }
});
after(async()=>{await stop(); await fs.rm(data,{recursive:true,force:true});});

test('missing and invalid credentials cannot reach any private route',async()=>{
  for (const url of ['/operations','/sites/north/','/services/north/db','/controller/status','/lab/team']) {
    assert.equal((await req(url)).status,401,url);
    assert.equal((await req(url,null,{headers:{authorization:'Bearer '+'X'.repeat(43)}})).status,401,url);
  }
  assert.equal((await req('/',null,{headers:{accept:'text/html'}})).headers.get('location'),'/session/login');
});

test('tenant uses own scope only; owner/global routes and tenant mutations fail closed',async()=>{
  const own=await state('north');
  assert.equal(own.tenant.id,'north'); assert.equal(own.monitor,undefined);
  const page=await (await req('/operations','north',{headers:{accept:'text/html'}})).text();
  assert.match(page,/North Fictional Company/); assert.doesNotMatch(page,/South Fictional Company|<select|<input/);
  assert.equal((await req('/sites/north/','north')).status,200);
  const denies=['/operations?account=south','/?account=south','/sites/south/','/sites/south/?account=north','/sites/north/?account=south','/sites/north/?cache=bypass','/sites/south%2f','/services/south/db','/services/south/db/api/sample','/services/south/cache','/services/south/cache/api/get/sample','/services/north/cache/api/get/sample','/services/north/metrics','/scaling/north/replica','/checkpoints/north.json.gz','/checkpoints/south.json.gz','/controller/status','/adapters/status','/lab/team','/alerts','/infrastructure','/unknown-future-route'];
  for (const url of denies) assert.equal((await req(url,'north')).status,404,url);
  for (const url of ['/tenants/add','/backup?account=north','/backup?account=south','/provider/slots/store-4/checkpoint?account=south','/provider/slots/store-4/replace?account=south','/services/south/db/api/sample','/services/south/cache/api/set','/services/south/cache/api/counter/sample','/pipeline/run?account=north&kind=cache','/provider/site-origin/switch?account=north','/operations/bindings/north/bot-1','/operations/bindings/south/bot-1','/adapters/probe']) assert.equal((await post(url,'north',{reference:'sim://fixture/bot'})).status,404,url);
  assert.equal((await state('south')).tenant.id,'south');
});

test('denied cache, database and backup mutations leave other company state unchanged',async()=>{
  assert.equal((await post('/pipeline/run?account=south&kind=cache','owner')).status,200);
  const asJson = (url,user,value) => req(url,user,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(value)});
  assert.equal((await asJson('/services/south/cache/api/set','owner',{key:'sample',value:'before'})).status,200);
  const checkpointsReadBefore = await fs.readFile(path.join(data,'provider.json'),'utf8');
  assert.equal((await asJson('/services/south/cache/api/set','north',{key:'sample',value:'must-not-write'})).status,404);
  assert.equal((await asJson('/services/south/db/api/sample','north',{value:'must-not-write'})).status,404);
  assert.equal((await post('/backup?account=south','north')).status,404);
  assert.equal((await post('/provider/slots/store-4/checkpoint?account=south','north')).status,404);
  assert.equal((await post('/provider/slots/store-4/replace?account=south','north')).status,404);
  const cache = await (await req('/services/south/cache/api/get/sample','owner')).json();
  assert.deepEqual(cache,{hit:true,value:'before'});
  assert.deepEqual((await (await req('/services/south/db/api/sample','owner')).json()).docs,[]);
  assert.equal(await fs.readFile(path.join(data,'provider.json'),'utf8'),checkpointsReadBefore);
  const backupDir = path.join(data,'backups','south');
  assert.deepEqual(await fs.readdir(backupDir).catch(error=>{if(error.code==='ENOENT') return []; throw error;}), []);
  assert.equal((await req('/checkpoints/south.json.gz','owner')).status,200);
});

test('browser session cookie is opaque, private, origin-checked and revoked on logout',async()=>{
  const opts={method:'POST',body:form({key:keys.north})};
  assert.equal((await req('/session/login',null,opts)).status,403);
  assert.equal((await req('/session/login',null,{...opts,headers:{origin:'https://outside.invalid'}})).status,403);
  const resp=await req('/session/login',null,{...opts,headers:{origin:base}});
  assert.equal(resp.status,303);
  const raw=resp.headers.get('set-cookie'); assert.match(raw,/HttpOnly; SameSite=Strict/); assert.ok(!raw.includes(keys.north));
  const cookie=raw.split(';')[0];
  const own=await req('/operations',null,{headers:{cookie}});
  assert.equal(own.headers.get('cache-control'),'private, no-store'); assert.equal((await own.json()).tenant.id,'north');
  assert.equal((await req('/operations?account=south',null,{headers:{cookie}})).status,404);
  assert.equal((await req('/session/logout',null,{method:'POST',headers:{cookie}})).status,403);
  assert.equal((await req('/session/logout',null,{method:'POST',headers:{cookie,origin:base}})).status,303);
  assert.equal((await req('/operations',null,{headers:{cookie}})).status,401);
});

test('owner can switch companies and store eleven synthetic references independently',async()=>{
  assert.equal((await state('owner','north')).tenant.id,'north');
  assert.equal((await state('owner','south')).tenant.id,'south');
  assert.equal((await req('/operations?account=absent','owner')).status,404);
  const slots=['site','distributor','balancer', ...[1,2,3,4].flatMap(i=>[`db-${i}`,`bot-${i}`])];
  await Promise.all(slots.map(async slot=>assert.equal((await post(`/operations/bindings/north/${slot}`,'owner',{reference:`sim://fixture/north-${slot}`})).status,200)));
  assert.equal(Object.keys((await state('owner','north')).bindings).length,11);
  assert.deepEqual((await state('south')).bindings,{});
  assert.equal((await post('/operations/bindings/north/bot-1','owner',{reference:'https://provider.invalid/resource'})).status,400);
  assert.equal((await state('north')).bindings['bot-1'],'sim://fixture/north-bot-1');
  await stop(); await start();
  assert.equal((await state('north')).bindings['bot-1'],'sim://fixture/north-bot-1');
  assert.equal((await post('/operations/bindings/north/bot-1','owner',{reference:''})).status,200);
  assert.equal((await state('north')).bindings['bot-1'],undefined);
});

test('first cache bypass does not populate cache; warm bypass does not consume it',async()=>{
  const url='/sites/north/';
  assert.equal((await req(`${url}?cache=bypass`,'owner')).headers.get('x-lab-cache'),'bypass');
  assert.equal((await req(url,'owner')).headers.get('x-lab-cache'),'miss');
  assert.equal((await req(url,'owner')).headers.get('x-lab-cache'),'hit');
  assert.equal((await req(`${url}?cache=bypass`,'owner')).headers.get('x-lab-cache'),'bypass');
  const fresh=await state('owner','north');
  assert.equal(fresh.last.cache,'bypass'); assert.equal(fresh.last.distributor,'ok');
  assert.equal((await req(url,'owner')).headers.get('x-lab-cache'),'hit');
});

test('active origin fails over locally; faults in a single shard do not leak across tenants',async()=>{
  const origin=path.join(data,'sites','north','origin-1.html');
  await fs.rename(origin,`${origin}.test`);
  try {
    const res=await req('/sites/north/','owner');
    assert.equal(res.status,200); assert.equal(res.headers.get('x-lab-origin'),'origin-2');
    const north=await state('owner','north');
    assert.equal(north.last.routing,'failover'); assert.equal(north.checks.origin,'degraded'); assert.equal(north.checks.standby,'ok');
    assert.equal((await state('owner','south')).checks.origin,'ok');
    const second=path.join(data,'sites','north','origin-2.html');
    await fs.rename(second,`${second}.test`);
    try { assert.equal((await req('/sites/north/','owner')).status,503); assert.equal((await state('owner','north')).last.routing,'degraded'); }
    finally { await fs.rename(`${second}.test`,second); }
  } finally { await fs.rename(`${origin}.test`,origin); }
  const shard=path.join(data,'db','north','store-4.json');
  const original=await fs.readFile(shard);
  try {
    await fs.writeFile(shard,'invalid fixture');
    await req('/sites/north/?cache=bypass','owner');
    const north=await state('owner','north');
    assert.equal(north.last.distributor,'degraded');
    assert.deepEqual(north.checks.stores,['ok','ok','ok','degraded']);
    assert.deepEqual((await state('owner','south')).checks.stores,['ok','ok','ok','ok']);
  } finally { await fs.writeFile(shard,original); }
});

test('malformed URL encoding returns 400; corrupt shard shows degraded in DB viewer; binding route accepts JSON', async () => {
  assert.equal((await req('/services/north/db/api/%E0%A4%A', 'owner')).status, 400);
  assert.equal((await post('/pipeline/run?account=north&kind=cache', 'owner')).status, 200);
  assert.equal((await req('/services/north/cache/api/get/%E0', 'owner')).status, 400);
  const jsonBind = await req('/operations/bindings/north/bot-2', 'owner', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ reference: 'sim://fixture/north-bot-2-json' }),
  });
  assert.equal(jsonBind.status, 200);
  assert.equal((await state('owner', 'north')).bindings['bot-2'], 'sim://fixture/north-bot-2-json');
  const shard = path.join(data, 'db', 'north', 'store-1.json');
  const original = await fs.readFile(shard);
  try {
    await fs.writeFile(shard, '{corrupt');
    const htmlPage = await (await req('/services/north/db', 'owner', { headers: { accept: 'text/html' } })).text();
    assert.match(htmlPage, /متعذّر القراءة/);
    assert.match(htmlPage, /متدهور/);
  } finally {
    await fs.writeFile(shard, original);
  }
});

test('no access config does not enable a guest or synthetic admin',async()=>{
  await stop(); await start('');
  assert.equal((await req('/operations','owner')).status,503);
  assert.equal((await req('/session/login')).status,503);
});
