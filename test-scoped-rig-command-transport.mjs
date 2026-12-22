import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createScopedRigCommandTransport} from './scoped-rig-command-transport.mjs';
const actor='a'.repeat(40), requestId='r'.repeat(30), caller={authenticated:true};
const url='https://rig-panels.internal/v1/slots/12/panels/p08/commands';
const request=(body={requestId,payload:{note:'fixture'}},opts={})=>new Request(opts.url??url,{method:'POST',headers:{Cookie:`__Host-rig_actor=${actor}`,'Content-Type':'application/json',...opts.headers},body:typeof body==='string'?body:JSON.stringify(body)});
const fixture=(result={status:'verified',record:'do-not-expose-canonical-id'})=>{const calls=[];return {calls,run:createScopedRigCommandTransport({trustedCaller:id=>id===caller,runCommand:args=>{calls.push(args);return result;}})};};
test('takes the trusted transport, exact actor cookie and fixed path; projects a status only',async()=>{
 const {run,calls}=fixture();const res=await run(request(),caller);assert.equal(res.status,200);assert.equal(res.headers.get('Cache-Control'),'no-store, private');
 assert.deepEqual(await res.json(),{status:'verified'});assert.deepEqual(calls,[{actorSession:actor,slot:12,point:'p08',requestId,payload:{note:'fixture'}}]);
});
test('reports pending as pending, including uncertain native writes',async()=>{
 const {run}=fixture({status:'native_result_unconfirmed'});const res=await run(request(),caller);assert.equal(res.status,202);assert.deepEqual(await res.json(),{status:'native_result_unconfirmed'});
});
test('rejects untrusted transport, browser identity headers, wrong paths, duplicate cookies, and input smuggling',async()=>{
 const {run,calls}=fixture();
 assert.equal((await run(request(undefined,{headers:{'X-Service-Identity':'fake'}}),{})).status,404);
 assert.equal((await run(request(undefined,{url:`${url}?tenant=other`}),caller)).status,404);
 assert.equal((await run(request(undefined,{url:url.replace('p08','p22')}),caller)).status,404);
 assert.equal((await run(request(undefined,{headers:{Cookie:`__Host-rig_actor=${actor}; __Host-rig_actor=${actor}`}}),caller)).status,401);
 assert.equal((await run(request({requestId,payload:{},slot:4}),caller)).status,400);
 assert.equal((await run(request({requestId,payload:{note:'a'.repeat(33000)}}),caller)).status,400);
 assert.equal((await run(request(undefined,{headers:{'Content-Type':'text/plain'}}),caller)).status,415);
 assert.equal((await run(request('{'),caller)).status,400);
 assert.deepEqual(calls,[]);
});
