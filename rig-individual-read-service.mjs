// Private composition only. Bind it to a server-authenticated service transport;
// do not put this handler on the public dashboard or pass browser-chosen identity.
import {createFrappePanelAccess} from './rig-frappe-actor.mjs';
import {createRigMemberViewResolver} from './rig-member-views.mjs';
import {createScopedRigPanelHandler} from './scoped-rig-panels.mjs';
import {createRigPersonalCodeGate} from './rig-personal-code.mjs';
function buildReadParts({tenant,erpOrigin,manifest,readSession,request,now}={}){
 if(!manifest||Object.getPrototypeOf(manifest)!==Object.prototype||Object.keys(manifest).length!==3||
    !['slots','members','artwork'].every(key=>Object.hasOwn(manifest,key))) throw new Error('Private rig read service is not configured.');
 const members=createRigMemberViewResolver({tenant,slots:manifest.slots,members:manifest.members,artwork:manifest.artwork});
 const native=createFrappePanelAccess({tenant,origin:erpOrigin,readSession,readApprovedPoints:members.readApprovedPoints,request,now});
 return {tenant,members,native};
}

export function createIndividualRigReadService(options){
 const {tenant,members,native}=buildReadParts(options);
 return createScopedRigPanelHandler({tenant,...members,...native});
}

// The code-enabled private service never falls back to the ordinary read handler.
// A separately reviewed transport must limit requests, reject cross-origin submissions,
// pass the opaque session from an HttpOnly cookie and avoid logging submitted bodies.
export function createPersonalCodeRigReadService(options){
 const {tenant,members,native}=buildReadParts(options);
 const {readCodeVerifier,takeAttempt,commitVerification,readVerification}=options.codeRegistry??{};
 const gate=createRigPersonalCodeGate({tenant,verifyActor:native.verifyActor,readCodeVerifier,takeAttempt,commitVerification,readVerification,now:options.now});
 const read=createScopedRigPanelHandler({tenant,...members,...native,verifyActor:gate.requireVerifiedActor});
 return Object.freeze({checkCode:gate.check,read});
}
