import {createHmac} from 'node:crypto';
import {buildRigAppCodeVerifier} from '../../rig-app-code.mjs';
import {issuedLoginRoles} from '../../rig-issued-role-workspaces.mjs';
const codeOK=x=>typeof x==='string'&&/^[A-Za-z0-9]{24}$/.test(x);
const idsOK=/^(?:00[3-9]|01[0-7])(?:,(?:00[3-9]|01[0-7])){0,14}$/;
// Flag IDs and credential values can only come from the existing private runtime.
// The manifest that can grant records remains a separate, independently validated input.
export function initialIssuedRoleWorkspaces({cfg,registry,env}){
 const unchanged={registry,loginOnlyRoles:[]};
 const raw=env.RIG_ISSUED_ROLE_FIRST_USE,service=env.RIG_PRIVATE_ISSUED_ROLE_ENROLLMENT;
 if(typeof raw!=='string'||!idsOK.test(raw)||typeof service?.adoptIssuedRole!=='function')return unchanged;
 const ids=new Set(raw.split(','));if(ids.size!==raw.split(',').length)return unchanged;
 const index=code=>createHmac('sha256',cfg.indexKey).update(JSON.stringify(['rig-personal',cfg.tenant,code])).digest('hex');
 const reserved=new Set([env.RIG_EMPLOYEE_CODE_001,env.RIG_EMPLOYEE_CODE_002].filter(codeOK).map(index));
 const enabled=new Map(),dupes=new Set();
 for(const [role,binding] of Object.entries(issuedLoginRoles)){
  const code=env[binding];if(!ids.has(binding.slice(-3))||!codeOK(code))continue;
  if(cfg.manifest.members.some(m=>m.identity===role)||cfg.profiles.some(p=>p.role===role||p.identity===role))continue;
  const digest=index(code);if(reserved.has(digest)||dupes.has(digest))continue;
  if(enabled.has(digest)){enabled.delete(digest);dupes.add(digest);continue;}
  enabled.set(digest,{role,code});
 }
 if(!enabled.size)return unchanged;
 const lock=new Map();
 const readCodeByIndex=async q=>{
  if(q?.tenant!==cfg.tenant)return null;
  const match=enabled.get(q.codeIndex),known=await registry.readCodeByIndex(q);
  if(!match)return known;
  if(known)return known.identity===match.role?known:null;
  if(!lock.has(match.role))lock.set(match.role,(async()=>{
   const record=await buildRigAppCodeVerifier({tenant:cfg.tenant,identity:match.role,code:match.code,indexKey:cfg.indexKey});
   const status=await service.adoptIssuedRole({tenant:cfg.tenant,record});
   return status==='applied'||status==='unchanged';
  })().finally(()=>lock.delete(match.role)));
  if(!await lock.get(match.role))return null;
  const enrolled=await registry.readCodeByIndex(q);return enrolled?.identity===match.role?enrolled:null;
 };
 return {registry:Object.freeze({...registry,readCodeByIndex}),loginOnlyRoles:[...enabled.values()].map(x=>x.role)};
}
