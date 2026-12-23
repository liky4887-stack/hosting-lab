// Local composition candidate. No server mounts this module or provides authenticators.
// Both caller checks must be supplied by verified infrastructure in the target environment.
import {checkRigEnrollmentManifest,approvedIdentity,roleSecretBindings} from './rig-role-envelopes.mjs';
import {buildRigAppCodeVerifier} from './rig-app-code.mjs';
import {createRigAppCodeReadService} from './rig-app-code-read-service.mjs';
import {createRigAppCodePrivateTransport} from './rig-app-code-private-transport.mjs';
import {createRigPostgresAppRegistry} from './rig-postgres-app-registry.mjs';
import {createRigMemberViewResolver} from './rig-member-views.mjs';
import {issuedLoginRoles,loginOnlyWorkspace} from './rig-issued-role-workspaces.mjs';
import {nativeWorkspaceViews,workspaceRole,safeNativeWorkspace} from './rig-workspace-projection.mjs';
const report=(status,error)=>Response.json(error?{error}:{ok:true},{status,headers:{'Cache-Control':'no-store, private','X-Content-Type-Options':'nosniff'}});
const staffOrigin='https://rig-panels.internal';
const ownerOrigin='https://rig-owner-enrollment.internal';
const codeOK=v=>typeof v==='string'&&/^[A-Za-z0-9]{24}$/.test(v);
async function smallBody(request){
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('Content-Type')??'')||!request.body)return null;
 const reader=request.body.getReader(),dec=new TextDecoder('utf-8',{fatal:true});let length=0,body='';
 try{for(;;){const {value,done}=await reader.read();if(done)break;length+=value.byteLength;if(length>768){await reader.cancel();return null;}body+=dec.decode(value,{stream:true});}return JSON.parse(body+dec.decode());}
 catch{return null;}finally{reader.releaseLock();}
}
function createEnrollmentStore({tenant,pool}){
 return async ({record,operator})=>{
  if(record.tenant!==tenant||!approvedIdentity(operator))return false;
  const r=await pool.query(`WITH added AS (
     INSERT INTO rig_access.member_codes(tenant,identity,scheme,code_index,salt,digest,revision,active)
     VALUES ($1,$2,$3,$4,$5,$6,$7,true) ON CONFLICT DO NOTHING RETURNING identity
   ) INSERT INTO rig_access.auth_audit(tenant,identity,event,operator)
     SELECT $1,identity,'enroll',$8 FROM added RETURNING event_id`,[tenant,record.identity,record.scheme,record.codeIndex,record.salt,record.digest,record.revision,operator]);
  return r.rowCount===1;
 };
}
/** Separate adapters/entry surfaces. Never mount the owner handler on the Worker-facing runtime.
 * Owner principal is pinned out of band. Auth callbacks cannot rely on unverified headers,
 * a caller-provided member label, a role cookie, or the person's existing staff code.
 */
