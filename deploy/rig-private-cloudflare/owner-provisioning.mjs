import {WorkerEntrypoint} from 'cloudflare:workers';
import {rigRoleSecretNames} from '../../rig-role-envelopes.mjs';
import {createPrivateRigCloudflareRoleEnrollment} from '../../rig-private-employee-candidate.mjs';
import {privateRoleConfig,notFound} from './service-config.mjs';
// Separate private Worker. No user-controlled identity on the call. A
// privately bound approved control-plane service attests actual owner identity.
// No shared credentials or receiver/service routes to this Worker.
export class RigPrivateOwnerProvisioning extends WorkerEntrypoint {
 async apply(changeRef){
  try{
   if(typeof changeRef!=='string'||!/^[A-Za-z0-9_-]{24,160}$/.test(changeRef))return {status:'not_authorized'};
   const app=this.env, owner=app.RIG_PINNED_OWNER, control=app.RIG_OWNER_CONTROL_PLANE;
   if(typeof owner!=='string'||typeof control?.verifyRigOwnerDeployment!=='function')return {status:'unavailable'};
   const actor=await control.verifyRigOwnerDeployment(changeRef);
   if(actor?.verified!==true||actor?.principal!==owner||actor?.purpose!=='rig-initial-enrollment')return {status:'not_authorized'};
   const cfg=await privateRoleConfig(app);
   if(actor.tenant!==cfg.tenant)return {status:'not_authorized'};
   if(typeof app.RIG_EMPLOYEE_ENROLLMENT?.adopt!=='function')return {status:'unavailable'};
   const adopt=createPrivateRigCloudflareRoleEnrollment({...cfg,approvedOwner:owner,authenticateProvisioner:()=>actor,
    adoptVerifier:row=>app.RIG_EMPLOYEE_ENROLLMENT.adopt(row)});
   return adopt({secretBindings:app});
  }catch{return {status:'unavailable'};}
 }
 async disable(changeRef,role){
  try{
   if(typeof changeRef!=='string'||!/^[A-Za-z0-9_-]{24,160}$/.test(changeRef)||typeof role!=='string'||!Object.hasOwn(rigRoleSecretNames,role))return {status:'not_authorized'};
   const app=this.env,owner=app.RIG_PINNED_OWNER,control=app.RIG_OWNER_CONTROL_PLANE;
   if(typeof owner!=='string'||typeof control?.verifyRigOwnerDeployment!=='function'||typeof app.RIG_EMPLOYEE_ENROLLMENT?.disable!=='function')return {status:'unavailable'};
   const actor=await control.verifyRigOwnerDeployment(changeRef);
   if(actor?.verified!==true||actor.principal!==owner||actor.purpose!=='rig-disable-enrollment'||actor.role!==role)return {status:'not_authorized'};
   const cfg=await privateRoleConfig(app);
   if(actor.tenant!==cfg.tenant)return {status:'not_authorized'};
   return {status:await app.RIG_EMPLOYEE_ENROLLMENT.disable({tenant:cfg.tenant,identity:role,operator:owner})?'disabled':'not_applied'};
  }catch{return {status:'unavailable'};}
 }

}
export default {fetch:notFound};
