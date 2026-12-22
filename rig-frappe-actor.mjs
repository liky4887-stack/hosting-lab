// Unmounted: resolve an opaque app session through a tenant-controlled session broker,
// then confirm the associated individual's identity with the already-authorized Frappe site.
// Never falls back to the dashboard session, a shared admin/key, or data from request headers.
import {scopedPanelSpecs} from './scoped-rig-panels.mjs';
const sessionPattern=/^[A-Za-z0-9_-]{32,512}$/;
const bearerPattern=/^[A-Za-z0-9._~+/-]{8,2048}={0,2}$/;
const tenantId=/^[a-z][a-z0-9-]{1,39}$/;
const nativeName=s=>typeof s==='string'&&s.length>0&&s.length<=140&&s===s.trim()&&!/[\u0000-\u001f\u007f]/.test(s);
export async function smallFrappeJson(response,limit=16384){
 if(!response.body||Number(response.headers.get('Content-Length'))>limit)throw new Error('Invalid response body');
 const reader=response.body.getReader();const bytes=new Uint8Array(limit);let length=0;
 try {
  for(;;){const {done,value}=await reader.read();if(done)break;if(length+value.length>bytes.length){await reader.cancel();throw new Error('Invalid response body');}bytes.set(value,length);length+=value.length;}
 }finally{reader.releaseLock();}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));
}

export function projectExactRigFrappeDocument(scope,row,doctype,name){
 if(!row||row.doctype!==doctype||row.name!==name)return null;
 const scalar=v=>(typeof v==='string'||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)))&&String(v).length<=1500;
 const project=entry=>Object.fromEntries(scope.fields.filter(k=>entry&&Object.hasOwn(entry,k)&&scalar(entry[k])).map(k=>[k,entry[k]]));
 return {...(scope.child?{[scope.child]:Array.isArray(row[scope.child])?row[scope.child].slice(0,6).map(project):[]}:project(row)),
  doctype,name,...(scope.relation==='rig'&&nativeName(row.rig)?{rig:row.rig}:{})};
}

export function createFrappePanelAccess({tenant,origin,readSession,readApprovedPoints,request=fetch,now=Date.now}={}){
 const site=new URL(origin);
 if(!tenantId.test(tenant??'')||site.protocol!=='https:'||site.username||site.password||site.port||site.pathname!=='/'||site.search||site.hash||
  typeof readSession!=='function'||typeof readApprovedPoints!=='function'||typeof request!=='function'||typeof now!=='function')throw new Error('Individual ERP actor resolution is not configured.');
 const endpoint=new URL('/api/method/frappe.auth.get_logged_user',site);
 const claims=new WeakMap();
 const valid=session=>session&&session.tenant===tenant&&session.erpOrigin===site.origin&&nativeName(session.erpUser)&&
   !/^(guest|administrator)$/i.test(session.erpUser)&&Number.isSafeInteger(session.expiresAt)&&session.expiresAt>now()&&
   typeof session.individualAccessToken==='string'&&bearerPattern.test(session.individualAccessToken);
 const nativeGet=async (url,session,limit)=>{
  const response=await request(url,{method:'GET',headers:{Accept:'application/json',Authorization:`Bearer ${session.individualAccessToken}`},redirect:'error',signal:AbortSignal.timeout(4500)});
  if(!response.ok||response.redirected||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type')??''))return null;
  return smallFrappeJson(response,limit);
 };
 const verifyActor=async opaqueSession=>{
  if(typeof opaqueSession!=='string'||!sessionPattern.test(opaqueSession))return null;
  try {
   const session=await readSession({tenant,opaqueSession});
   if(!valid(session))return null;
   const profile=await nativeGet(endpoint,session,16384);
   if(profile?.message!==session.erpUser||session.expiresAt<=now())return null;
   const permissions=await readApprovedPoints({tenant,identity:session.erpUser});
   if(!Array.isArray(permissions)||permissions.length>21||new Set(permissions).size!==permissions.length||
      !permissions.every(p=>typeof p==='string'&&Object.hasOwn(scopedPanelSpecs,p)))return null;
   const actor=Object.freeze({tenant,identity:session.erpUser,points:Object.freeze([...permissions])});
   claims.set(actor,opaqueSession);
   return actor;
  }catch{return null;}
 };
 const readExactAsActor=async ({actor,tenant:chosen,point,doctype,name}={})=>{
  const scope=Object.hasOwn(scopedPanelSpecs,point??'')?scopedPanelSpecs[point]:null;
  if(chosen!==tenant||!scope||scope.doctype!==doctype||!nativeName(name)||name==='.'||name==='..'||/[\\/%]/.test(name)||
    !claims.has(actor)||!actor.points.includes(point))return null;
  try {
   const session=await readSession({tenant,opaqueSession:claims.get(actor)});
   if(!valid(session)||session.erpUser!==actor.identity)return null;
   const url=new URL(`/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`,site);
   const row=(await nativeGet(url,session,262144))?.data;
   if(!row||row.doctype!==doctype||row.name!==name||session.expiresAt<=now())return null;
   return projectExactRigFrappeDocument(scope,row,doctype,name);
  }catch{return null;}
 };
 return Object.freeze({verifyActor,readExactAsActor});
}

export const createFrappeActorResolver=options=>createFrappePanelAccess(options).verifyActor;