export function createPrivateRigStaffReceiver({tenant,manifest,profiles,classifications,runtimePool,privateRegistry,indexKey,erpOrigin,readCredential,request,readExact,now,authenticateStaffTransport,roleWorkspaces=false,loginOnlyRoles=[],archiveSlots=[],readArchive,readWorkspaceData}={}){
 if(typeof authenticateStaffTransport!=='function')throw new Error('Private staff receiver is not configured.');
 const validatedManifest=structuredClone(manifest);
 checkRigEnrollmentManifest({manifest:validatedManifest,profiles, classifications});
 if(!Array.isArray(loginOnlyRoles)||new Set(loginOnlyRoles).size!==loginOnlyRoles.length||loginOnlyRoles.some(role=>typeof role!=='string'||!Object.hasOwn(issuedLoginRoles,role)||profiles.some(p=>p.identity===role||p.role===role)))throw Error('Invalid login-only profile.');
 const noGrantRoles=new Set(loginOnlyRoles);
 const bindings=new Map(structuredClone(profiles).map(p=>[p.identity,p.role]));
 for(const role of noGrantRoles){bindings.set(role,role);validatedManifest.members.push({identity:role,viewOnly:true,grants:[]});}

 const grants=createRigMemberViewResolver({tenant,...validatedManifest,requireExactItems:true});
 const approvedArchiveSlots=new Set(Array.isArray(archiveSlots)&&archiveSlots.length<=3&&archiveSlots.every(s=>Number.isInteger(s)&&s>=1&&s<=12)?archiveSlots:[]);
 const readWorkspace=roleWorkspaces===true?async ({tenant:requested,actor,slots})=>{
  if(requested!==tenant||actor?.tenant!==tenant||!bindings.has(actor.identity))return null;
  const role=bindings.get(actor.identity),views=[];
  if(typeof readWorkspaceData==='function'&&actor.identity===role&&workspaceRole(role)&&(role==='operation-manager'||noGrantRoles.has(actor.identity))){
   try{const data=safeNativeWorkspace(await readWorkspaceData({tenant,role}),role);if(data)return data;}catch{/* A failed source is not empty. */}
   return {version:1,role,views:nativeWorkspaceViews[role].map(key=>({key,state:'unavailable',rows:[]}))};
  }
  if(noGrantRoles.has(actor.identity))return {version:1,role,views:loginOnlyWorkspace(role)};
  if(role==='superintendent'){
   const rows=slots.map(k=>({title:`Rig slot ${String(k).padStart(2,'0')}`}));
   views.push({key:'fleet',state:rows.length?'ready':'empty',rows});
   if(actor.identity==='superintendent'&&typeof readArchive==='function'&&approvedArchiveSlots.size){
    const grantsForArchive=(await Promise.all(slots.filter(slot=>approvedArchiveSlots.has(slot)).map(slot=>grants.getApprovedSlot({tenant,actor,slot})))).filter(g=>g?.status==='linked'&&g.points.includes('p01'));
    if(grantsForArchive.length){
     try{
      const pages=await Promise.all(grantsForArchive.map(async ({rig})=>({rig,rows:await readArchive({tenant,rig})})));
      if(pages.some(({rig,rows})=>!Array.isArray(rows)||rows.length>8||rows.some(x=>x?.rig!==rig||!['pms','repair'].includes(x.kind)||typeof x.title!=='string'||x.title.length>120||!/^20\d\d-\d\d-\d\d$/.test(x.date))))throw Error();
      const history=pages.flatMap(page=>page.rows).sort((a,b)=>b.date.localeCompare(a.date)).map(x=>({title:x.title,date:x.date,detail:x.rig,kind:x.kind}));
      views.push({key:'maintenance',state:history.length?'ready':'empty',rows:history});
     }catch{views.push({key:'maintenance',state:'unavailable',rows:[]});}
    }
   }
  }
  if(role==='operation-manager'&&actor.identity==='operation-manager'&&slots.length===0)views.push({key:'tasks',state:'not_connected',rows:[]});
  return {version:1,role,views};
 }:undefined;
 const registry=privateRegistry??createRigPostgresAppRegistry({tenant,pool:runtimePool,indexKey,initialEnrollmentOnly:true});
 const staff=createRigAppCodePrivateTransport({service:createRigAppCodeReadService({tenant,manifest:validatedManifest,registry,erpOrigin,readCredential,request,readExact,readWorkspace,now}),authenticateCaller:authenticateStaffTransport});
 return async req=>{
  const u=new URL(req.url);
  if(u.origin!==staffOrigin||!/^\/v1\/(?:slots(?:\/.*)?|session\/(?:code|logout))$/.test(u.pathname))return report(404,'not_found');
  return staff(req);
 };
}
export function createPrivateRigOwnerEnrollment({tenant,manifest,profiles,classifications,enrollmentPool,indexKey,approvedOwner,authenticateOwner}={}){
 if(!approvedIdentity(approvedOwner)||typeof authenticateOwner!=='function'||typeof enrollmentPool?.query!=='function'||!Buffer.isBuffer(indexKey)||indexKey.length!==32)throw new Error('Private owner enrollment is not configured.');
 const validatedManifest=structuredClone(manifest);
 const policy=checkRigEnrollmentManifest({manifest:validatedManifest,profiles,classifications});
 const members=createRigMemberViewResolver({tenant,...validatedManifest,requireExactItems:true});
 const key=Buffer.from(indexKey);
 const enroll=createEnrollmentStore({tenant,pool:enrollmentPool});
 let inFlight=false;
 const receiveOwnerEnrollment=async req=>{
  const u=new URL(req.url);
  if(u.origin!==ownerOrigin||u.pathname!=='/v1/initial-enrollment'||u.search||req.method!=='POST')return report(404,'not_found');
  try{
   const a=await authenticateOwner(req);
   if(a?.verified!==true||a.principal!==approvedOwner||a.tenant!==tenant)return report(401,'not_authorized');
   const data=await smallBody(req);
   if(!data||Object.getPrototypeOf(data)!==Object.prototype||Object.keys(data).length!==2||!Object.hasOwn(data,'identity')||!Object.hasOwn(data,'code')||!approvedIdentity(data.identity)||!codeOK(data.code)||!policy.canEnroll(data.identity)||!members.isApprovedMember({tenant,identity:data.identity}))return report(400,'enrollment_not_ready');
   if(inFlight)return report(429,'try_later');
   inFlight=true;
   try{
    const row=await buildRigAppCodeVerifier({tenant,identity:data.identity,code:data.code,indexKey:key});
    data.code=undefined;
    return await enroll({record:row,operator:a.principal})?report(201):report(409,'enrollment_not_applied');
   }finally{inFlight=false;}
  }catch{return report(503,'unavailable');}
 };
 return receiveOwnerEnrollment;
}

