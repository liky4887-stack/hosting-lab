import {test} from 'node:test';import assert from 'node:assert/strict';import {DatabaseSync} from 'node:sqlite';
import {createIsolatedRigAuthState,registryFromRigAuthBinding} from './deploy/rig-private-cloudflare/auth-sqlite.mjs';
import {createPrivateRigCloudflareRoleEnrollment,createPrivateRigStaffReceiver} from './rig-private-employee-candidate.mjs';
const tenant='fixture-company',identity='superintendent',key=Buffer.alloc(32,9),code='FixtureAlphaCode12345678',other='FixtureBravoCode12345678';
const slot=(n)=>n<4?{slot:n,status:'linked',rig:`Fixture Rig ${n}`,points:['p01'],records:{}}:{slot:n,status:'pending_real'};
const config={tenant,indexKey:key,manifest:{slots:Array.from({length:12},(_,i)=>slot(i+1)),members:[{identity,viewOnly:true,grants:[1,2,3].map(n=>({slot:n,points:['p01'],writePoints:[],artwork:null,items:[{point:'p01',name:`Fixture Rig ${n}`,view:true,edit:false}]}))}],artwork:{}},profiles:[{identity,role:identity,assignedSlots:[]}],classifications:[1,2,3].map(n=>({slot:n,point:'p01',domain:'rig-identity',name:`Fixture Rig ${n}`}))};
function database(){const db=new DatabaseSync(':memory:');const sql={exec(q,...args){const s=db.prepare(q);return /^\s*select/i.test(q)?s.all(...args):(s.run(...args),[]);}};const transaction=op=>{db.exec('BEGIN');try{const value=op();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}};return{db,sql,transaction};}
test('Cloudflare SQLite auth fixture: owner-pasted role value, no case records, scope, disable',async()=>{
 const {db,sql,transaction}=database();let at=1000;
 try{
  const durable=createIsolatedRigAuthState({sql,transaction,tenant,now:()=>at});
  const runtime={takeDigest:durable.takeDigest,lookup:durable.lookup,create:durable.create,read:durable.read,revoke:durable.revoke};
  const registry=registryFromRigAuthBinding({tenant,stub:runtime,indexKey:key});
  const approvedOwner='fixture-owner',trusted={};
  const apply=createPrivateRigCloudflareRoleEnrollment({...config,approvedOwner,authenticateProvisioner:ctx=>ctx===trusted?{verified:true,principal:approvedOwner,tenant,purpose:'rig-initial-enrollment'}:null,adoptVerifier:q=>durable.adopt(q)});
  const pasted={RIG_EMPLOYEE_CODE_002:code};
  assert.equal((await apply({context:{},secretBindings:pasted})).status,'not_authorized');
  assert.deepEqual(await apply({context:trusted,secretBindings:pasted}),{status:'ready',applied:1,unchanged:0,missing:0,conflict:0});
  assert.equal((await apply({context:trusted,secretBindings:pasted})).unchanged,1);
  assert.equal((await apply({context:trusted,secretBindings:{RIG_EMPLOYEE_CODE_002:other}})).status,'conflict');
  const reads=[];
  const bridge=createPrivateRigStaffReceiver({...config,privateRegistry:registry,now:()=>at,authenticateStaffTransport:()=>({allowed:true,source:'fixture-only'}),readExact:q=>{reads.push(q);return {doctype:q.doctype,name:q.name,rig_name:'Approved fixture result',hidden:'never returned'};}});
  const r=(path,{value,token}={})=>bridge(new Request(`https://rig-panels.internal/v1/${path}`,{method:value?'POST':'GET',headers:{...(value?{'Content-Type':'application/json'}:{}),...(token?{Cookie:`__Host-rig_actor=${token}`}:{})},...(value?{body:JSON.stringify({code:value})}:{})}));
  assert.equal((await r('session/code',{value:other})).status,401);
  const res=await r('session/code',{value:pasted.RIG_EMPLOYEE_CODE_002});assert.equal(res.status,200,await res.clone().text());const token=(await res.json()).opaqueSession;
  assert.deepEqual((await (await r('slots',{token})).json()).slots,[1,2,3]);
  assert.equal((await r('slots/4/panels/p01',{token})).status,404);
  assert.equal((await r('slots/1/panels/p18',{token})).status,404);assert.equal(reads.length,0);
  const record=await r('slots/3/panels/p01',{token});assert.equal(record.status,200);assert(!JSON.stringify(await record.json()).includes('never returned'));assert.equal(reads.length,1);
  assert.equal(durable.disable({tenant:'another-company',identity,operator:approvedOwner}),false);
  assert.equal(durable.disable({tenant,identity,operator:approvedOwner}),true);assert.equal((await r('slots',{token})).status,401);
  assert.equal((await r('session/code',{value:code})).status,401);assert.equal((await apply({context:trusted,secretBindings:pasted})).status,'conflict');
  assert.deepEqual(db.prepare('SELECT event FROM rig_audit ORDER BY id').all().map(row=>row.event),['enroll','login','disable']);
  const stored=JSON.stringify(['rig_codes','rig_sessions','rig_audit','rig_budget'].map(table=>db.prepare(`SELECT * FROM ${table}`).all()));
  for(const notStored of [code,other,token,'Approved fixture result','RD-3'])assert(!stored.includes(notStored));
  for(let i=0;i<8;i++)assert(await registry.takeSourceAttempt({tenant,trustedSource:'different-source'}));assert.equal(await registry.takeSourceAttempt({tenant,trustedSource:'different-source'}),false);
  at+=60001;assert(await registry.takeSourceAttempt({tenant,trustedSource:'different-source'}));
 }finally{db.close();}
});
