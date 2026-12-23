import {WorkerEntrypoint} from 'cloudflare:workers';
import {registryFromRigAuthBinding} from './auth-sqlite.mjs';
import {createPrivateRigStaffReceiver} from '../../rig-private-employee-candidate.mjs';
import {initial002Registry} from './issued-002-first-use.mjs';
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
   const privateRegistry=initial002Registry({cfg,registry,env:this.env});
   const receive=createPrivateRigStaffReceiver({...cfg,privateRegistry,roleWorkspaces:true,readExact:q=>connector.readExact(q),
    authenticateStaffTransport:r=>r===req?{allowed:true,source:'rig-worker-binding'}:null});
   return receive(req);
  }catch{return unavailable();}
 }
}
export default {fetch:notFound};
