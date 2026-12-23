// Internal read contract for the Cloudflare scene. Never mount this route without
// a trusted individual-session validator, explicit slot registry and native reader.
// readExactAsActor must enforce the verified actor's effective ERP permissions.
const spec = (doctype, fields, relation = 'rig', child = null) => Object.freeze({doctype,fields:Object.freeze(fields.split(' ')),relation,child});
export const scopedPanelSpecs = Object.freeze({
 p01:spec('Rig','rig_name current_status rig_type','identity'),
 p02:spec('Rig Status Change','status changed_at'),
 p03:spec('Daily Report','report_date report_number tour'),
 p04:spec('Daily Report','start_time end_time','rig','activities'),
 p05:spec('Daily Report','crew_position hours','rig','crew'),
 p06:spec('IADC Code','code code_kind title','assigned'),
 p07:spec('Maintenance Rule','interval_hours last_service_date use_equipment_meter'),
 p08:spec('Repair Log','repair_date downtime_hours repair_note'),
 p09:spec('Rig Maintenance Order','quantity work_summary approved_at'),
 p10:spec('Rig Maintenance Reversal','reason reversed_cost'),
 p11:spec('Spare Part','part_code part_name on_hand reorder_level'),
 p12:spec('WITSML Curve Map','platform_field mnemonic','assigned'),
 p13:spec('Crew Member','position status'),
 p14:spec('Crew Certificate','certificate_kind expiry_date'),
 p15:spec('Controlled Document','title doc_kind revision valid_until'),
 p16:spec('HSE Incident','incident_date incident_kind incident_status'),
 p17:spec('Rig Hours Entry','hours entry_date'),
 p18:spec('Automation Report','report_type period_start period_end headline','assigned'),
 p19:spec('Copilot Proposal','status ai_drafted','assigned'),
 p20:spec('Code Class','code activity_class','assigned'),
 p21:spec('Rate Tier','tier_name rate','assigned'),
});
const route = /^\/v1\/slots\/([1-9]|1[0-2])(?:\/(?:panels\/(p(?:0[1-9]|1[0-9]|2[01]))|media\/(wide|portrait)))?$/;
const configuredName = name => typeof name==='string'&&name.trim()&&name.length<=140;
const json = (body,status=200) => Response.json(body,{status,headers:{'Cache-Control':'no-store, private','Vary':'Cookie','X-Content-Type-Options':'nosniff'}});
const notFound = () => json({error:'not_found'},404);
const scalar = value => (typeof value==='string'||typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value)))&&String(value).length<=1500;

export function createScopedRigPanelHandler({tenant, verifyActor, getApprovedSlot, readExactAsActor, listSlots, readWorkspace, appSessionExpiry=false}) {
 if (!/^[a-z][a-z0-9-]{1,39}$/.test(tenant||'')||![verifyActor,getApprovedSlot,readExactAsActor].every(f=>typeof f==='function'))
  throw new Error('Scoped Rig panels are not configured.');
 return async request => {
  const url=new URL(request.url), match=route.exec(url.pathname);
  const roster=url.pathname==='/v1/slots';
  if(request.method!=='GET'||(!match&&!roster)||url.search)return notFound();
  const auth=/^__Host-rig_actor=([a-zA-Z0-9_-]{32,512})$/.exec(request.headers.get('Cookie')||'');
  if(!auth)return json({error:'sign_in_required'},401);
  try {
   const actor=await verifyActor(auth[1]);
   if(!actor||actor.tenant!==tenant||!configuredName(actor.identity)||!Array.isArray(actor.points))return json({error:'sign_in_required'},401);
   if(roster){
    if(typeof listSlots!=='function')return notFound();
    const slots=await listSlots({tenant,actor});
    if(!Array.isArray(slots)||slots.length>12||new Set(slots).size!==slots.length||slots.some(v=>!Number.isSafeInteger(v)||v<1||v>12))return notFound();
    if(appSessionExpiry){
     if(!Number.isSafeInteger(actor.expiresAt))return json({error:'sign_in_required'},401);
     const workspace=typeof readWorkspace==='function'?await readWorkspace({tenant,actor,slots}):null;
     return json({slots,expiresAt:Math.floor(actor.expiresAt/1000),...(workspace?{workspace}:{})});
    }
    return json({slots});
   }
   const slot=Number(match[1]), map=await getApprovedSlot({tenant,slot,actor});
   if(map?.tenant===tenant&&map.slot===slot&&map.status==='pending_real')return match[2]||match[3]?notFound():json({slot,status:'pending_real'});
   if(!map||!configuredName(map.rig)||map.slot!==slot||map.tenant!==tenant||!Array.isArray(map.points)||
      !map.records||typeof map.records!=='object'||Array.isArray(map.records))return notFound();
   const allowed=Object.keys(scopedPanelSpecs).filter(id=>actor.points.includes(id)&&map.points.includes(id));
   if(match[3]){const art=map.media?.[match[3]];return art?json({asset:art}):notFound();}
   if(!match[2])return json({slot,status:'linked',points:allowed,...(typeof map.hasArt==='boolean'?{hasArt:map.hasArt}:{})});
   const point=match[2];if(!allowed.includes(point))return notFound();
   const s=scopedPanelSpecs[point],name=s.relation==='identity'?map.rig:map.records[point];
   if(name==null)return json({fields:[]});
   if(!configuredName(name))return notFound();
   const row=await readExactAsActor({actor,tenant,point,doctype:s.doctype,name});
   if(!row||row.name!==name||row.doctype!==s.doctype||(s.relation==='rig'&&row.rig!==map.rig))return notFound();
   const selected=s.child?(Array.isArray(row[s.child])?row[s.child].slice(0,6):[]):[row];
   const fields=[];
   for(const [i,r] of selected.entries()) {
    if(!r||typeof r!=='object')continue;
    for(const k of s.fields)if(Object.hasOwn(r,k)&&scalar(r[k]))fields.push({label:s.child?`${i+1}. ${k.replaceAll('_',' ')}`:k.replaceAll('_',' '),value:String(r[k])});
   }
   return json({fields:fields.slice(0,20)});
  } catch {return json({error:'panel_unavailable'},502);}
 };
}
