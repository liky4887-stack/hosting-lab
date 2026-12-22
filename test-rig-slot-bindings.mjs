import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createApprovedSlotResolver} from './rig-slot-bindings.mjs';
const tenant='test-company', actor={tenant,identity:'test-actor'};
const rows=()=>[{slot:2,rig:'Rig Fixture A',points:['p01','p03','p04','p06','p08'],records:{p03:'report-a',p04:'report-a',p06:'shared-catalog'}},
 {slot:7,rig:'Rig Fixture B',points:['p01','p06','p08'],records:{p06:'shared-catalog',p08:'repair-b'}}];
const config=(slots=rows())=>({tenant,manifest:{version:1,tenant,slots}});
test('only exact approved slots resolve for the verified tenant; input mutations cannot change a binding',async()=>{
 const supplied=config();const resolve=createApprovedSlotResolver(supplied);supplied.manifest.slots[0].rig='unapproved';
 const result=await resolve({tenant,slot:2,actor});assert.equal(result.rig,'Rig Fixture A');assert.equal(result.records.p04,'report-a');
 assert.equal(result.records.p08,undefined);assert.equal(await resolve({tenant,slot:1,actor}),null);
 assert.equal(await resolve({tenant,slot:2,actor:{tenant:'elsewhere',identity:'test-actor'}}),null);
 assert.equal(await resolve({tenant:'elsewhere',slot:2,actor}),null);
});
test('repeated rig, slot, private rig-bound record, unrelated record and divergent child parent are all rejected',()=>{
 for(const change of [s=>s[0].rig=s[1].rig,s=>s[0].slot=s[1].slot,s=>s[0].records.p08='repair-b',s=>s[0].records.p21='not-listed',s=>s[0].records.p04='wrong-parent',s=>s[0].records.p01='wrong-rig']){
  const s=rows();change(s);assert.throws(()=>createApprovedSlotResolver(config(s)),/Invalid approved/);
 }
});
