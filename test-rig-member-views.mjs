import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRigMemberViewResolver} from './rig-member-views.mjs';
import {createScopedRigPanelHandler} from './scoped-rig-panels.mjs';
const tenant='fixture-rigs',a='a'.repeat(40),b='b'.repeat(40),c='c'.repeat(40);
const actor=id=>({tenant,identity:id,points:['p01','p08']});
const sample=()=>({tenant,slots:Array.from({length:12},(_,x)=>x<2?{slot:x+1,status:'linked',rig:`Fixture ${x+1}`,points:['p01','p08'],records:{}}:{slot:x+1,status:'pending_real'}),
  members:[{identity:'person-a',viewOnly:true,grants:[{slot:1,points:['p01'],writePoints:[],artwork:'fixture-a'},{slot:3,points:[],writePoints:[],artwork:null}]},
   {identity:'person-b',viewOnly:false,grants:[{slot:2,points:['p08'],writePoints:['p08'],artwork:'fixture-b'}]}],
  artwork:Object.fromEntries(['fixture-a','fixture-b'].map(p=>[p,Object.fromEntries(['wide','portrait'].map(v=>[v,{key:`rig-private/${p}/${v}.webp`,size:42,sha256:'a'.repeat(64)}]))]))});
const req=(token,path)=>new Request(`https://rig-panels.internal/v1/slots${path}`,{headers:{Cookie:`__Host-rig_actor=${token}`}});
test('two verified people get different windows, images and point scopes; pending slots reveal no media or records',async()=>{
 const access=createRigMemberViewResolver(sample());const reads=[];
 const run=createScopedRigPanelHandler({tenant,...access,verifyActor:s=>actor(s===a?'person-a':s===b?'person-b':'no-enrollment'),readExactAsActor:input=>{reads.push(input);return null;}});
 assert.deepEqual(await (await run(req(a,''))).json(),{slots:[1,3]});assert.deepEqual(await (await run(req(b,''))).json(),{slots:[2]});assert.deepEqual(await (await run(req(c,''))).json(),{slots:[]});
 assert.deepEqual(await (await run(req(a,'/1'))).json(),{slot:1,status:'linked',points:['p01'],hasArt:true});
 assert.deepEqual(await (await run(req(a,'/3'))).json(),{slot:3,status:'pending_real'});
 assert.equal((await run(req(b,'/1/media/wide'))).status,404);
 assert.equal((await run(req(a,'/3/media/wide'))).status,404);
 assert.equal((await run(req(a,'/1/panels/p08'))).status,404);assert.equal(reads.length,0);
 assert.equal((await (await run(req(a,'/1/media/wide'))).json()).asset.key,'rig-private/fixture-a/wide.webp');
 assert.equal((await (await run(req(b,'/2/media/wide'))).json()).asset.key,'rig-private/fixture-b/wide.webp');
 assert.deepEqual((await access.getApprovedSlot({actor:actor('person-a'),tenant,slot:1})).writePoints,[]);
});
test('rejects incomplete grids, configured pending records, leadership-write grants and unknown images',()=>{
 for(const bad of [f=>f.slots.pop(),f=>f.slots[2].rig='fake',f=>f.members[0].grants[0].writePoints=['p01'],f=>f.members[0].grants[0].artwork='unknown',f=>{f.members[1].grants[0].points=['p03'];f.members[1].grants[0].writePoints=['p03'];f.slots[1].points.push('p03');},f=>f.members[1].grants[0].points.push('p01','p12')]){
  const f=sample();bad(f);assert.throws(()=>createRigMemberViewResolver(f),/Invalid private/);
 }
});
test('strict app grants enforce exact item scope and cannot inherit edit authority',async()=>{
 const f=sample();f.requireExactItems=true;f.slots[1].records={p08:'Repair exact'};
 f.members[0].grants[0].items=[]; // the person can see the window but not this bound identity record
 f.members[0].grants[1].items=[];
 f.members[1].grants[0].items=[{point:'p08',name:'Repair exact',view:true,edit:true}];
 const r=createRigMemberViewResolver(f);
 const first=await r.getApprovedSlot({actor:actor('person-a'),tenant,slot:1});assert.deepEqual(first.points,[]);assert.deepEqual(first.editTargets,{});
 const second=await r.getApprovedSlot({actor:actor('person-b'),tenant,slot:2});assert.deepEqual(second.points,['p08']);assert.deepEqual(second.editTargets,{p08:'Repair exact'});
 for(const change of [x=>{x.name='Other repair';},x=>{x.view=false;},x=>{x.edit=false;}]){
  const copy=structuredClone(f);change(copy.members[1].grants[0].items[0]);assert.throws(()=>createRigMemberViewResolver(copy),/Invalid private/);
 }
});
