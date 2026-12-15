import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const source = process.argv[2] ? path.resolve(process.argv[2]) : fileURLToPath(new URL('../',import.meta.url));
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import net from 'node:net';
const dir = await fs.mkdtemp(path.join(os.tmpdir(),'lab-synthetic-'));
const original = path.join(dir,'data'), restored = path.join(dir,'restored');
const access = path.join(dir,'access.json');
const k = randomBytes(32).toString('base64url');
await fs.writeFile(access,JSON.stringify([{role:'owner',sha256:createHash('sha256').update(k).digest('hex')}]),{mode:0o600});
const hint=net.createServer(); hint.listen(0,'127.0.0.1'); await once(hint,'listening');
const {port}=hint.address(); await new Promise(r=>hint.close(r));
const env={...process.env, PORT:String(port), LAB_DATA_DIR:original, LAB_ACCESS_FILE:access, LAB_TEST_FIXTURES:'1', LAB_TEST_MONITOR_INTERVAL_MS:'5000', BOTKEEP_STATUS_URL:''};
let child;
async function stop(){if(child?.exitCode===null&&child.signalCode===null){ const p=once(child,'exit'); child.kill(); await p; }}
async function start(labDir){child=spawn(process.execPath,['server.mjs'],{cwd:source,env:{...env, LAB_DATA_DIR:labDir},stdio:['ignore','pipe','inherit']}); await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('start failed');})]);}
const site='/sites/benchmark/';
const range='/services/benchmark/db/api/events';
const view='/checkpoints/benchmark.json.gz';
async function req(url,{assertStatus=200,method='GET',body,accept='application/json',extra={}}={}){
  const t=performance.now();
  const r=await fetch(`http://127.0.0.1:${port}${url}`,{method,body,redirect:'manual',headers:{authorization:`Bearer ${k}`,accept,...extra}});
  const b=Buffer.from(await r.arrayBuffer()); const elapsed=performance.now()-t;
  assert.equal(r.status,assertStatus,`${method} ${url} ${b.toString().slice(0,250)}`); return {ms:elapsed,headers:r.headers,b};
}
const post=(route,body,assertStatus=200)=>req(route,{method:'POST',body:new URLSearchParams(body),assertStatus});
function stats(arr){const sorted=arr.toSorted((a,b)=>a-b),fmt=x=>+x.toFixed(2);return {n:arr.length,p50:fmt(sorted[Math.ceil(sorted.length*.5)-1]),p95:fmt(sorted[Math.ceil(sorted.length*.95)-1]),p99:fmt(sorted[Math.ceil(sorted.length*.99)-1])};}
function seed(){
  const partitions=[{},{},{},{}];
  function add(name,d){let h=0; for(const c of `${name}:${d.id}`) h=(h*31+c.codePointAt(0))>>>0; const dest=partitions[h%4]; (dest[d.created_at.slice(0,7)]??={})[name]??=[]; dest[d.created_at.slice(0,7)][name].push(d);}
  for(let i=0;i<2400;i++){
    const year=2025+(i%24>=12?1:0),month=String((i%12)+1).padStart(2,'0');
    let payload=''; for(let j=0;j<30;j++) payload+=createHash('sha256').update(`${i}:${j}`).digest('hex');
    add('events',{id:`event-${i.toString(16).padStart(5,'0')}`,created_at:`${year}-${month}-01T00:00:00Z`,payload});
  }
  for(let i=0;i<4;i++) add('محتوى_الموقع',{id:`site-${i}`,created_at:'2026-01-01T00:00:00Z',عنوان:`Synthetic ${i}`,نص:'Demo text'});
  return partitions.map(p=>JSON.stringify({format:2,partitions:p}));
}
try {
  await start(original);
  await post('/tenants/add',{id:'benchmark',name:'Synthetic Benchmark'},201);
  await post('/pipeline/run?account=benchmark&kind=db',{});
  await post('/operations/bindings/benchmark/bot-1',{reference:'sim://fixture/test-worker'});
  await stop();
  const files=seed();
  await Promise.all(files.map((body,i)=>fs.writeFile(path.join(original,'db','benchmark',`store-${i+1}.json`),body)));
  const inputBytes=files.map(x=>Buffer.byteLength(x)).reduce((a,b)=>a+b,0);
  await start(original);
  for(let i=0;i<4;i++) await Promise.all([req(site),req(site+'?cache=bypass'),req(range+'?month=2026-01'),req(range)]);
  const warm=[], bypass=[], ranged=[], full=[];
  for(let i=0;i<30;i++){
    let w, b, r, f;
    if(i%2===0){ w=await req(site); b=await req(site+'?cache=bypass'); r=await req(range+'?month=2026-01'); f=await req(range); }
    else { f=await req(range); r=await req(range+'?month=2026-01'); b=await req(site+'?cache=bypass'); w=await req(site); }
    assert.equal(w.headers.get('x-lab-cache'),'hit'); assert.equal(b.headers.get('x-lab-cache'),'bypass');
    assert.equal(JSON.parse(r.b).docs.length,100); assert.equal(JSON.parse(f.b).docs.length,2400);
    warm.push(w.ms); bypass.push(b.ms); ranged.push(r.ms); full.push(f.ms);
  }
  const separate=[], mixed=[], archives=[];
  for(let round=0;round<12;round++){
    const sites=()=>Promise.all(Array.from({length:8},()=>req(site)));
    const ctrl=async()=>{for(const r of await sites()){assert.equal(r.headers.get('x-lab-cache'),'hit'); separate.push(r.ms);}};
    const overlap=async()=>{const [a,g]=await Promise.all([req(view),sites()]); archives.push(a.ms); for(const r of g){assert.equal(r.headers.get('x-lab-cache'),'hit'); mixed.push(r.ms);}};
    if(round%2===0){await ctrl(); await overlap();}else{await overlap(); await ctrl();}
  }
  const snapshot=await req(view), bundle=JSON.parse(gunzipSync(snapshot.b));
  assert.equal(bundle.tenant,'benchmark'); assert.equal(Object.keys(bundle.shards).length,4); assert.equal(bundle.tenantBindings,undefined);
  await req(range,{method:'POST',body:JSON.stringify({payload:'after-checkpoint'}),extra:{'content-type':'application/json'},assertStatus:201});
  assert.equal(JSON.parse((await req(range)).b).docs.length,2401);
  const saved=path.join(dir,'checkpoint.json.gz'); await fs.writeFile(saved,snapshot.b);
  await stop();
  const t0=performance.now();
  await promisify(execFile)(process.execPath,['server.mjs','restore',saved,'benchmark','demo-lab/benchmark','data-checkpoints'],{cwd:source,env:{...env,LAB_DATA_DIR:restored}});
  await start(restored);
  const recovered=await req(range); const restoredMs=performance.now()-t0;
  const recoveredDocs=JSON.parse(recovered.b).docs;
  assert.equal(recoveredDocs.length,2400); assert.equal(recoveredDocs.some(d=>d.payload==='after-checkpoint'),false);
  const recoveredSite=(await req(site)).b.toString(); assert.ok([0,1,2,3].every(i=>recoveredSite.includes(`Synthetic ${i}`)));
  const op=JSON.parse((await req('/operations?account=benchmark')).b); assert.equal(op.bindings['bot-1'],undefined);
  console.log(JSON.stringify({node:process.version,elapsed:'loopback HTTP, includes full response body, milliseconds', inputBytes, warm:stats(warm), bypass:stats(bypass), ranged:stats(ranged), full:stats(full), hot8:stats(separate), hot8WithArchive:stats(mixed), archives:stats(archives), compressedBytes:snapshot.b.length, restoredAndReadMs:+restoredMs.toFixed(0), backupOutcomes:'2400 expected; 2400 recovered; all four synthetic site records present; post-snapshot write and bot binding absent'},null,2));
} finally {await stop(); await fs.rm(dir,{recursive:true,force:true});}
