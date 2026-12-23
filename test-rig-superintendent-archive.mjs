import {test} from 'node:test';
import assert from 'node:assert/strict';
import {buildRigAppCodeVerifier} from './rig-app-code.mjs';
import {createPrivateRigStaffReceiver} from './rig-private-employee-candidate.mjs';
import {createRigNativeArchiveRelay} from './deploy/rig-private-cloudflare/archive-connector.mjs';
const tenant='fixture-worksite',role='superintendent',first='Rig 06',other='Rig 09';
const buildManifest=()=>{
 const slots=Array.from({length:12},(_,i)=>({slot:i+1,status:'pending_real'}));
 for(const [slot,rig] of [[6,first],[9,other]])slots[slot-1]={slot,status:'linked',rig,points:['p01'],records:{}};
 const g=(slot,rig)=>({slot,points:['p01'],writePoints:[],artwork:null,items:[{point:'p01',name:rig,view:true,edit:false}]});
 return {manifest:{slots,members:[{identity:role,viewOnly:true,grants:[g(6,first)]},{identity:'safety-director',viewOnly:true,grants:[]}],artwork:{}},profiles:[{identity:role,role,assignedSlots:[]},{identity:'safety-director',role:'safety-director',assignedSlots:[]}],classifications:[{slot:6,point:'p01',name:first,domain:'rig-identity'},{slot:9,point:'p01',name:other,domain:'rig-identity'}]};
};
const row=(r=first)=>({kind:'pms',rig:r,title:'Fixture pump',date:'2026-01-24'});
test('the worker archive relay rejects a rig mismatch and drops all unapproved fields',async()=>{
 const asked=[];let payload={version:1,rig:first,rows:[{...row(),owner:'never',link:'never'}]};
 const load=createRigNativeArchiveRelay({origin:'https://fixture-origin.invalid',key:'x'.repeat(43),tenant,request:async(u,o)=>{asked.push(JSON.parse(o.body));assert.equal(u.pathname,'/v1/rig-identity');assert.equal(o.redirect,'error');return Response.json(payload);}});
 assert.equal(await load({tenant,rig:'Rig 06/Users'}),null);assert.equal(await load({tenant,rig:first,filters:[]}),null);assert.deepEqual(asked,[]);
 assert.deepEqual(await load({tenant,rig:first}),[row()]);assert.deepEqual(asked,[{tenant,point:'archive-v1',doctype:'Rig Archive',name:first}]);
 payload={...payload,rows:[row(other)]}; assert.equal(await load({tenant,rig:first}),null);
});
test('only the active verified 002 subject can request archive for exact linked pilot rig grants; all existing role sessions stay within scope',async()=>{
 const indexKey=Buffer.alloc(32,9), code='FixtureCodeArchived00002', safety='FixtureCodeArchived00003';
 const verifiers=await Promise.all([[role,code],['safety-director',safety]].map(([identity,code])=>buildRigAppCodeVerifier({tenant,identity,code,indexKey})));
 const sessions=new Map(), calls=[];let broken=false;
 const privateRegistry={indexKey,takeSourceAttempt:async()=>true,takeMemberAttempt:async()=>true,readCodeByIndex:async q=>verifiers.find(x=>x.codeIndex===q.codeIndex),createSession:async q=>{sessions.set(q.sessionKey,{...q,activeRevision:q.revision});return true;},readActiveSession:async q=>sessions.get(q.sessionKey),revokeSession:async q=>sessions.delete(q.sessionKey)};
 const receiver=createPrivateRigStaffReceiver({tenant,...buildManifest(),privateRegistry,roleWorkspaces:true,archiveSlots:[6,9],readArchive:async q=>{calls.push(q);return broken?null:[row()];},readExact:async()=>null,authenticateStaffTransport:async()=>({allowed:true,source:'local-fixture'})});
 const root='https://rig-panels.internal/v1';
 const take=async code=>{const r=await receiver(new Request(root+'/session/code',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({code})}));assert.equal(r.status,200);return (await r.json()).opaqueSession;};
 const roster=(token,path='/slots')=>receiver(new Request(root+path,{headers:token?{Cookie:'__Host-rig_actor='+token,'X-Rig-Role':'superintendent'}:{}}));
 assert.equal((await roster()).status,401);assert.deepEqual(calls,[]);
 const localSafety=await take(safety), s=await (await roster(localSafety)).json();assert.deepEqual(s.workspace,{version:1,role:'safety-director',views:[]});assert.deepEqual(calls,[]);
 const lead=await take(code);assert.equal((await roster(lead,'/slots/9')).status,404);
 assert.equal((await roster(lead,'/slots?rig=Rig%2009')).status,404);
 const r=await (await roster(lead)).json();assert.deepEqual(r.slots,[6]);
 assert.deepEqual(r.workspace.views[1],{key:'maintenance',state:'ready',rows:[{title:'Fixture pump',date:'2026-01-24',detail:first,kind:'pms'}]});
 assert.deepEqual(calls,[{tenant,rig:first}]);broken=true;
 assert.deepEqual((await (await roster(lead)).json()).workspace.views[1],{key:'maintenance',state:'unavailable',rows:[]});assert(calls.every(x=>x.rig===first));
});
