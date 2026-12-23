import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {checkRigEnrollmentManifest,roleSecretBindings,rigRoleSecretNames} from './rig-role-envelopes.mjs';
import {createPrivateRigStaffReceiver,createPrivateRigOwnerEnrollment,createPrivateRigCloudflareEnrollment} from './rig-private-employee-candidate.mjs';
const tenant='fixture-rig-pilot', owner='fixture-company-owner';
const list=Array.from({length:12},(_,i)=>i+1);
const records={p03:'drilling',p07:'mechanical',p08:'electrical',p11:'rig-stores',p16:'hse',p18:'task-analytics'};
const named=(point,n)=>`Fixture ${point} ${n}`;
const profileList=[['manager','operation-manager',[]],['lead','superintendent',[]],['safety-lead','safety-director',[]],['safety-local','safety-officer',[1]],['mw','mechanic',[1]],['ew','electrician',[2]],['ms','mechanical-supervisor',[]],['es','electrical-supervisor',[]],['night','night-pusher',[2]],['tool','tool-pusher',[2]],['drill','driller',[2]],['local-store','rig-storeman',[1]],['base-store','lahib-central-stores',[]],['truck','truck-pusher',[]]];
function fixture(){
 const points=Object.keys(records);
 const slots=list.map(slot=>({slot,status:'linked',rig:`Fixture Rig ${slot}`,points,records:Object.fromEntries(points.map(p=>[p,named(p,slot)]))}));
 const classifications=slots.flatMap(({slot})=>points.map(point=>({slot,point,name:named(point,slot),domain: records[point]})));
 classifications.find(r=>r.slot===2&&r.point==='p03').domain='driller-record';
 classifications.find(r=>r.slot===2&&r.point==='p07').domain='electrical';
 classifications.find(r=>r.slot===2&&r.point==='p08').domain='mechanical';
 const profiles=profileList.map(([identity,role,assignedSlots])=>({identity,role,assignedSlots:[...assignedSlots]}));
 const projections={manager:['p18'],lead:['p16'], 'safety-lead':['p16'],'safety-local':['p16'],mw:['p07'],ew:['p07'],ms:['p07','p08'],es:['p07','p08'],night:[],tool:[],drill:['p03'],'local-store':['p11']};
 const members=profiles.map(({identity,assignedSlots})=>{
  const fields=projections[identity]??[];
  const selected=fields.length?(assignedSlots.length?assignedSlots:list):[];
  return {identity,viewOnly:true,grants:selected.map(slot=>{const p=identity==='ms'?[slot===2?'p08':'p07']:identity==='es'?[slot===2?'p07':'p08']:fields;return {slot,points:p,writePoints:[],artwork:null,items:p.map(point=>({point,name:named(point,slot),view:true,edit:false}))};})};
 });
 return {manifest:{slots,members,artwork:{}},profiles,classifications};
}
function grantAs(f,who,point,slot){const m=f.manifest.members.find(x=>x.identity===who);m.grants=[{slot,points:[point],writePoints:[],artwork:null,items:[{point,name:named(point,slot),view:true,edit:false}]}];}
test('latest matrix validates exact coexistence across all 12 and prohibits role/slot/specialty escalation',()=>{
 const good=checkRigEnrollmentManifest(fixture());
 for(const id of ['manager','lead','safety-lead','safety-local','mw','ew','ms','es','drill','local-store'])assert(good.canEnroll(id),id);
 for(const id of ['base-store','truck','not-named'])assert.equal(good.canEnroll(id),false,id);
 const neg=[['manager','p16',1],['safety-lead','p18',1],['safety-local','p16',2],['ms','p07',2],['ew','p08',2],['mw','p07',3],['local-store','p11',2],['base-store','p11',1],['truck','p11',1],['drill','p03',1],['night','p03',2],['tool','p03',2]];
 for(const [who,point,slot] of neg){const f=fixture();grantAs(f,who,point,slot);assert.throws(()=>checkRigEnrollmentManifest(f),/Invalid private role scope/,who);}
 for(const change of [f=>f.profiles[0].role='all-admin',f=>f.profiles.find(r=>r.identity==='safety-local').assignedSlots.push(2),f=>f.classifications[0].name='unrelated exact ID',f=>f.manifest.members[0].grants[0].items[0].edit=true,f=>f.manifest.members[0].grants[0].writePoints.push('p18'),f=>f.manifest.members[0].grants[0].items=[]]){const f=fixture();change(f);assert.throws(()=>checkRigEnrollmentManifest(f),/Invalid private role scope/);}
});
test('Tool and Night Pusher share only the scoped workflow in their assigned rig',()=>{
 const f=fixture();f.classifications.find(x=>x.slot===2&&x.point==='p03').domain='drilling';
 f.manifest.members.find(x=>x.identity==='drill').grants=[];
 grantAs(f,'tool','p03',2);grantAs(f,'night','p03',2);const result=checkRigEnrollmentManifest(f);
 assert(result.canEnroll('night')&&result.canEnroll('tool')&&!result.canEnroll('drill'));
});
test('fixed role binding labels do not assign slots or activate unbound roles',()=>{
 const f=fixture(), role='safety-officer';
 f.profiles.find(x=>x.identity==='safety-local').identity=role;
 f.manifest.members.find(x=>x.identity==='safety-local').identity=role;
 assert.equal(Object.keys(rigRoleSecretNames).length,17);
 assert.equal(new Set(Object.values(rigRoleSecretNames)).size,17);
 assert.deepEqual(roleSecretBindings(f),[{identity:role,name:'RIG_EMPLOYEE_CODE_004'}]);
 f.manifest.members.find(x=>x.identity===role).grants=[];
 assert.deepEqual(roleSecretBindings(f),[]);
});
const engine=process.env.RIG_LOCAL_PGLITE_ENTRY;
// Optional locally installed embedded PostgreSQL; never connects to a hostname.
test('isolated PostgreSQL validates operator-only enrollment, exact role projections, separation and audit', {skip:!engine,timeout:30000},async()=>{
 if(!engine.startsWith('/tmp/rig-local-pglite/'))throw new Error('Expected isolated local proof engine.');
 const {PGlite}=await import(engine);const db=new PGlite();await db.waitReady;
 try{
  for(const migration of ['rig-app-access-postgres.sql','rig-app-enrollment-audit-postgres.sql'])await db.exec(await readFile(new URL(`./ops/${migration}`,import.meta.url),'utf8'));
  await db.exec(`CREATE ROLE fixture_enrollment; CREATE ROLE fixture_runtime; GRANT USAGE ON SCHEMA rig_access TO fixture_enrollment,fixture_runtime;
    GRANT INSERT,SELECT ON rig_access.member_codes TO fixture_enrollment;
    GRANT INSERT,SELECT ON rig_access.auth_audit TO fixture_enrollment;
    GRANT SELECT ON rig_access.member_codes TO fixture_runtime;
    GRANT SELECT,INSERT,DELETE ON rig_access.sessions TO fixture_runtime;
    GRANT SELECT,INSERT,UPDATE ON rig_access.attempt_budget TO fixture_runtime;
    GRANT INSERT (tenant,identity,event), SELECT (event_id) ON rig_access.auth_audit TO fixture_runtime;
    GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA rig_access TO fixture_enrollment,fixture_runtime;`);
  // Serialize SET ROLE + query to preserve principal separation on the single WASM connection.
  let queue=Promise.resolve();
  const pool=role=>({query(sql,args){const result=queue.then(async()=>{await db.exec(`SET ROLE ${role}`);try{const result=await db.query(sql,args);return {...result,rowCount:result.rows.length||result.affectedRows||0};}finally{await db.exec('RESET ROLE');}});queue=result.catch(()=>{});return result;}});
  const runtimePool=pool('fixture_runtime'),enrollmentPool=pool('fixture_enrollment');
  const f=fixture(), ownerOK=new WeakSet(), staffOK=new WeakSet(), deniedOwners=new WeakSet();
  let connectorReads=[];
  const shared={tenant,...f,indexKey:Buffer.alloc(32,7)};
  const endpoint=createPrivateRigOwnerEnrollment({...shared,enrollmentPool,approvedOwner:owner,authenticateOwner:r=>ownerOK.has(r)?{verified:true,tenant,principal:owner}:deniedOwners.has(r)?{verified:true,tenant:'wrong-tenant',principal:owner}:null});
  const erpOrigin='https://fixture-native.invalid';
  const receiver=createPrivateRigStaffReceiver({...shared,runtimePool,erpOrigin,roleWorkspaces:true,authenticateStaffTransport:r=>staffOK.has(r)?{allowed:true,source:'fixture-verified-edge'}:null,
   readCredential:({tenant:t})=>({tenant:t,erpOrigin,apiKey:'fixture_key_only',apiSecret:'fixture_secret_only'}),
   request:(url,opts)=>{assert.equal(opts.method,'GET');assert.equal(url.origin,erpOrigin);const [, , ,doc,name]=url.pathname.split('/').map(decodeURIComponent);connectorReads.push({doc,name});const slot=Number(name.split(' ').at(-1));return Response.json({data:{doctype:doc,name,rig:`Fixture Rig ${slot}`,incident_kind:'Fixture safety category',headline:'Fixture analytic count',repair_note:'Fixture repair summary',interval_hours:56,secret:'do not serialize'}});}});
  const trustedApply={};
  const bindings=[{name:'RIG_EMPLOYEE_CODE_001',identity:'ew'},{name:'RIG_EMPLOYEE_CODE_002',identity:'ms'}];
  const adopt=createPrivateRigCloudflareEnrollment({...shared,enrollmentPool,approvedOwner:owner,bindings,
   authenticateProvisioner:c=>c===trustedApply?{verified:true,tenant,principal:owner,purpose:'rig-initial-enrollment'}:null});
  assert.throws(()=>createPrivateRigCloudflareEnrollment({...shared,enrollmentPool,approvedOwner:owner,authenticateProvisioner:()=>null,bindings:[...bindings,{name:'RIG_EMPLOYEE_CODE_001',identity:'lead'}]}),/Invalid private Cloudflare secret map/);
  assert.throws(()=>createPrivateRigCloudflareEnrollment({...shared,enrollmentPool,approvedOwner:owner,authenticateProvisioner:()=>null,bindings:[{name:'RIG_GATE_KEY',identity:'ew'}]}),/Invalid private Cloudflare secret map/);
  assert.throws(()=>createPrivateRigCloudflareEnrollment({...shared,enrollmentPool,approvedOwner:owner,authenticateProvisioner:()=>null,bindings:[{name:'RIG_EMPLOYEE_CODE_003',identity:'base-store'}]}),/Invalid private Cloudflare secret map/);
  bindings[0].identity='lead';
  f.manifest.members.find(x=>x.identity==='safety-local').grants=[];
  f.classifications.find(x=>x.slot===12&&x.point==='p18').domain='hse';
  const code=n=>`FixtureCodeNumber${String(n).padStart(7,'0')}`;
  const admin=(identity,n,access='owner',more={})=>{const r=new Request('https://rig-owner-enrollment.internal/v1/initial-enrollment',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({identity,code:code(n),...more})});if(access==='owner')ownerOK.add(r);if(access==='wrong')deniedOwners.add(r);return r;};
  const via=(path,method='GET',body,session,trust=true)=>{const r=new Request(`https://rig-panels.internal/v1${path}`,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(session?{Cookie:`__Host-rig_actor=${session}`}:{})},...(body?{body:JSON.stringify(body)}:{})});if(trust)staffOK.add(r);return r;};
  const unauth=admin('manager',1,'none');
  assert.equal((await endpoint(unauth)).status,401);assert.equal(unauth.bodyUsed,false);
  assert.equal((await endpoint(admin('manager',1,'wrong'))).status,401);
  assert.equal((await receiver(admin('manager',1))).status,404);
  assert.equal((await receiver(via('/initial-enrollment','POST',{identity:'manager',code:code(1)}))).status,404);
  assert.equal((await endpoint(admin('not-named',3))).status,400);
  assert.equal((await endpoint(admin('base-store',3))).status,400);
  assert.equal((await endpoint(admin('manager',1,'owner',{tenant:'foreign'}))).status,400);
  for(const [id,n] of [['manager',1],['safety-local',2]]){
   const res=await endpoint(admin(id,n));assert.equal(res.status,201,await res.clone().text());assert.deepEqual(await res.json(),{ok:true});
  }
  let reads=0;
  const ownerPaste=Object.defineProperty({RIG_EMPLOYEE_CODE_001:code(4),RIG_EMPLOYEE_CODE_002:{get:async()=>{reads++;return code(3);}}},'RIG_EMPLOYEE_CODE_003',{get(){throw Error('Do not read unapproved name');}});
  assert.equal((await adopt({context:{},secretBindings:ownerPaste})).status,'not_authorized');assert.equal(reads,0);
  assert.equal((await adopt({context:trustedApply,secretBindings:{RIG_EMPLOYEE_CODE_001:'invalid',RIG_EMPLOYEE_CODE_999:code(5)}})).status,'conflict');
  assert.deepEqual(await adopt({context:trustedApply,secretBindings:ownerPaste}),{status:'ready',applied:2,unchanged:0,missing:0,conflict:0});
  assert.deepEqual(await adopt({context:trustedApply,secretBindings:ownerPaste}),{status:'ready',applied:0,unchanged:2,missing:0,conflict:0});
  assert.deepEqual(await adopt({context:trustedApply,secretBindings:{...ownerPaste,RIG_EMPLOYEE_CODE_001:code(5)}}),{status:'conflict',applied:0,unchanged:1,missing:0,conflict:1});
  assert.equal((await adopt({context:trustedApply,secretBindings:{RIG_EMPLOYEE_CODE_001:code(4)}})).status,'incomplete');
  assert.equal(reads,3);
  assert.equal((await endpoint(admin('manager',5))).status,409);
  assert.equal((await endpoint(admin('lead',1))).status,409);
  await db.exec("ALTER TABLE rig_access.auth_audit ADD CHECK(identity <> 'lead')");
  assert.equal((await endpoint(admin('lead',6))).status,503);
  assert.equal((await db.query("SELECT identity FROM rig_access.member_codes WHERE identity='lead'")).rows.length,0);
  assert.equal((await receiver(via('/session/code','POST',{code:code(1)},null,false))).status,401);
  assert.equal((await receiver(via('/session/code','POST',{code:code(5)}))).status,401);
  const token=async n=>{const r=await receiver(via('/session/code','POST',{code:code(n)}));assert.equal(r.status,200,await r.clone().text());return (await r.json()).opaqueSession;};
  const m=await token(1),s=await token(2),me=await token(3),e=await token(4);
  const managerRoster=await (await receiver(via('/slots','GET',null,m))).json();
  assert.deepEqual(managerRoster.slots,list);
  assert.deepEqual(managerRoster.workspace,{version:1,role:'operation-manager',views:[]});
  const scopeOff=await (await receiver(via('/slots','GET',null,e))).json();
  assert.deepEqual(scopeOff.workspace,{version:1,role:'electrician',views:[]});
  assert.deepEqual((await (await receiver(via('/slots','GET',null,s))).json()).slots,[1]);
  assert.equal((await receiver(via('/slots/2/panels/p16','GET',null,s))).status,404);
  assert.equal((await receiver(via('/slots/1/panels/p16','GET',null,m))).status,404);
  assert.equal((await receiver(via('/slots/2/panels/p07','GET',null,me))).status,404);
  assert.equal((await receiver(via('/slots/2/panels/p08','GET',null,e))).status,404);
  assert.equal((await receiver(via('/slots/2/panels/p08','POST',{change:1},me))).status,404);
  assert.equal((await receiver(via('/slots/2/media/wide','GET',null,me))).status,404);
  assert.deepEqual(connectorReads,[]);
  for(const [t,path] of [[m,'/slots/12/panels/p18'],[s,'/slots/1/panels/p16'],[me,'/slots/2/panels/p08'],[e,'/slots/2/panels/p07']]){
   const r=await receiver(via(path,'GET',null,t));assert.equal(r.status,200,await r.clone().text());const v=await r.json();assert(v.fields.length);assert(!JSON.stringify(v).includes('do not serialize'));
  }
  assert.equal(connectorReads.length,4);
  assert.equal((await receiver(via('/session/logout','POST',null,s))).status,200);
  assert.equal((await receiver(via('/slots','GET',null,s))).status,401);
  assert.equal((await receiver(via('/slots','GET',null,m))).status,200);
  const audit=(await db.query('SELECT identity,event,operator FROM rig_access.auth_audit ORDER BY event_id')).rows;
  assert.deepEqual(audit.map(x=>x.event),['enroll','enroll','enroll','enroll','login','login','login','login','logout']);
  assert(audit.slice(0,4).every(x=>x.operator===owner));assert(audit.slice(4).every(x=>x.operator===null));
  const material=JSON.stringify((await db.query('SELECT * FROM rig_access.member_codes')).rows);
  for(const n of [1,2,3,4,5])assert(!material.includes(code(n)));
  await assert.rejects(runtimePool.query('DELETE FROM rig_access.member_codes'));
  await assert.rejects(runtimePool.query("UPDATE rig_access.member_codes SET active=false"));
  await assert.rejects(runtimePool.query("INSERT INTO rig_access.auth_audit(tenant,identity,event,operator) VALUES ('fixture','fixture','enroll','fixture')"));
  await assert.rejects(enrollmentPool.query("UPDATE rig_access.member_codes SET active=false"));
  await assert.rejects(enrollmentPool.query('SELECT * FROM rig_access.sessions'));
  const workerEntry=process.env.RIG_LOCAL_WORKER_ENTRY;
  if(workerEntry){
   const {records:worker}=await import(workerEntry), origin='http://localhost';
   const env={RIG_APP_CODE_GATE:'1',RIG_RECORDS_DEV:'local',RIG_RECORDS_RATE:{limit:()=>({success:true})},RIG_SCOPED_PANELS:{fetch(req){staffOK.add(req);return receiver(req);}}};
   const pub=(tail='',method='GET',body,cookie)=>worker(new Request(`${origin}/api/rig-records${tail}`,{method,headers:{...(method==='POST'?{Origin:origin,'Content-Type':'application/json'}:{}),...(cookie?{Cookie:cookie}:{})},...(body?{body:JSON.stringify(body)}:{})}),env);
   assert.equal((await pub()).status,401);
   const login=await pub('/session','POST',{password:ownerPaste.RIG_EMPLOYEE_CODE_001});assert.equal(login.status,200);
   assert.deepEqual(await login.json(),{refresh:true});
   const set=login.headers.get('Set-Cookie');assert.match(set,/HttpOnly; Secure; SameSite=Strict/);
   const c=set.split(';')[0],roster=await pub('','GET',null,c);assert.equal(roster.status,200,await roster.clone().text());assert.deepEqual((await roster.json()).slots,[2]);
   assert.equal((await pub('/logout','POST',null,c)).status,200);
   assert.equal((await pub('','GET',null,c)).status,401);
  }
  const attempt=()=>receiver(via('/session/code','POST',{code:code(5)}));
  let throttled=false;for(let i=0;i<9;i++)if((await attempt()).status===429){throttled=true;break;}
  assert(throttled);

 } finally {await db.close();}
});