// For a dedicated owner-controlled provisioning service only. This is a deployment
// hook, not a public endpoint or a request to the staff receiver. Bindings are from
// that service's private Cloudflare environment and resolved from the approved map.
// Never pass public Worker env, caller-supplied names, or browser-supplied values.
export function createPrivateRigCloudflareEnrollment({tenant,manifest,profiles,classifications,enrollmentPool,indexKey,bindings,adoptVerifier,authenticateProvisioner,approvedOwner}={}){
 if(!approvedIdentity(approvedOwner)||typeof authenticateProvisioner!=='function'||(typeof adoptVerifier!=='function'&&typeof enrollmentPool?.query!=='function')||!Buffer.isBuffer(indexKey)||indexKey.length!==32||!Array.isArray(bindings)||bindings.length<1||bindings.length>99)throw new Error('Private secret enrollment is not configured.');
 const validatedManifest=structuredClone(manifest);
 const policy=checkRigEnrollmentManifest({manifest:validatedManifest,profiles,classifications});
 const members=createRigMemberViewResolver({tenant,...validatedManifest,requireExactItems:true});
 const key=Buffer.from(indexKey), byLabel=new Map(), seen=new Set();
 for(const b of structuredClone(bindings)){
  if(!b||Object.getPrototypeOf(b)!==Object.prototype||Object.keys(b).length!==2||!Object.hasOwn(b,'name')||!Object.hasOwn(b,'identity')||typeof b.name!=='string'||!/^RIG_EMPLOYEE_CODE_[0-9]{3}$/.test(b.name)||byLabel.has(b.name)||seen.has(b.identity)||!policy.canEnroll(b.identity)||!members.isApprovedMember({tenant,identity:b.identity}))throw new Error('Invalid private Cloudflare secret map.');
  seen.add(b.identity);byLabel.set(b.name,b.identity);
 }
 const put=typeof adoptVerifier==='function'?null:createEnrollmentStore({tenant,pool:enrollmentPool});
 let running=false;
 return async ({context,secretBindings}={})=>{
  const skipped=Object.freeze({applied:0,unchanged:0,missing:0,conflict:0});
  try{
   const actor=await authenticateProvisioner(context);
   if(actor?.verified!==true||actor.tenant!==tenant||actor.principal!==approvedOwner||actor.purpose!=='rig-initial-enrollment')return {status:'not_authorized',...skipped};
   if(!secretBindings||typeof secretBindings!=='object')return {status:'unavailable',...skipped};
   if(running)return {status:'try_later',...skipped};
   running=true;
   let applied=0,unchanged=0,missing=0,conflict=0;
   try{
    for(const [name,identity] of byLabel){
     if(!Object.hasOwn(secretBindings,name)){missing++;continue;}
     const input=secretBindings[name];
     const code=typeof input==='string'?input:typeof input?.get==='function'?await input.get():null;
     if(!codeOK(code)){conflict++;continue;}
     const record=await buildRigAppCodeVerifier({tenant,identity,code,indexKey:key});
     if(typeof adoptVerifier==='function'){
      const outcome=await adoptVerifier({tenant,record,operator:actor.principal});
      if(outcome==='applied')applied++;else if(outcome==='unchanged')unchanged++;else conflict++;
      continue;
     }
     if(await put({record,operator:actor.principal})){applied++;continue;}
     // Reapplying the exact same still-active binding is idempotent. A new value
     // for an existing row is never treated as installed or as a silent rotation.
     const existing=await enrollmentPool.query(`SELECT identity FROM rig_access.member_codes WHERE tenant=$1 AND identity=$2 AND active=true AND code_index=$3`,[tenant,identity,record.codeIndex]);
     if(existing.rowCount===1)unchanged++;else conflict++;
    }
    return {status:conflict?'conflict':missing?'incomplete':'ready',applied,unchanged,missing,conflict};
   }finally{running=false;}
  }catch{return {status:'unavailable',...skipped};}
 };
}

// Strict role mode: caller cannot substitute a role label for another binding.
export function createPrivateRigCloudflareRoleEnrollment(options={}){
 const bindings=roleSecretBindings(options);
 return createPrivateRigCloudflareEnrollment({...options,bindings});
}
