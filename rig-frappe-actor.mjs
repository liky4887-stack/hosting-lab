// Unmounted: resolve an opaque app session through a tenant-controlled session broker,
// then confirm the associated individual's identity with the already-authorized Frappe site.
// Never falls back to the dashboard session, a shared admin/key, or data from request headers.
import {scopedPanelSpecs} from './scoped-rig-panels.mjs';
const sessionPattern=/^[A-Za-z0-9_-]{32,512}$/;
const bearerPattern=/^[A-Za-z0-9._~+/-]{8,2048}={0,2}$/;
const tenantId=/^[a-z][a-z0-9-]{1,39}$/;
const nativeName=s=>typeof s==='string'&&s.length>0&&s.length<=140&&s===s.trim()&&!/[\u0000-\u001f\u007f]/.test(s);
async function smallJson(response){
 if(!response.body||Number(response.headers.get('Content-Length'))>16384)throw new Error('Invalid response body');
 const reader=response.body.getReader();const bytes=new Uint8Array(16384);let length=0;
 try {
  for(;;){const {done,value}=await reader.read();if(done)break;if(length+value.length>bytes.length){await reader.cancel();throw new Error('Invalid response body');}bytes.set(value,length);length+=value.length;}
 }finally{reader.releaseLock();}
 return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));
}
export function createFrappeActorResolver({tenant,origin,readSession,readApprovedPoints,request=fetch,now=Date.now}={}){
 const site=new URL(origin);
 if(!tenantId.test(tenant??'')||site.protocol!=='https:'||site.username||site.password||site.port||site.pathname!=='/'||site.search||site.hash||
  typeof readSession!=='function'||typeof readApprovedPoints!=='function'||typeof request!=='function'||typeof now!=='function')throw new Error('Individual ERP actor resolution is not configured.');
 const endpoint=new URL('/api/method/frappe.auth.get_logged_user',site);
 return async opaqueSession=>{
  if(typeof opaqueSession!=='string'||!sessionPattern.test(opaqueSession))return null;
  try {
   const session=await readSession({tenant,opaqueSession});
   if(!session||session.tenant!==tenant||session.erpOrigin!==site.origin||!nativeName(session.erpUser)||
      /^(guest|administrator)$/i.test(session.erpUser)||!Number.isSafeInteger(session.expiresAt)||session.expiresAt<=now()||
      typeof session.individualAccessToken!=='string'||!bearerPattern.test(session.individualAccessToken))return null;
   const response=await request(endpoint,{method:'GET',headers:{Accept:'application/json',Authorization:`Bearer ${session.individualAccessToken}`},redirect:'error',signal:AbortSignal.timeout(4500)});
   if(!response.ok||response.redirected||!/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type')??''))return null;
   const profile=await smallJson(response);
   if(profile?.message!==session.erpUser||session.expiresAt<=now())return null;
   const permissions=await readApprovedPoints({tenant,identity:session.erpUser});
   if(!Array.isArray(permissions)||permissions.length>21||new Set(permissions).size!==permissions.length||
      !permissions.every(p=>typeof p==='string'&&Object.hasOwn(scopedPanelSpecs,p)))return null;
   return Object.freeze({tenant,identity:session.erpUser,points:Object.freeze([...permissions])});
  }catch{return null;}
 };
}
