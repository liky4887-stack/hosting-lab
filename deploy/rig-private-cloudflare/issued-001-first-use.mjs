import {createHmac,timingSafeEqual} from 'node:crypto';
import {buildRigAppCodeVerifier} from '../../rig-app-code.mjs';
const role='operation-manager';
const codeOK=value=>typeof value==='string'&&/^[A-Za-z0-9]{24}$/.test(value);
const indexOK=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
// This named private binding can activate the issued 001 code only; until an
// exact task source is wired, this principal has zero exact records or slots.
// Missing 001 wiring must not affect the existing 002 receiver.
export function initial001Workspace({cfg,registry,env}){
 const original={cfg,registry};
 if(env.RIG_ISSUED_001_FIRST_USE!=='1')return original;
 const code=env.RIG_EMPLOYEE_CODE_001, enroll=env.RIG_PRIVATE_001_ENROLLMENT;
 if(!codeOK(code)||!codeOK(env.RIG_EMPLOYEE_CODE_002)||timingSafeEqual(Buffer.from(code),Buffer.from(env.RIG_EMPLOYEE_CODE_002))||typeof enroll?.adoptIssued001!=='function')return original;
 if(cfg.manifest.members.some(m=>m.identity===role)||cfg.profiles.some(p=>p.identity===role||p.role===role))return original;
 const index=createHmac('sha256',cfg.indexKey).update(JSON.stringify(['rig-personal',cfg.tenant,code])).digest();
 let adoption;
 const readCodeByIndex=async q=>{
  const existing=await registry.readCodeByIndex(q);
  if(existing||q?.tenant!==cfg.tenant||!indexOK(q.codeIndex)||!timingSafeEqual(index,Buffer.from(q.codeIndex,'hex')))return existing;
  if(!adoption)adoption=(async()=>{
   const record=await buildRigAppCodeVerifier({tenant:cfg.tenant,identity:role,code,indexKey:cfg.indexKey});
   const state=await enroll.adoptIssued001({tenant:cfg.tenant,record});
   return state==='applied'||state==='unchanged';
  })().finally(()=>{adoption=undefined;});
  return await adoption?registry.readCodeByIndex(q):null;
 };
 return {cfg:{...cfg,manifest:{...cfg.manifest,members:[...cfg.manifest.members,{identity:role,viewOnly:true,grants:[]}]},profiles:[...cfg.profiles,{identity:role,role,assignedSlots:[]}]},registry:Object.freeze({...registry,readCodeByIndex})};
}
