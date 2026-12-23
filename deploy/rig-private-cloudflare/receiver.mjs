import {WorkerEntrypoint} from 'cloudflare:workers';
import {registryFromRigAuthBinding} from './auth-sqlite.mjs';
import {createPrivateRigStaffReceiver} from '../../rig-private-employee-candidate.mjs';
import {initial002Registry} from './issued-002-first-use.mjs';
import {initial001Workspace} from './issued-001-first-use.mjs';
import {initialIssuedRoleWorkspaces} from './issued-role-first-use.mjs';
import {privateRoleConfig,unavailable,notFound} from './service-config.mjs';
// This Worker must be route-less, with workers.dev and previews disabled.
// Only an explicit binding to this named entrypoint may call it. Its default
// HTTP handler never reaches session, record, or registry code.
export class RigPrivateStaffReceiver extends WorkerEntrypoint {
 async fetch(req){
  try{
   const cfg=await privateRoleConfig(this.env);
   // The single existing native connection stays inside the approved connector.
   // Broker must independently authorize exact tenant, document and read-only projection.
   const connector=this.env.RIG_NATIVE_EXACT_CONNECTOR;
   if(typeof connector?.readExact!=='function')return unavailable();
   const registry=registryFromRigAuthBinding({tenant:cfg.tenant,stub:this.env.RIG_EMPLOYEE_RUNTIME,indexKey:cfg.indexKey});
   const existingRegistry=initial002Registry({cfg,registry,env:this.env});
   const workspace=initial001Workspace({cfg,registry:existingRegistry,env:this.env});
   const issued=initialIssuedRoleWorkspaces({cfg:workspace.cfg,registry:workspace.registry,env:this.env});
   const raw=this.env.RIG_ARCHIVE_PILOT_SLOTS;
   const archiveSlots=typeof raw==='string'&&/^(?:[1-9]|1[0-2])(?:,(?:[1-9]|1[0-2])){0,2}$/.test(raw)?raw.split(',').map(Number):[];
   const readArchive=archiveSlots.length&&typeof connector.readArchive==='function'?q=>connector.readArchive(q):undefined;
   const readWorkspaceData=this.env.RIG_NATIVE_WORKSPACES_ENABLE==='1'&&typeof connector.readWorkspace==='function'?q=>connector.readWorkspace(q):undefined;
   const receive=createPrivateRigStaffReceiver({...workspace.cfg,privateRegistry:issued.registry,loginOnlyRoles:issued.loginOnlyRoles,roleWorkspaces:true,archiveSlots,readArchive,readWorkspaceData,readExact:q=>connector.readExact(q),
    authenticateStaffTransport:r=>r===req?{allowed:true,source:'rig-worker-binding'}:null});
   return receive(req);
  }catch{return unavailable();}
 }
}
export default {fetch:notFound};
