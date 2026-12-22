import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRigPrivateOriginHandler} from './rig-private-origin-http.mjs';
import {createHostingRigIdentityBroker} from './rig-hosting-exact-read.mjs';
test('private host side requires its dedicated credential and the exact approved read',async()=>{
 const key='fixture_'.repeat(7);const tenant='demo-company';const origin='https://private.invalid';const erpOrigin='https://erp.invalid';const name='Synthetic rig';let reads=0;
 const broker=createHostingRigIdentityBroker({tenant,erpOrigin,exactNames:[name],getErpLink:async()=>({site_url:erpOrigin,api_key:'demo-api-key',api_secret:'demo-api-secret'}),request:async()=>{reads++;return Response.json({data:{name,doctype:'Rig',rig_name:'Safe fixture',private_field:'do not return'}});}});
 const receive=createRigPrivateOriginHandler({broker,key,origin});const url=origin+'/v1/rig-identity';
 const send=(value,data)=>receive(new Request(url,{method:'POST',headers:{'Content-Type':'application/json',Authorization:value},body:JSON.stringify(data)}));
 const q={tenant,point:'p01',doctype:'Rig',name};
 assert.equal((await send('Bearer incorrect',q)).status,404);
 assert.equal((await send('Bearer '+key,{...q,name:'Another rig'})).status,404);
 assert.equal((await send('Bearer '+key,{...q,tenant:'wrong-tenant'})).status,404);
 assert.equal((await send('Bearer '+key,{...q,name:'x'.repeat(1200)})).status,404);
 assert.equal(reads,0);
 const r=await send('Bearer '+key,q);assert.equal(r.status,200);
 assert.deepEqual(await r.json(),{name,doctype:'Rig',rig_name:'Safe fixture'});assert.equal(reads,1);
});
