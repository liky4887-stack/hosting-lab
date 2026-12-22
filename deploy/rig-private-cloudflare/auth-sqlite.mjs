// Cloudflare-native authentication state only. No private role manifest, ERP row,
// connector secret, plaintext role credential, or raw browser session is stored.
import {createHmac} from 'node:crypto';
const hex=(x,n=64)=>typeof x==='string'&&x.length===n&&/^[0-9a-f]+$/.test(x);
const member=x=>typeof x==='string'&&/^[a-z][a-z0-9-]{1,139}$/.test(x);
const scheme='rig-app-code-v1';
const authCodes='rig_codes', authSessions='rig_sessions', authAudit='rig_audit';
export function createIsolatedRigAuthState({sql,transaction,tenant,now=Date.now}={}){
 if(!sql?.exec||typeof transaction!=='function'||!member(tenant))throw Error('Rig auth storage unavailable');
 const all=(q,...bind)=>[...sql.exec(q,...bind)];
 const one=(q,...bind)=>all(q,...bind)[0];
 sql.exec(`CREATE TABLE IF NOT EXISTS ${authCodes}(identity TEXT PRIMARY KEY,code_index TEXT NOT NULL UNIQUE,salt TEXT NOT NULL,digest TEXT NOT NULL,revision TEXT NOT NULL,active INTEGER NOT NULL CHECK(active IN(0,1)))`);
 sql.exec(`CREATE TABLE IF NOT EXISTS ${authSessions}(sid TEXT PRIMARY KEY,identity TEXT NOT NULL,revision TEXT NOT NULL,expires INTEGER NOT NULL)`);
 sql.exec(`CREATE TABLE IF NOT EXISTS ${authAudit}(id INTEGER PRIMARY KEY,identity TEXT NOT NULL,event TEXT NOT NULL,operator TEXT,ts INTEGER NOT NULL)`);
 sql.exec('CREATE TABLE IF NOT EXISTS rig_budget(kind TEXT NOT NULL,token TEXT NOT NULL,until_ms INTEGER NOT NULL,count INTEGER NOT NULL,PRIMARY KEY(kind,token))');
 const bound=q=>q?.tenant===tenant;
 const event=(identity,what,operator=null)=>sql.exec(`INSERT INTO ${authAudit}(identity,event,operator,ts) VALUES(?,?,?,?)`,identity,what,operator,now());
 // Bounded cleanup runs only inside genuine state transitions. Durable Object
 // platform retention and audit export need a separate deployment policy.
 const prune=()=>{sql.exec(`DELETE FROM ${authSessions} WHERE sid IN (SELECT sid FROM ${authSessions} WHERE expires<=? LIMIT 32)`,now());sql.exec('DELETE FROM rig_budget WHERE rowid IN (SELECT rowid FROM rig_budget WHERE until_ms<=? LIMIT 32)',now());};
 return Object.freeze({
  takeDigest(q){
   if(!bound(q)||!['source','member'].includes(q.kind)||!hex(q.token))return false;
   return transaction(()=>{prune();const at=now(),limit=q.kind==='source'?8:4;
    const row=one('SELECT until_ms,count FROM rig_budget WHERE kind=? AND token=?',q.kind,q.token);
    if(row&&row.until_ms>at&&row.count>=limit)return false;
    sql.exec('INSERT INTO rig_budget(kind,token,until_ms,count) VALUES(?,?,?,?) ON CONFLICT(kind,token) DO UPDATE SET until_ms=excluded.until_ms,count=excluded.count',q.kind,q.token,row&&row.until_ms>at?row.until_ms:at+60000,row&&row.until_ms>at?row.count+1:1);return true;
   });
  },
  lookup(q){
   if(!bound(q)||!hex(q.codeIndex))return null;
   const r=one(`SELECT identity,code_index AS codeIndex,salt,digest,revision FROM ${authCodes} WHERE code_index=? AND active=1`,q.codeIndex);
   return r?{...r,tenant,scheme,active:true}:null;
  },
  create(q){
   if(!bound(q)||!member(q.identity)||!hex(q.sessionKey)||!hex(q.revision,32)||!Number.isSafeInteger(q.expiresAt)||q.expiresAt<=now()||q.expiresAt>now()+900000)return false;
   return transaction(()=>{
    if(!one(`SELECT identity FROM ${authCodes} WHERE identity=? AND revision=? AND active=1`,q.identity,q.revision))return false;
    sql.exec(`INSERT INTO ${authSessions}(sid,identity,revision,expires) VALUES(?,?,?,?)`,q.sessionKey,q.identity,q.revision,q.expiresAt);event(q.identity,'login');return true;
   });
  },
  read(q){
   if(!bound(q)||!hex(q.sessionKey))return null;
   const r=one(`SELECT s.identity,s.sid AS sessionKey,s.revision,s.expires AS expiresAt,c.revision AS activeRevision FROM ${authSessions} s JOIN ${authCodes} c ON s.identity=c.identity WHERE s.sid=? AND s.expires>? AND c.active=1 AND c.revision=s.revision`,q.sessionKey,now());
   return r?{tenant,...r}:null;
  },
  revoke(q){
   if(!bound(q)||!hex(q.sessionKey))return false;
   return transaction(()=>{const r=one(`SELECT identity FROM ${authSessions} WHERE sid=?`,q.sessionKey);if(r){sql.exec(`DELETE FROM ${authSessions} WHERE sid=?`,q.sessionKey);event(r.identity,'logout');}return true;});
  },
  adopt(q){
   const v=q?.record;
   if(!bound(q)||!bound(v)||!member(v.identity)||v.scheme!==scheme||v.active!==true||!hex(v.codeIndex)||!hex(v.salt,32)||!hex(v.digest)||!hex(v.revision,32)||typeof q.operator!=='string'||q.operator.length>140||!q.operator.length)return 'conflict';
   return transaction(()=>{const prior=one(`SELECT identity,code_index,active FROM ${authCodes} WHERE identity=? OR code_index=?`,v.identity,v.codeIndex);
    if(prior)return prior.identity===v.identity&&prior.code_index===v.codeIndex&&prior.active===1?'unchanged':'conflict';
    sql.exec(`INSERT INTO ${authCodes}(identity,code_index,salt,digest,revision,active) VALUES(?,?,?,?,?,1)`,v.identity,v.codeIndex,v.salt,v.digest,v.revision);event(v.identity,'enroll',q.operator);return 'applied';
   });
  },
  disable(q){
   if(!bound(q)||!member(q.identity)||typeof q.operator!=='string'||q.operator.length>140||!q.operator.length)return false;
   return transaction(()=>{const p=one(`SELECT identity FROM ${authCodes} WHERE identity=? AND active=1`,q.identity);if(!p)return false;sql.exec(`UPDATE ${authCodes} SET active=0 WHERE identity=?`,q.identity);sql.exec(`DELETE FROM ${authSessions} WHERE identity=?`,q.identity);event(q.identity,'disable',q.operator);return true;});
  },
 });
}
export function registryFromRigAuthBinding({tenant,stub,indexKey}={}){
 if(!member(tenant)||!Buffer.isBuffer(indexKey)||indexKey.length!==32||typeof stub?.lookup!=='function')throw Error('Rig auth service not configured');
 const key=Buffer.from(indexKey);
 const budget=(kind,value)=>{
  if(typeof value!=='string'||value.length<1||value.length>160)return false;
  const token=createHmac('sha256',key).update(JSON.stringify(['rig-login-budget',tenant,kind,value])).digest('hex');return stub.takeDigest({tenant,kind,token});
 };
 return Object.freeze({indexKey:Buffer.from(key),takeSourceAttempt:q=>q.tenant===tenant&&budget('source',q.trustedSource),takeMemberAttempt:q=>q.tenant===tenant&&budget('member',q.identity),readCodeByIndex:q=>stub.lookup(q),createSession:q=>stub.create(q),readActiveSession:q=>stub.read(q),revokeSession:q=>stub.revoke(q)});
}
