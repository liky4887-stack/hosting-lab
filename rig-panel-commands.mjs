// Branch-only command contract. No HTTP route and no generic ERP write fallback.
// Native adapters own field validation, actor-specific permission and doctype workflows.
const command = (operation, doctype, subsection = null) => Object.freeze({operation,doctype,subsection});
export const rigPanelCommands = Object.freeze({
 p01:command('update-approved-rig','Rig'),
 p02:command('record-rig-status-event','Rig Status Change'),
 p03:command('save-unsigned-daily-report','Daily Report'),
 p04:command('save-daily-report-activities','Daily Report','activities'),
 p05:command('save-daily-report-crew','Daily Report','crew'),
 p06:command('maintain-iadc-code-catalog','IADC Code'),
 p07:command('save-maintenance-rule','Maintenance Rule'),
 p08:command('record-repair','Repair Log'),
 p09:command('request-maintenance-order','Rig Maintenance Order'),
 p10:command('authorize-native-maintenance-reversal','Rig Maintenance Reversal'),
 p11:command('maintain-spare-part-catalog','Spare Part'),
 p12:command('maintain-witsml-mapping','WITSML Curve Map'),
 p13:command('maintain-rig-crew','Crew Member'),
 p14:command('record-crew-certification','Crew Certificate'),
 p15:command('record-controlled-document-metadata','Controlled Document'),
 p16:command('file-hse-incident','HSE Incident'),
 p17:command('record-rig-hours','Rig Hours Entry'),
 p18:command('request-native-automation-report','Automation Report'),
 p19:command('save-human-reviewed-proposal','Copilot Proposal'),
 p20:command('maintain-activity-class-catalog','Code Class'),
 p21:command('maintain-rate-tier-catalog','Rate Tier'),
});
const scalarName = value=>typeof value==='string'&&Boolean(value.trim())&&value.length<=140;
const result=(status, detail={})=>({status,...detail});
const rigBound=new Set(['p02','p03','p04','p05','p07','p08','p09','p10','p11','p13','p14','p15','p16','p17']);
const adapters=['verifyActor','getApprovedSlot','authorizeAndValidate','claim','getCanonicalIfPreviouslyCommitted','executeNativeOnce','saveCanonicalReceipt','readCanonicalAsActor','stageCanonical','inspectPipeline'];

export function createRigPanelCommandCoordinator(deps) {
 if(!deps||!adapters.every(name=>typeof deps[name]==='function')||!/^[a-z][a-z0-9-]{1,39}$/.test(deps.tenant??''))
  throw new Error('The scoped command path is not configured.');
 return async ({actorSession,slot,point,requestId,payload}={})=>{
  if(!Object.hasOwn(rigPanelCommands,point??'')||!Number.isSafeInteger(slot)||slot<1||slot>12||
     typeof actorSession!=='string'||!/^[A-Za-z0-9_-]{32,512}$/.test(actorSession)||
     typeof requestId!=='string'||!/^[A-Za-z0-9_-]{22,80}$/.test(requestId)||!payload||typeof payload!=='object'||Array.isArray(payload))
   return result('invalid_request');
  const {tenant}=deps, spec=rigPanelCommands[point];
  try {
   const actor=await deps.verifyActor(actorSession);
   if(!actor||actor.tenant!==tenant||!scalarName(actor.identity)||!Array.isArray(actor.points)||!actor.points.includes(point))return result('not_authorized');
   const binding=await deps.getApprovedSlot({actor,slot,tenant});
   if(!binding||binding.tenant!==tenant||binding.slot!==slot||!scalarName(binding.rig)||!Array.isArray(binding.points)||!binding.points.includes(point))return result('slot_not_approved');
   if(!Array.isArray(binding.writePoints)||!binding.writePoints.includes(point))return result('native_workflow_not_authorized');
   const targetName=binding.editTargets?.[point];
   if(binding.editTargets!==undefined&&!scalarName(targetName))return result('native_workflow_not_authorized');
   const context={tenant,actor,slot,point,requestId,rig:binding.rig,...spec,...(targetName?{targetName}:{})};
   // Must be a named native workflow, not resource POST on an arbitrary user type.
   const validated=await deps.authorizeAndValidate(context,payload);
   if(!validated||validated.approved!==true||!validated.nativeInput||(targetName&&validated.targetName!==targetName))return result('native_workflow_not_authorized');
   const ready={...context,nativeInput:validated.nativeInput};
   // Atomically claim in tenant-owned durable storage by actor, slot, point, request ID AND canonical input.
   const claim=await deps.claim(ready);
   if(!claim||!['claimed_new','recover_existing'].includes(claim.status))return result('command_conflict');
   let receipt;
   if(claim.status==='recover_existing'){
    // Never repeat an uncertain write. Find the original command's exact canonical result instead.
    receipt=await deps.getCanonicalIfPreviouslyCommitted(ready);
   }else{
    try {receipt=await deps.executeNativeOnce(ready);} catch {return result('native_result_unconfirmed');}
   }
   if(!receipt||receipt.doctype!==spec.doctype||!scalarName(receipt.name)||receipt.rig!==binding.rig||(targetName&&receipt.name!==targetName))
    return result('native_result_unconfirmed');
   await deps.saveCanonicalReceipt(ready,receipt);
   const row=await deps.readCanonicalAsActor({...ready,name:receipt.name});
   if(!row||row.doctype!==receipt.doctype||row.name!==receipt.name||
      (point==='p01'&&row.name!==binding.rig)||(rigBound.has(point)&&row.rig!==binding.rig)||
      (spec.subsection&&!Array.isArray(row[spec.subsection])))
    return result('canonical_readback_failed');
   // The adapter knows the typed rig field or approved catalog assignment; it may not stage unrelated rows.
   const fresh=await deps.stageCanonical({...ready,row,receipt});
   if(!fresh||fresh.name!==receipt.name||fresh.tenant!==tenant||fresh.matched!==true)return result('staging_unconfirmed');
   const checked=await deps.inspectPipeline({...ready,receipt,row});
   if(!checked||checked.record!==receipt.name||checked.stageAcknowledged!==true||checked.supabaseMatched!==true||
      !['matched','not_used'].includes(checked.redis)||!['approved_fields_matched','withheld_private_policy'].includes(checked.github))
    return result('pipeline_pending',{record:receipt.name});
   return result(checked.github==='approved_fields_matched'?'verified':'verified_private_no_public_export',{record:receipt.name});
  }catch{return result('operation_unconfirmed');}
 };
}
