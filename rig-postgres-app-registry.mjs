// Private, tenant-owned PostgreSQL adapter. No live connection strings, process
// environment fallbacks, migrations-on-startup or browser-selected namespace.
import {createHmac} from 'node:crypto';
const shape=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
function requiredTenancy(tenant,requested){if(requested!==tenant)throw new Error('Wrong tenant.');}
export function createRigPostgresAppRegistry({tenant,pool,indexKey,initialEnrollmentOnly=false}={}){
 if(typeof tenant!=='string'||!/^[a-z][a-z0-9-]{1,39}$/.test(tenant)||typeof pool?.query!=='function'||!Buffer.isBuffer(indexKey)||indexKey.length!==32)throw new Error('Private app registry not configured.');
 const key=Buffer.from(indexKey);
 const eligible=(role,value)=>typeof value==='string'&&value.length>0&&value.length<=(role==='source'?160:140);
 const attempt=async ({tenant:bound,role,value})=>{
  requiredTenancy(tenant,bound);if(!eligible(role,value))return false;
  const digest=createHmac('sha256',key).update(JSON.stringify(['rig-login-budget',tenant,role,value])).digest('hex');
  const limit=role==='source'?8:4;
  const result=await pool.query(`WITH ts AS (SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms)
   INSERT INTO rig_access.attempt_budget (tenant,role,budget_key,until_ms,attempts)
   SELECT $1,$2,$3,now_ms+60000,1 FROM ts
   ON CONFLICT (tenant,role,budget_key) DO UPDATE SET
      until_ms=CASE WHEN rig_access.attempt_budget.until_ms<=(SELECT now_ms FROM ts) THEN EXCLUDED.until_ms ELSE rig_access.attempt_budget.until_ms END,
      attempts=CASE WHEN rig_access.attempt_budget.until_ms<=(SELECT now_ms FROM ts) THEN 1 ELSE rig_access.attempt_budget.attempts+1 END
   WHERE rig_access.attempt_budget.until_ms<=(SELECT now_ms FROM ts) OR rig_access.attempt_budget.attempts<$4
   RETURNING attempts`,[tenant,role,digest,limit]);
  return result.rowCount===1;
 };
 return Object.freeze({
  indexKey:Buffer.from(key),
  takeSourceAttempt:({tenant:bound,trustedSource})=>attempt({tenant:bound,role:'source',value:trustedSource}),
  takeMemberAttempt:({tenant:bound,identity})=>attempt({tenant:bound,role:'member',value:identity}),
  readCodeByIndex:async ({tenant:bound,codeIndex})=>{
   requiredTenancy(tenant,bound);if(!shape(codeIndex))return null;
   const found=await pool.query(`SELECT tenant,identity,scheme,code_index AS "codeIndex",salt,digest,revision,active
    FROM rig_access.member_codes WHERE tenant=$1 AND code_index=$2 AND active=true`,[tenant,codeIndex]);
   return found.rows[0]??null;
  },
  createSession:async ({tenant:bound,identity,sessionKey,revision,expiresAt})=>{
   requiredTenancy(tenant,bound);if(!shape(sessionKey)||!Number.isSafeInteger(expiresAt))return false;
   // The initial-only pilot deliberately gives runtime no member-code write privileges.
   // If revision management is added, keep the existing locking path behind a DB function.
   const memberLock=initialEnrollmentOnly===true?'':' FOR UPDATE';
   const result=await pool.query(`WITH member AS (
      SELECT identity,revision FROM rig_access.member_codes WHERE tenant=$1 AND identity=$2 AND revision=$3 AND active=true${memberLock}
    ), written AS (
      INSERT INTO rig_access.sessions(tenant,identity,revision,session_key,expires_at)
      SELECT $1,identity,revision,$4,$5 FROM member WHERE $5 > floor(extract(epoch FROM clock_timestamp())*1000)::bigint
      RETURNING identity
    ) INSERT INTO rig_access.auth_audit(tenant,identity,event) SELECT $1,identity,'login' FROM written RETURNING event_id`,[tenant,identity,revision,sessionKey,expiresAt]);
   return result.rowCount===1;
  },
  readActiveSession:async ({tenant:bound,sessionKey})=>{
   requiredTenancy(tenant,bound);if(!shape(sessionKey))return null;
   const result=await pool.query(`SELECT s.tenant,s.identity,s.revision,s.session_key AS "sessionKey",s.expires_at AS "expiresAt",m.revision AS "activeRevision"
    FROM rig_access.sessions s JOIN rig_access.member_codes m ON s.tenant=m.tenant AND s.identity=m.identity
    WHERE s.tenant=$1 AND s.session_key=$2 AND m.active=true AND m.revision=s.revision
      AND s.expires_at>floor(extract(epoch FROM clock_timestamp())*1000)::bigint`,[tenant,sessionKey]);
   const r=result.rows[0];return r?{...r,expiresAt:Number(r.expiresAt)}:null;
  },
  revokeSession:async ({tenant:bound,sessionKey})=>{
   requiredTenancy(tenant,bound);if(!shape(sessionKey))return false;
   await pool.query(`WITH ended AS (DELETE FROM rig_access.sessions WHERE tenant=$1 AND session_key=$2 RETURNING identity)
    INSERT INTO rig_access.auth_audit(tenant,identity,event) SELECT $1,identity,'logout' FROM ended`,[tenant,sessionKey]);
   return true;
  },
 });
}
