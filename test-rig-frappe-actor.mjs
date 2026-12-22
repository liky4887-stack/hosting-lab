import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFrappeActorResolver} from './rig-frappe-actor.mjs';
const tenant='test-rig',origin='https://erp-fixture.invalid',opaqueSession='a'.repeat(40),erpUser='operator@example.invalid';
const fixture={tenant,erpOrigin:origin,erpUser,expiresAt:2000,individualAccessToken:'synthetic-fixture-credential'};
function setup(patch={},server=()=>Response.json({message:erpUser})){
 const calls=[];return {calls,resolve:createFrappeActorResolver({tenant,origin,now:()=>1000,
  readSession:async input=>{assert.deepEqual(input,{tenant,opaqueSession});return {...fixture,...patch};},
  readApprovedPoints:async input=>{assert.deepEqual(input,{tenant,identity:erpUser});return ['p01','p08'];},
  request:async (url,options)=>{calls.push({url:String(url),options});return server();}})};
}
test('fixed Frappe site confirms exact individually approved user; actor object contains no credential',async()=>{
 const {calls,resolve}=setup();assert.deepEqual(await resolve(opaqueSession),{tenant,identity:erpUser,points:['p01','p08']});
 assert.equal(calls[0].url,`${origin}/api/method/frappe.auth.get_logged_user`);assert.equal(calls[0].options.redirect,'error');
 assert.equal(calls[0].options.headers.Authorization,'Bearer synthetic-fixture-credential');
});
test('cross-tenant, wrong site, stale sessions, and common shared identities never reach ERP',async()=>{
 for(const patch of [{tenant:'another-rig'},{erpOrigin:'https://other.invalid'},{expiresAt:1000},{erpUser:'Administrator'}, {erpUser:'Guest'}]){
  const {calls,resolve}=setup(patch);assert.equal(await resolve(opaqueSession),null);assert.equal(calls.length,0);
 }
});
test('revoked or wrong native actor and malformed response fail closed',async()=>{
 for(const reply of [()=>new Response(null,{status:401}),()=>Response.json({message:'different@example.invalid'}),()=>Response.json({message:'x'.repeat(20000)})]){
  const {resolve}=setup({},reply);assert.equal(await resolve(opaqueSession),null);
 }
});
