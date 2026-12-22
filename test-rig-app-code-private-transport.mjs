import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRigAppCodePrivateTransport} from './rig-app-code-private-transport.mjs';
test('private edge adapter has no browser-asserted identity, rejects extra fields, and needs trusted service context',async()=>{
 const active='a'.repeat(43), calls=[]; const trusted=new WeakSet();
 const run=createRigAppCodePrivateTransport({authenticateCaller:r=>({allowed:trusted.has(r),source:'edge-verified'}),service:{
  read:()=>Response.json({slots:[1]}),logout:s=>s===active,login:d=>{calls.push(d);return {status:'verified',opaqueSession:active};},
 }});
 const req=(path,body,auth=true)=>{const r=new Request('https://private.invalid'+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',Cookie:'__Host-rig_actor='+active,'X-Trusted-Source':'untrusted'},body:body?JSON.stringify(body):undefined});if(auth)trusted.add(r);return r;};
 assert.equal((await run(req('/v1/session/code',{code:'fixture'},false))).status,401);
 assert.equal((await run(req('/v1/slots',null,false))).status,401);
 assert.equal((await run(req('/v1/session/code',{code:'fixture',identity:'untrusted'}))).status,401);assert.equal(calls.length,0);
 assert.deepEqual(await (await run(req('/v1/session/code',{code:'fixture'}))).json(),{opaqueSession:active});
 assert.deepEqual(calls,[{code:'fixture',trustedSource:'edge-verified'}]);
 assert.equal((await run(req('/v1/session/logout',{}))).status,200);
});
