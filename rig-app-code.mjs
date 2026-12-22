// App-owned personal identity, independent of the tenant's single ERP connector.
import {createHmac,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt), profile=Object.freeze({N:32768,r:8,p:3,maxmem:48*1024*1024});
const codeOK=s=>typeof s==='string'&&/^[A-Za-z0-9]{24}$/.test(s);
const tokenOK=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{43}$/.test(s);
const tenantOK=s=>typeof s==='string'&&/^[a-z][a-z0-9-]{1,39}$/.test(s);
const memberOK=s=>typeof s==='string'&&s.length>0&&s.length<=140&&s===s.trim()&&!/[\u0000-\u001f\u007f]/.test(s);
const hex=(s,length)=>typeof s==='string'&&s.length===length&&/^[a-f0-9]+$/.test(s);
const scopeFields=k=>Object.freeze({status:k});
const denied=scopeFields('not_authorized'),retry=scopeFields('try_later');
const life=15*60_000;
const secretOK=k=>Buffer.isBuffer(k)&&k.length===32;
const index=(key,category,tenant,value)=>createHmac('sha256',key).update(JSON.stringify([category,tenant,value])).digest('hex');
const validRow=(r,tenant)=>r?.tenant===tenant&&memberOK(r.identity)&&r.scheme==='rig-app-code-v1'&&r.active===true&&
 hex(r.revision,32)&&hex(r.codeIndex,64)&&hex(r.salt,32)&&hex(r.digest,64);

// Runs only inside separately authorized enrollment. Never log, echo, or store the raw code.
export async function buildRigAppCodeVerifier({tenant,identity,code,indexKey}={}){
 if(!tenantOK(tenant)||!memberOK(identity)||!codeOK(code)||!secretOK(indexKey))throw new Error('Invalid app code enrollment.');
 const salt=randomBytes(16);
 return Object.freeze({tenant,identity,scheme:'rig-app-code-v1',active:true,revision:randomBytes(16).toString('hex'),
  codeIndex:index(indexKey,'rig-personal',tenant,code),salt:salt.toString('hex'),digest:(await derive(code,salt,32,profile)).toString('hex')});
}

// `trustedSource` is an opaque limiter key from the approved edge, never a browser header.
// `createSession` compares the active code revision and commits session+audit atomically.
// `readActiveSession` must read session and current member code revision consistently.
// Session state and active member revisions belong in the tenant's private durable store.
export function createRigAppCodeAuth({tenant,indexKey,takeSourceAttempt,takeMemberAttempt,readCodeByIndex,readApprovedPoints,createSession,readActiveSession,revokeSession,now=Date.now}={}){
 if(!tenantOK(tenant)||!secretOK(indexKey)||![takeSourceAttempt,takeMemberAttempt,readCodeByIndex,readApprovedPoints,createSession,readActiveSession,revokeSession,now].every(f=>typeof f==='function'))throw new Error('Private app code authentication is not configured.');
 const key=Buffer.from(indexKey);let inFlight=0;
 const login=async ({code,trustedSource}={})=>{
  if(!codeOK(code)||typeof trustedSource!=='string'||trustedSource.length<1||trustedSource.length>160)return denied;
  try {
   if(await takeSourceAttempt({tenant,trustedSource})!==true)return retry;
   const codeIndex=index(key,'rig-personal',tenant,code), row=await readCodeByIndex({tenant,codeIndex});
   if(!validRow(row,tenant)||row.codeIndex!==codeIndex)return denied;
   const {identity,revision}=row;
   if(!Array.isArray(await readApprovedPoints({tenant,identity})))return denied;
   if(await takeMemberAttempt({tenant,identity})!==true||inFlight>=2)return retry;
   inFlight++;let match=false;
   try {match=timingSafeEqual(await derive(code,Buffer.from(row.salt,'hex'),32,profile),Buffer.from(row.digest,'hex'));}
   finally{inFlight--;}
   if(!match)return denied;
   const opaqueSession=randomBytes(32).toString('base64url'),sessionKey=index(key,'rig-session',tenant,opaqueSession),expiresAt=now()+life;
   if(await createSession({tenant,identity,sessionKey,revision,expiresAt})!==true)return denied;
   return Object.freeze({status:'verified',opaqueSession,expiresAt});
  }catch{return denied;}
 };
 const verifyActor=async opaqueSession=>{
  if(!tokenOK(opaqueSession))return null;
  try {
   const sessionKey=index(key,'rig-session',tenant,opaqueSession), s=await readActiveSession({tenant,sessionKey});
   const at=now();
   if(s?.tenant!==tenant||s.sessionKey!==sessionKey||!memberOK(s.identity)||!hex(s.revision,32)||s.activeRevision!==s.revision||
      !Number.isSafeInteger(s.expiresAt)||s.expiresAt<=at||s.expiresAt>at+life)return null;
   const points=await readApprovedPoints({tenant,identity:s.identity});
   if(!Array.isArray(points))return null;
   return Object.freeze({tenant,identity:s.identity,points:Object.freeze([...points]),expiresAt:s.expiresAt});
  }catch{return null;}
 };
 const logout=async opaqueSession=>{
  if(!tokenOK(opaqueSession))return false;
  try{return await revokeSession({tenant,sessionKey:index(key,'rig-session',tenant,opaqueSession)})===true;}catch{return false;}
 };
 return Object.freeze({login,verifyActor,logout});
}
