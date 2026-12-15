import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { setTimeout as wait } from 'node:timers/promises';

const root=await fs.mkdtemp(path.join(os.tmpdir(),'lab-recovery-test-'));
const accounts=path.join(root,'access.json');
const key=()=>randomBytes(32).toString('base64url');
const keys={owner:key(),north:key(),south:key()};
const hashed=k=>createHash('sha256').update(k).digest('hex');
await fs.writeFile(accounts,JSON.stringify(Object.entries(keys).map(([id,k])=>({role:id==='owner'?'owner':'tenant',...(id==='owner'?{}:{tenant:id}),sha256:hashed(k)}))),{mode:0o600});
const hint=net.createServer(); hint.listen(0,'127.0.0.1'); await once(hint,'listening');
const {port}=hint.address(); await new Promise(resolve=>hint.close(resolve));
let child;
async function start(){
  child=spawn(process.execPath,['server.mjs'],{env:{...process.env, PORT:String(port), LAB_ACCESS_FILE:accounts, LAB_DATA_DIR:root, LAB_TEST_FIXTURES:'1'},stdio:['ignore','pipe','inherit']});
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('Lab startup failed');})]);
}
async function stop(signal='SIGTERM'){if(child?.exitCode===null && child.signalCode===null){const ended=once(child,'exit'); child.kill(signal); await ended;}}
const call=(route,user='owner',opts={})=> fetch(`http://127.0.0.1:${port}`+route,{redirect:'manual',...opts,headers:{accept:'application/json',...(user?{authorization:`Bearer ${keys[user]}`} : {}),...opts.headers}});
const post=(route,body,user='owner')=>call(route,user,{method:'POST',body:body&&new URLSearchParams(body)});
const endpoint='/recovery/north';
const view=async ()=>{const r=await call(endpoint); assert.equal(r.status,200); return r.json();};
const storage=path.join(root,'recovery-jobs','north');
const waitFor=async condition=>{for(let tries=0;tries<250;tries++){const result=await condition(); if(result) return result; await wait(20);} throw Error('Recovery did not reach expected state');};
const settle=async id=>waitFor(async()=>{const v=await view(); return v.job?.id===id && ['verified','failed'].includes(v.job.status) && !v.busy ? v : false;});
let lastVerified;

before(async()=>{
  await start();
  for (const id of ['north','south']) {
    assert.equal((await post('/tenants/add',{id,name:`Synthetic ${id}`})).status,201);
    assert.equal((await post(`/pipeline/run?account=${id}&kind=db`)).status,200);
  }
});
after(async()=>{await stop(); await fs.rm(root,{recursive:true,force:true});});

test('job actions, archive and performance numbers stay visible to the owner only',async()=>{
  assert.equal((await call(endpoint,null)).status,401);
  for (const tenant of ['north','south']) {
    assert.equal((await call(endpoint,tenant)).status,404);
    assert.equal((await post(endpoint,null,tenant)).status,404);
    assert.equal((await call(`${endpoint}/latest.json.gz`,tenant)).status,404);
    const v=await (await call('/operations',tenant)).json();
    assert.equal(v.recovery,undefined); assert.equal(v.performance,undefined);
  }
  for (const route of ['/sites/north/','/sites/north/','/sites/north/?cache=bypass']) await (await call(route)).arrayBuffer();
  const m=(await(await call('/operations?account=north')).json()).performance;
  for (const path of ['hit','miss','bypass']) {
    assert.equal(m[path].count,1);
    assert.ok(m[path].p95Ms >= m[path].queueP95Ms);
  }
  assert.deepEqual((await (await call('/operations?account=south')).json()).performance,{});
});

test('bounded worker verifies a clean tenant restore and download checksum, without touching live files',async()=>{
  const live=path.join(root,'db','north','store-1.json');
  const before=await fs.readFile(live);
  assert.equal((await call(`${endpoint}/latest.json.gz`)).status,404);
  const [r,retry]=await Promise.all([post(endpoint),post(endpoint)]);
  assert.equal(r.status,202); assert.equal(retry.status,202);
  const [first,duplicate]=await Promise.all([r.json(),retry.json()]);
  const accepted=[first.job,duplicate.job].find(job=>job.status==='queued');
  assert.ok(accepted); assert.equal(first.job.id,duplicate.job.id);
  assert.equal((await post('/recovery/south')).status,429);
  const v=await settle(accepted.id); assert.equal(v.job.status,'verified');
  assert.equal(v.lastVerified.slot,undefined); assert.ok(v.lastVerified.restoreMs > 0);
  const down=await call(`${endpoint}/latest.json.gz`); assert.equal(down.status,200);
  const bytes=Buffer.from(await down.arrayBuffer());
  assert.equal(hashed(bytes),v.lastVerified.sha256);
  const decoded=JSON.parse(gunzipSync(bytes));
  assert.equal(decoded.tenant,'north'); assert.equal(decoded.checkpoint_id,v.lastVerified.checkpointId);
  assert.deepEqual(Object.keys(decoded.shards),['store-1','store-2','store-3','store-4']);
  assert.deepEqual(await fs.readFile(live),before);
  assert.ok(!(await fs.readdir(storage)).some(name=>name.startsWith('restore-drill')));
  lastVerified=v.lastVerified;
});

test('capture failure keeps the prior verified bundle; a corrupted download is not served',async()=>{
  const live=path.join(root,'db','north','store-2.json');
  const original=await fs.readFile(live); await fs.writeFile(live,'invalid fixture');
  try {
    const accepted=(await (await post(endpoint)).json()).job;
    const v=await settle(accepted.id);
    assert.equal(v.job.status,'failed'); assert.equal(v.job.phase,'capture');
    assert.deepEqual(v.lastVerified,lastVerified);
    assert.equal((await call(`${endpoint}/latest.json.gz`)).status,200);
  } finally { await fs.writeFile(live,original); }
  const {lastVerified:{slot}}=JSON.parse(await fs.readFile(path.join(storage,'job.json'),'utf8'));
  const archive=path.join(storage,`checkpoint-${slot}.json.gz`);
  const bytes=await fs.readFile(archive); await fs.writeFile(archive,'invalid fixture');
  try { assert.equal((await call(`${endpoint}/latest.json.gz`)).status,503); }
  finally { await fs.writeFile(archive,bytes); }
});

test('pending job survives process restart and verifies the same accepted job ID',async()=>{
  const accepted=(await(await post(endpoint)).json()).job;
  await stop('SIGKILL'); await start();
  const v=await settle(accepted.id); assert.equal(v.job.status,'verified');
  assert.ok(v.job.attempt >= 1);
  assert.notEqual(v.lastVerified.checkpointId,lastVerified.checkpointId);
  assert.equal((await call(`${endpoint}/latest.json.gz`)).status,200);
});
