// Private composition. The connector's credential stays server-side, and its native
// Frappe permissions do not decide which people may see which app records.
import {createRigAppCodeAuth} from './rig-app-code.mjs';
import {createRigMemberViewResolver} from './rig-member-views.mjs';
import {createScopedRigPanelHandler} from './scoped-rig-panels.mjs';
import {projectExactRigFrappeDocument} from './rig-frappe-actor.mjs';
import {scopedPanelSpecs} from './scoped-rig-panels.mjs';
import {createRigFrappeServiceReader} from './rig-frappe-service-read.mjs';
export function createRigAppCodeReadService({tenant,manifest,registry,erpOrigin,readCredential,request,readExact,readWorkspace,now}={}){
 if(!manifest||Object.getPrototypeOf(manifest)!==Object.prototype||Object.keys(manifest).length!==3||
    !['slots','members','artwork'].every(key=>Object.hasOwn(manifest,key))||!registry)throw new Error('Rig app code service is not configured.');
 const members=createRigMemberViewResolver({tenant,slots:manifest.slots,members:manifest.members,artwork:manifest.artwork,requireExactItems:true});
 const approved=({tenant:t,identity})=>members.isApprovedMember({tenant:t,identity})?members.readApprovedPoints({tenant:t,identity}):null;
 const {indexKey,takeSourceAttempt,takeMemberAttempt,readCodeByIndex,createSession,readActiveSession,revokeSession}=registry;
 const auth=createRigAppCodeAuth({tenant,indexKey,takeSourceAttempt,takeMemberAttempt,readCodeByIndex,readApprovedPoints:approved,createSession,readActiveSession,revokeSession,now});
 const readExactAsActor=typeof readExact==='function'?async q=>{
  const row=await readExact({tenant:q.tenant,point:q.point,doctype:q.doctype,name:q.name});
  return projectExactRigFrappeDocument(scopedPanelSpecs[q.point],row,q.doctype,q.name);
 }:createRigFrappeServiceReader({tenant,origin:erpOrigin,readCredential,request});
 const read=createScopedRigPanelHandler({tenant,...members,verifyActor:auth.verifyActor,readExactAsActor,readWorkspace,appSessionExpiry:true});
 // Keep these server-only. A transport must never return the session in browser JSON;
 // the edge sets an HttpOnly cookie and strips all private metadata.
 return Object.freeze({login:auth.login,logout:auth.logout,read});
}
