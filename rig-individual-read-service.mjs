// Private composition only. Bind it to a server-authenticated service transport;
// do not put this handler on the public dashboard or pass browser-chosen identity.
import {createFrappePanelAccess} from './rig-frappe-actor.mjs';
import {createRigMemberViewResolver} from './rig-member-views.mjs';
import {createScopedRigPanelHandler} from './scoped-rig-panels.mjs';
export function createIndividualRigReadService({tenant,erpOrigin,manifest,readSession,request,now}={}){
 if(!manifest||Object.getPrototypeOf(manifest)!==Object.prototype||Object.keys(manifest).length!==3||
    !['slots','members','artwork'].every(key=>Object.hasOwn(manifest,key))) throw new Error('Private rig read service is not configured.');
 const members=createRigMemberViewResolver({tenant,slots:manifest.slots,members:manifest.members,artwork:manifest.artwork});
 const native=createFrappePanelAccess({tenant,origin:erpOrigin,readSession,readApprovedPoints:members.readApprovedPoints,request,now});
 return createScopedRigPanelHandler({tenant,...members,...native});
}
