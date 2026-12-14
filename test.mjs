import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
const port=Number(process.env.TEST_SITE_PORT||17200), base=`http://127.0.0.1:${port}`;
const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,SITE_PORT:String(port)},stdio:['ignore','pipe','inherit']});
try{
  await Promise.race([once(child.stdout,'data'),once(child,'exit').then(()=>{throw Error('Server did not start');})]);
  const get=(path,options)=>fetch(base+path,{...options,signal:AbortSignal.timeout(2000)});
  const home=await get('/');assert.equal(home.status,200);assert.equal(home.headers.get('cache-control'),'no-store');const body=await home.text();assert.match(body,/AT-101/);assert.match(body,/AT-102/);
  const css=await get('/site.css');assert.equal(css.status,200);assert.equal(css.headers.get('cache-control'),'no-cache');const etag=css.headers.get('etag');assert.ok(etag);const bytes=(await css.arrayBuffer()).byteLength;
  const repeat=await get('/site.css',{headers:{'If-None-Match':etag}});assert.equal(repeat.status,304);assert.equal((await repeat.arrayBuffer()).byteLength,0);
  const stale=await get('/site.css',{headers:{'If-None-Match':'"outdated"'}});assert.equal(stale.status,200);assert.equal((await stale.arrayBuffer()).byteLength,bytes);
  assert.equal((await get('/no-such-page')).status,404);assert.equal((await get('/',{method:'POST'})).status,405);
  console.log(JSON.stringify({node:process.version,processes:1,fixtureSites:1,checks:'home, uncached CSS, cached CSS, outdated validator, unknown page, unsupported method',fullCssBodyBytes:bytes,revalidatedCssBodyBytes:0,note:'No performance or server capacity inferred. The 304 still sends headers and makes a local HTTP round trip.'},null,2));
}finally{if(child.exitCode===null)child.kill();}
