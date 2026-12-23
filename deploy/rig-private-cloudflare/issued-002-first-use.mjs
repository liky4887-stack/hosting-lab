// Exactly one already-issued bearer code, only in the route-less service.
// Requests can never choose a role, approve a record, change a code or supply a verifier.
import {createHmac, timingSafeEqual} from 'node:crypto';
import {buildRigAppCodeVerifier} from '../../rig-app-code.mjs';
const role='superintendent';
const issuedBinding='RIG_EMPLOYEE_CODE_002';
const validCode=s=>typeof s==='string'&&/^[A-Za-z0-9]{24}$/.test(s);
const validIndex=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
export function initial002Registry({cfg,registry,env}){
 if(env.RIG_ISSUED_002_FIRST_USE!=='1')return registry;
 const identity=cfg.manifest.members.find(m=>m.identity===role);
 const enrollment=env.RIG_PRIVATE_002_ENROLLMENT;
 if(cfg.manifest.members.length!==1||cfg.profiles.length!==1||!identity||identity.viewOnly!==true||!identity.grants.length||identity.grants.some(g=>g.points.length!==1||g.points[0]!=='p01'||g.writePoints.length!==0)||typeof enrollment?.adopt!=='function')throw Error('Issued 002 route not configured.');
 const code=env[issuedBinding];
 if(!validCode(code))throw Error('Issued 002 route not configured.');
 const indexed=createHmac('sha256',cfg.indexKey).update(JSON.stringify(['rig-personal',cfg.tenant,code])).digest();
 let inFlight;
 const readCodeByIndex=async q=>{
  const known=await registry.readCodeByIndex(q);
  if(known||q?.tenant!==cfg.tenant||!validIndex(q.codeIndex)||!timingSafeEqual(indexed,Buffer.from(q.codeIndex,'hex')))return known;
  if(!inFlight)inFlight=(async()=>{
   const record=await buildRigAppCodeVerifier({tenant:cfg.tenant,identity:role,code,indexKey:cfg.indexKey});
   const outcome=await enrollment.adopt({tenant:cfg.tenant,record,operator:'issued-002-first-use'});
   return outcome==='applied'||outcome==='unchanged';
  })().finally(()=>{inFlight=undefined;});
  if(!await inFlight)return null;
  return registry.readCodeByIndex(q);
 };
 return Object.freeze({...registry,readCodeByIndex});
}
