// Private branch-only component. The credential is a required second gate for a
// verified individual Frappe identity, not a route for selecting or assuming that identity.
import {randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
const profile=Object.freeze({N:32768,r:8,p:3,maxmem:48*1024*1024});
const codePattern=/^[A-Za-z0-9]{24}$/;
const revPattern=/^[A-Fa-f0-9]{32}$/;
const saltPattern=/^[A-Fa-f0-9]{32}$/;
const digestPattern=/^[A-Fa-f0-9]{64}$/;
const sessionPattern=/^[A-Za-z0-9_-]{32,512}$/;
const tenantPattern=/^[a-z][a-z0-9-]{1,39}$/;
const validIdentity=i=>typeof i==='string'&&i.length>0&&i.length<=140&&i===i.trim()&&!/[\u0000-\u001f\u007f]/.test(i)&&!/^(guest|administrator)$/i.test(i);
const output=(status)=>Object.freeze({status});
const life=15*60_000;
const validRecord=(row,tenant,identity)=>row?.tenant===tenant&&row.identity===identity&&row.scheme==='rig-code-scrypt-v1'&&
 row.active===true&&typeof row.revision==='string'&&revPattern.test(row.revision)&&
 typeof row.salt==='string'&&saltPattern.test(row.salt)&&typeof row.digest==='string'&&digestPattern.test(row.digest);

// Called only from an approved owner-side hosting configuration path. Pass the
// new code in memory, never as an argv value, URL, checked-in file, or audit entry.
// Durable storage receives the returned salted verifier only; it does not receive the code.
export async function buildRigPersonalCodeVerifier({tenant,identity,code}={}){
 if(!tenantPattern.test(tenant??'')||!validIdentity(identity)||typeof code!=='string'||!codePattern.test(code))throw new Error('Invalid personal code enrollment.');
 const salt=randomBytes(16);const digest=await derive(code,salt,32,profile);
 return Object.freeze({scheme:'rig-code-scrypt-v1',tenant,identity,active:true,revision:randomBytes(16).toString('hex'),salt:salt.toString('hex'),digest:digest.toString('hex')});
}

// `takeAttempt` admits through durable tenant/account and trusted source budgets.
// `commitVerification` must atomically compare the current active verifier revision
// before storing the stamp for this exact verified opaque session; no in-memory fallback.
export function createRigPersonalCodeGate({tenant,verifyActor,readCodeVerifier,takeAttempt,commitVerification,readVerification,now=Date.now}={}){
 if(!tenantPattern.test(tenant??'')||![verifyActor,readCodeVerifier,takeAttempt,commitVerification,readVerification,now].every(v=>typeof v==='function'))throw new Error('Personal code gate is not configured.');
 let inFlight=0;
 const denied=output('not_authorized'),retry=output('try_later'),okay=output('verified');
 const verifiedIdentity=async opaqueSession=>{
  if(typeof opaqueSession!=='string'||!sessionPattern.test(opaqueSession))return null;
  const actor=await verifyActor(opaqueSession);
  return actor?.tenant===tenant&&validIdentity(actor.identity)?actor:null;
 };
 const check=async ({opaqueSession,code}={})=>{
  if(typeof code!=='string'||!codePattern.test(code))return denied;
  try{
   const actor=await verifiedIdentity(opaqueSession);if(!actor)return denied;
   const identity=actor.identity;
   if(await takeAttempt({tenant,identity,opaqueSession})!==true)return retry;
   const verifier=await readCodeVerifier({tenant,identity});if(!validRecord(verifier,tenant,identity))return denied;
   if(inFlight>=2)return retry;
   inFlight++;
   let supplied;
   try{supplied=await derive(code,Buffer.from(verifier.salt,'hex'),32,profile);}finally{inFlight--;}
   if(!timingSafeEqual(supplied,Buffer.from(verifier.digest,'hex')))return denied;
   const saved=await commitVerification({tenant,identity,opaqueSession,revision:verifier.revision,expiresAt:now()+life});
   return saved===true?okay:denied;
  }catch{return denied;}
 };
 const requireVerifiedActor=async opaqueSession=>{
  try{
   const actor=await verifiedIdentity(opaqueSession);if(!actor)return null;
   const identity=actor.identity;
   const [verifier,stamp]=await Promise.all([readCodeVerifier({tenant,identity}),readVerification({tenant,identity,opaqueSession})]);
   const at=now();
   if(!validRecord(verifier,tenant,identity)||stamp?.tenant!==tenant||stamp.identity!==identity||stamp.opaqueSession!==opaqueSession||stamp.revision!==verifier.revision||
      !Number.isSafeInteger(stamp.expiresAt)||stamp.expiresAt<=at||stamp.expiresAt>at+life)return null;
   return actor;
  }catch{return null;}
 };
 return Object.freeze({check,requireVerifiedActor});
}
