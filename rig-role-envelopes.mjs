// Reviewed role envelopes. They restrict exact grants, never create them.
const own=(o,k)=>Object.hasOwn(o,k);
const plain=v=>v&&Object.getPrototypeOf(v)===Object.prototype;
const keys=(v,k)=>plain(v)&&Object.keys(v).length===k.length&&Object.keys(v).every(s=>k.includes(s));
export const approvedIdentity=v=>typeof v==='string'&&v.length>=1&&v.length<=140&&v===v.trim()&&!/[\u0000-\u001f\u007f]/.test(v);
const slot=v=>Number.isSafeInteger(v)&&v>=1&&v<=12;
const profile=(scope,domains)=>Object.freeze({scope,domains:Object.freeze(domains)});
export const roleEnvelopes=Object.freeze({
 'operation-manager':profile('fleet',['task-analytics']),
 'superintendent':profile('fleet',['rig-identity','rig-status','task-analytics','drilling','mechanical','electrical','hse','rig-stores']),
 'safety-director':profile('fleet',['hse']), 'safety-officer':profile('own',['hse']),
 'mechanical-supervisor':profile('fleet',['mechanical']), 'electrical-supervisor':profile('fleet',['electrical']),
 'mechanic':profile('assigned',['mechanical']), 'electrician':profile('assigned',['electrical']),
 'tool-pusher':profile('own',['drilling']), 'night-pusher':profile('own',['drilling']),
 'driller':profile('own',['driller-record']),
 'rig-storeman':profile('own',['rig-stores']), 'lahib-central-stores':profile('separate',['lahib-stores']),
 'purchasing-manager':profile('separate',['procurement']), 'truck-pusher':profile('separate',['transport']),
 'camp-boss':profile('separate',['camp-fleet']), 'rig-camp-supervisor':profile('separate',['camp-local']),
});
// Same point can hold different specialties, so classification is per canonical record.
// Timesheets, personnel, reversals, finance and unrelated generic reports stay outside this first pilot.
const allowedPointDomains=Object.freeze({
 p01:['rig-identity'],p02:['rig-status'],p03:['drilling','driller-record'],p04:['drilling','driller-record'],p06:['drilling'],
 p07:['mechanical','electrical'],p08:['mechanical','electrical'],p09:['mechanical','electrical'],p11:['mechanical','electrical','rig-stores'],
 p12:['drilling'],p14:['hse'],p15:['drilling','mechanical','electrical','hse','rig-stores'],p16:['hse'],p18:['task-analytics'],
});
const fail=()=>{throw new Error('Invalid private role scope.');};
function itemKey(slot,point,name){return JSON.stringify([slot,point,name]);}
/** Classifications and assignments must be curated independently of the inbound request.
 * Manifest policies restrict existing exact grants; legacy resolver still verifies each item.
 * This initial operating pilot grants no writes even when a role has an approval remit.
 */
export function checkRigEnrollmentManifest({manifest,profiles,classifications}={}){
 if(!keys(manifest,['slots','members','artwork'])||!Array.isArray(manifest.slots)||!Array.isArray(manifest.members)||!Array.isArray(classifications)||!Array.isArray(profiles))fail();
 const bound=new Map(manifest.slots.map(s=>[s?.slot,s]));
 const domains=new Map();
 for(const x of classifications){
  if(!keys(x,['slot','point','name','domain'])||!slot(x.slot)||!approvedIdentity(x.name)||!own(allowedPointDomains,x.point)||!allowedPointDomains[x.point].includes(x.domain))fail();
  const r=bound.get(x.slot);
  if(r?.status!=='linked'||!r.points?.includes(x.point)||(x.point==='p01'?r.rig:r.records?.[x.point])!==x.name)fail();
  const k=itemKey(x.slot,x.point,x.name);if(domains.has(k))fail(); domains.set(k,x.domain);
 }
 const byName=new Map();
 for(const p of profiles){
  if(!keys(p,['identity','role','assignedSlots'])||!approvedIdentity(p.identity)||typeof p.role!=='string'||!own(roleEnvelopes,p.role)||byName.has(p.identity)||!Array.isArray(p.assignedSlots)||!p.assignedSlots.every(slot)||new Set(p.assignedSlots).size!==p.assignedSlots.length)fail();
  const rule=roleEnvelopes[p.role];
  if(rule.scope==='own'&&p.assignedSlots.length!==1||rule.scope==='assigned'&&!p.assignedSlots.length||['fleet','separate'].includes(rule.scope)&&p.assignedSlots.length)fail();
  byName.set(p.identity,{profile:p,rule});
 }
 const enrolledCandidates=new Set(),seen=new Set();
 for(const m of manifest.members){
  const p=byName.get(m?.identity);if(!p||seen.has(m.identity)||m.viewOnly!==true||!Array.isArray(m.grants))fail();seen.add(m.identity);
  const {rule,profile}=p;
  let reads=0;
  for(const g of m.grants){
   if(!slot(g?.slot)||rule.scope==='separate'||(rule.scope!=='fleet'&&!profile.assignedSlots.includes(g.slot))||!Array.isArray(g.points)||!Array.isArray(g.items)||!Array.isArray(g.writePoints)||g.writePoints.length)fail();
   if(g.points.length!==g.items.length||g.points.some(q=>!g.items.some(i=>i?.point===q)))fail();
   for(const i of g.items){
    if(i?.view!==true||i?.edit!==false||!rule.domains.includes(domains.get(itemKey(g.slot,i.point,i.name))))fail(); reads++;
   }
  }
  if(reads>0)enrolledCandidates.add(m.identity);
 }
 if(seen.size!==byName.size)fail();
 return Object.freeze({canEnroll:identity=>enrolledCandidates.has(identity)});
}

// Fixed, non-secret Cloudflare labels for role-assigned codes. The private
// manifest must still supply exact approved items and the applicable rig(s).
// A label is not a group grant and does not create an account by existing.
export const rigRoleSecretNames=Object.freeze({
 'operation-manager':'RIG_EMPLOYEE_CODE_001',
 'superintendent':'RIG_EMPLOYEE_CODE_002',
 'safety-director':'RIG_EMPLOYEE_CODE_003',
 'safety-officer':'RIG_EMPLOYEE_CODE_004',
 'mechanical-supervisor':'RIG_EMPLOYEE_CODE_005',
 'electrical-supervisor':'RIG_EMPLOYEE_CODE_006',
 'mechanic':'RIG_EMPLOYEE_CODE_007',
 'electrician':'RIG_EMPLOYEE_CODE_008',
 'tool-pusher':'RIG_EMPLOYEE_CODE_009',
 'night-pusher':'RIG_EMPLOYEE_CODE_010',
 'driller':'RIG_EMPLOYEE_CODE_011',
 'rig-storeman':'RIG_EMPLOYEE_CODE_012',
 'lahib-central-stores':'RIG_EMPLOYEE_CODE_013',
 'truck-pusher':'RIG_EMPLOYEE_CODE_014',
 'purchasing-manager':'RIG_EMPLOYEE_CODE_015',
 'camp-boss':'RIG_EMPLOYEE_CODE_016',
 'rig-camp-supervisor':'RIG_EMPLOYEE_CODE_017',
});
export function roleSecretBindings({manifest,profiles,classifications}={}){
 const policy=checkRigEnrollmentManifest({manifest,profiles,classifications});
 return Object.freeze(profiles.filter(p=>p.identity===p.role&&policy.canEnroll(p.identity)).map(p=>Object.freeze({identity:p.role,name:rigRoleSecretNames[p.role]})));
}
