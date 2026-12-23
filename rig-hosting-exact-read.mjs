// Hosting Lab's only Rig broker operation. This deliberately creates no URL
// or transport. Attach only behind an authenticated receiver-specific ingress.
// The supplied ERP-link resolver stays in this process; credentials never cross.
import {createRigFrappeServiceReader} from './rig-frappe-service-read.mjs';

const identityPoint='p01';
const identityType='Rig';
export const validRigIdentityName=value=>typeof value==='string'&&value.length>0&&value.length<=140&&value===value.trim()&&value!=='.'&&value!=='..'&&!/[\\/%\u0000-\u001f\u007f]/.test(value);

export function createHostingRigIdentityBroker({tenant,erpOrigin,exactNames,getErpLink,request,mark=()=>{}}={}){
 if(typeof getErpLink!=='function'||!Array.isArray(exactNames)||exactNames.length<1||exactNames.length>12||!exactNames.every(validRigIdentityName)||new Set(exactNames).size!==exactNames.length)throw new Error('Exact Rig identity broker is not configured.');
 const approved=new Set(exactNames);
 const nativeRead=createRigFrappeServiceReader({tenant,origin:erpOrigin,request,mark,readCredential:async()=>{
  const link=await getErpLink(tenant);
  if(!link){mark('link_unavailable');return null;}
  if(link.site_url?.replace(/\/$/,'')!==new URL(erpOrigin).origin){mark('link_origin_mismatch');return null;}
  return {tenant,erpOrigin:new URL(erpOrigin).origin,apiKey:link.api_key,apiSecret:link.api_secret};
 }});
 const context=Object.freeze({tenant,points:Object.freeze([identityPoint])});
 return Object.freeze({async readExact(q){
  if(!q||Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).length!==4||q.tenant!==tenant||q.point!==identityPoint||q.doctype!==identityType||!approved.has(q.name)){mark('scope_rejected');return null;}
  return nativeRead({tenant,actor:context,point:identityPoint,doctype:identityType,name:q.name});
 }});
}
