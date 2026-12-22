import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createScopedRigPanelHandler,scopedPanelSpecs} from './scoped-rig-panels.mjs';
const tenant='demo-tenant',token='a'.repeat(48), identity='individual-fixture';
const body=(suffix='',cookie=token)=>new Request(`https://rig-panels.internal/v1/slots/1${suffix}`,{headers:{Cookie:`__Host-rig_actor=${cookie}`}});
const map={tenant,slot:1,rig:'Rig fixture A',points:['p01','p04','p06','p08','p19'],records:{p04:'Report fixture A',p06:'Code fixture A',p08:'Repair fixture A'}};
const fixtures={
 'Repair Log':{name:map.records.p08,doctype:'Repair Log',rig:map.rig,repair_date:'2026-01-01',downtime_hours:0,private_url:'never transmitted'},
 'Daily Report':{name:map.records.p04,doctype:'Daily Report',rig:map.rig,activities:[{start_time:'00:10',end_time:'00:35',remarks:'not allowed'}]},
};
function setup(extra={}){
 const calls=[];const run=createScopedRigPanelHandler({tenant,verifyActor:async key=>key===token?{tenant,identity,points:['p01','p04','p08','p19']}:null,
 getApprovedSlot:async()=>map,readExactAsActor:async contract=>{calls.push(contract);return fixtures[contract.doctype];},...extra});return {run,calls};
}
test('all 21 features are mapped, intersection of actor and slot grants is enforced',async()=>{
 const {run,calls}=setup();assert.equal(Object.keys(scopedPanelSpecs).length,21);
 assert.equal((await run(body('','b'.repeat(48)))).status,401);
 assert.deepEqual(await (await run(body())).json(),{slot:1,status:'linked',points:['p01','p04','p08','p19']});
 assert.equal((await run(body('/panels/p06'))).status,404);assert.equal(calls.length,0);
});
test('reads a distinct exact custom record using the verified individual and emits only allowed fields',async()=>{
 const {run,calls}=setup();const result=await run(body('/panels/p08'));
 assert.deepEqual(await result.json(),{fields:[{label:'repair date',value:'2026-01-01'},{label:'downtime hours',value:'0'}]});
 assert.deepEqual(calls.map(x=>[x.actor.identity,x.doctype,x.name]),[[identity,'Repair Log',map.records.p08]]);
 assert.match(result.headers.get('Cache-Control'),/no-store/);
 assert.deepEqual(await (await run(body('/panels/p19'))).json(),{fields:[]});
 assert.deepEqual(await (await run(body('/panels/p04'))).json(),{fields:[{label:'1. start time',value:'00:10'},{label:'1. end time',value:'00:35'}]});
});
test('mismatched tenant, slot, caller-supplied record IDs and foreign-Rig response fail closed',async()=>{
 const wrongTenant=setup({getApprovedSlot:async()=>({...map,tenant:'other'})});assert.equal((await wrongTenant.run(body())).status,404);assert.equal(wrongTenant.calls.length,0);
 const wrongRig=setup({readExactAsActor:async()=>({...fixtures['Repair Log'],rig:'Rig fixture B'})});assert.equal((await wrongRig.run(body('/panels/p08'))).status,404);
 const {run,calls}=setup();assert.equal((await run(body('/panels/p08?name=foreign'))).status,404);assert.equal(calls.length,0);
});
