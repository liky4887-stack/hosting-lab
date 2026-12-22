import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRigPanelCommandCoordinator,rigPanelCommands} from './rig-panel-commands.mjs';
const tenant='demo-tenant',actorSession='a'.repeat(40),rig='fixture-rig',name='fixture-canonical', requestId='x'.repeat(28);
const fixture=(point='p08')=>({actorSession,slot:1,point,requestId,payload:{input:'test only'}});
function setup(extra={}){
 const trace=[];
 const wrap=(id,callback)=>(...args)=>{trace.push(id);return callback(...args);};
 const deps={tenant,verifyActor:wrap('actor',()=>({tenant,identity:'fixture-person',points:Object.keys(rigPanelCommands)})),getApprovedSlot:wrap('slot',()=>({tenant,rig,slot:1,points:Object.keys(rigPanelCommands),writePoints:Object.keys(rigPanelCommands)})),
 authorizeAndValidate:wrap('authorize',(_c,p)=>({approved:true,nativeInput:p})),claim:wrap('claim',()=>({status:'claimed_new'})),
 getCanonicalIfPreviouslyCommitted:wrap('recover',({doctype})=>({doctype,name:doctype==='Rig'?rig:name,rig})),executeNativeOnce:wrap('execute',({doctype})=>({doctype,name:doctype==='Rig'?rig:name,rig})),
 saveCanonicalReceipt:wrap('receipt',()=>{}),readCanonicalAsActor:wrap('read',({doctype,subsection})=>({doctype,name:doctype==='Rig'?rig:name,rig,...(subsection?{[subsection]:[]}:{} )})),
 stageCanonical:wrap('stage',({receipt})=>({tenant,matched:true,name:receipt.name})),inspectPipeline:wrap('verify',({receipt})=>({record:receipt.name,stageAcknowledged:true,supabaseMatched:true,redis:'not_used',github:'approved_fields_matched'})),...extra};
 return {run:createRigPanelCommandCoordinator(deps),trace};
}
test('all 21 points have distinct workflow bindings, verified in order on fixture adapters',async()=>{
 assert.equal(Object.keys(rigPanelCommands).length,21);
 assert.equal(new Set(Object.values(rigPanelCommands).map(v=>v.operation)).size,21);
 assert.equal(rigPanelCommands.p04.subsection,'activities');assert.equal(rigPanelCommands.p05.subsection,'crew');
 for(const id of Object.keys(rigPanelCommands)){
  const {run,trace}=setup();assert.deepEqual(await run(fixture(id)),{status:'verified',record:id==='p01'?rig:name});
  assert.deepEqual(trace,['actor','slot','authorize','claim','execute','receipt','read','stage','verify']);
 }
});
test('denials and unclear native results never stage or claim success',async()=>{
 const denied=setup({authorizeAndValidate:()=>({approved:false})});assert.equal((await denied.run(fixture())).status,'native_workflow_not_authorized');assert(!denied.trace.includes('execute'));
 const broken=setup({executeNativeOnce:()=>{throw new Error('uncertain');}});assert.equal((await broken.run(fixture())).status,'native_result_unconfirmed');assert(!broken.trace.includes('stage'));
 const wrong=setup({executeNativeOnce:()=>({doctype:'Rig',name,rig:'another'})});assert.equal((await wrong.run(fixture())).status,'native_result_unconfirmed');assert(!wrong.trace.includes('stage'));
});
test('resumes from exact canonical receipt without replay and keeps broken downstream proof pending',async()=>{
 const {run,trace}=setup({claim:()=>({status:'recover_existing'}),inspectPipeline:()=>({record:name,stageAcknowledged:false,supabaseMatched:true,redis:'not_used',github:'approved_fields_matched'})});
 assert.deepEqual(await run(fixture()),{status:'pipeline_pending',record:name});assert(trace.includes('recover'));assert(!trace.includes('execute'));
});

test('actor and exact slot must both permit the requested point before native authorization',async()=>{
 const noActor=setup({verifyActor:()=>({tenant,identity:'fixture-person',points:['p09']})});
 assert.equal((await noActor.run(fixture())).status,'not_authorized');assert(!noActor.trace.includes('slot'));
 const noSlot=setup({getApprovedSlot:()=>({tenant,rig,slot:1,points:['p09']})});
 assert.equal((await noSlot.run(fixture())).status,'slot_not_approved');assert(!noSlot.trace.includes('authorize'));
});
test('an exact app edit grant requires the adapter to confirm the same named target before any native call',async()=>{
 const binding=()=>({tenant,rig,slot:1,points:['p08'],writePoints:['p08'],editTargets:{p08:name}});
 const refused=setup({getApprovedSlot:binding,authorizeAndValidate:()=>({approved:true,nativeInput:{},targetName:'other-fixture-item'})});
 assert.equal((await refused.run(fixture())).status,'native_workflow_not_authorized');assert(!refused.trace.includes('execute'));
 const allowed=setup({getApprovedSlot:binding,authorizeAndValidate:c=>({approved:true,nativeInput:{},targetName:c.targetName})});
 assert.deepEqual(await allowed.run(fixture()),{status:'verified',record:name});
 const wrongReceipt=setup({getApprovedSlot:binding,authorizeAndValidate:c=>({approved:true,nativeInput:{},targetName:c.targetName}),
  executeNativeOnce:({doctype})=>({doctype,name:'other-fixture-item',rig})});
 assert.equal((await wrongReceipt.run(fixture())).status,'native_result_unconfirmed');assert(!wrongReceipt.trace.includes('stage'));
});
