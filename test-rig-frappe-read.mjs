import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createFrappePanelAccess} from './rig-frappe-actor.mjs';
import {createScopedRigPanelHandler} from './scoped-rig-panels.mjs';
const tenant='fixture-tenant',erp='https://erp-fixture.invalid',identity='operator@fixture.invalid',opaque='a'.repeat(40);
const rig='Fixture rig',name='report with spaces';
const fixtureRow={name,doctype:'Daily Report',rig,private_data:'never return',activities:[{start_time:'07:00',end_time:'07:12',notes:'never return'}]};
function fixture(){
 const calls=[];let revoked=false,allowed=true,doc=fixtureRow;
 const access=createFrappePanelAccess({tenant,origin:erp,now:()=>100,readSession:()=>revoked?null:
   {tenant,erpOrigin:erp,erpUser:identity,expiresAt:1000,individualAccessToken:'only-fake-fixture'},readApprovedPoints:()=>['p04'],
  request:(url,opts)=>{calls.push(String(url));assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'Bearer only-fake-fixture');
   return url.pathname.endsWith('.get_logged_user')?Response.json({message:identity}):allowed?Response.json({data:doc}):new Response(null,{status:403});}});
 const run=createScopedRigPanelHandler({tenant,...access,getApprovedSlot:()=>({tenant,slot:2,rig,points:['p04'],records:{p04:name}})});
 const request=()=>new Request('https://fixture.invalid/v1/slots/2/panels/p04',{headers:{Cookie:`__Host-rig_actor=${opaque}`}});
 return {access,run,request,calls,revoke:()=>{revoked=true;},deny:()=>{allowed=false;},setDoc:v=>{doc=v;}};
}
test('built-in ERP GET uses only verified individual actor and exact approved parent; projects safe child fields',async()=>{
 const {run,request,calls}=fixture();const response=await run(request());assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{fields:[{label:'1. start time',value:'07:00'},{label:'1. end time',value:'07:12'}]});
 assert.deepEqual(calls,[`${erp}/api/method/frappe.auth.get_logged_user`,`${erp}/api/resource/Daily%20Report/report%20with%20spaces`]);
});
test('native permission denial, mismatched record and revoked session fail closed',async()=>{
 const a=fixture();a.deny();assert.equal((await a.run(a.request())).status,404);
 const b=fixture();b.setDoc({...fixtureRow,rig:'another fixture'});assert.equal((await b.run(b.request())).status,404);
 const c=fixture();const actor=await c.access.verifyActor(opaque);
 assert.equal(await c.access.readExactAsActor({actor:{...actor},tenant,point:'p04',doctype:'Daily Report',name}),null);
 assert.equal(await c.access.readExactAsActor({actor,tenant,point:'p04',doctype:'Repair Log',name}),null);
 c.revoke();assert.equal(await c.access.readExactAsActor({actor,tenant,point:'p04',doctype:'Daily Report',name}),null);
 assert.equal(c.calls.length,1);
});
