import {WorkerEntrypoint} from 'cloudflare:workers';
import {smallFrappeJson,projectExactRigFrappeDocument} from '../../rig-frappe-actor.mjs';
import {scopedPanelSpecs} from '../../scoped-rig-panels.mjs';
import {notFound} from './service-config.mjs';
import {createRigNativeArchiveRelay} from './archive-connector.mjs';
import {workspaceRole,safeNativeWorkspace} from '../../rig-workspace-projection.mjs';
export function createRigNativeIdentityRelay({origin,key,tenant,request=fetch}={}){
 const fixed=new URL(origin);
 if(fixed.protocol!=='https:'||fixed.username||fixed.password||fixed.pathname!=='/'||fixed.search||fixed.hash||!/^[a-z][a-z0-9-]{1,39}$/.test(tenant??'')||!/^[A-Za-z0-9_-]{43,128}$/.test(key??''))throw Error('Private Rig connector is not configured');
 const endpoint=new URL('/v1/rig-identity',fixed);
 return async q=>{
  if(!q||q.tenant!==tenant||q.point!=='p01'||q.doctype!=='Rig'||typeof q.name!=='string'||q.name.length>140)return null;
  try{
   const r=await request(endpoint,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({tenant,point:'p01',doctype:'Rig',name:q.name}),redirect:'error',signal:AbortSignal.timeout(7000)});
   if(!r.ok||r.redirected||!/^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type')??''))return null;
   return projectExactRigFrappeDocument(scopedPanelSpecs.p01,await smallFrappeJson(r,4096),'Rig',q.name);
  }catch{return null;}
 };
}
export function createRigNativeWorkspaceRelay({origin,key,tenant,request=fetch}={}){
 const fixed=new URL(origin);
 if(fixed.protocol!=='https:'||fixed.href!==fixed.origin+'/'||fixed.port||!/^[a-z][a-z0-9-]{1,39}$/.test(tenant??'')||!/^[A-Za-z0-9_-]{43,128}$/.test(key??''))throw Error('Private workspace connector is not configured');
 const url=new URL('/v1/rig-identity',fixed);
 return async q=>{
  if(!q||Object.getPrototypeOf(q)!==Object.prototype||Object.keys(q).length!==2||q.tenant!==tenant||!workspaceRole(q.role))return null;
  try{
   const r=await request(url,{method:'POST',headers:{Authorization:`Bearer ${key}`,'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({tenant,point:'workspace-v1',doctype:'Rig Workspace',name:q.role}),redirect:'error',signal:AbortSignal.timeout(7500)});
   if(!r.ok||r.redirected||!/^application\/json(?:\s*;|$)/i.test(r.headers.get('Content-Type')??''))return null;
   return safeNativeWorkspace(await smallFrappeJson(r,32768),q.role);
  }catch{return null;}
 };
}
export class RigNativeIdentityConnector extends WorkerEntrypoint {
 async readWorkspace(q){
  if(this.env.RIG_NATIVE_WORKSPACES_ENABLE!=='1')return null;
  try{return await createRigNativeWorkspaceRelay({origin:this.env.RIG_PRIVATE_BACKEND_ORIGIN,key:this.env.RIG_PRIVATE_ORIGIN_KEY,tenant:this.env.RIG_REGISTRY_TENANT,request:typeof this.env.RIG_ORIGIN_TRANSPORT?.fetch==='function'?this.env.RIG_ORIGIN_TRANSPORT.fetch.bind(this.env.RIG_ORIGIN_TRANSPORT):fetch})(q);}catch{return null;}
 }

 async readArchive(q){
  if(this.env.RIG_NATIVE_ARCHIVE_ENABLE!=='1')return null;
  try{return await createRigNativeArchiveRelay({origin:this.env.RIG_PRIVATE_BACKEND_ORIGIN,key:this.env.RIG_PRIVATE_ORIGIN_KEY,tenant:this.env.RIG_REGISTRY_TENANT,request:typeof this.env.RIG_ORIGIN_TRANSPORT?.fetch==='function'?this.env.RIG_ORIGIN_TRANSPORT.fetch.bind(this.env.RIG_ORIGIN_TRANSPORT):fetch})(q);}catch{return null;}
 }
 async readExact(q){
  try{return await createRigNativeIdentityRelay({origin:this.env.RIG_PRIVATE_BACKEND_ORIGIN,key:this.env.RIG_PRIVATE_ORIGIN_KEY,tenant:this.env.RIG_REGISTRY_TENANT,request:typeof this.env.RIG_ORIGIN_TRANSPORT?.fetch==='function'?this.env.RIG_ORIGIN_TRANSPORT.fetch.bind(this.env.RIG_ORIGIN_TRANSPORT):fetch})(q);}catch{return null;}
 }
}
export default {fetch:notFound};
