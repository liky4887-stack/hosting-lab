import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createIndividualRigReadService} from './rig-individual-read-service.mjs';
const tenant='rig-fixture',erpOrigin='https://erp.rig-fixture.invalid';
const sample={slots:Array.from({length:12},(_,i)=>i<2?{slot:i+1,status:'linked',rig:`Fixture Rig ${i+1}`,points:['p01'],records:{}}:{slot:i+1,status:'pending_real'}),
 members:['alpha','bravo'].map((identity,i)=>({identity,viewOnly:true,grants:[{slot:i+1,points:['p01'],writePoints:[],artwork:identity}]})),
 artwork:Object.fromEntries(['alpha','bravo'].map(id=>[id,Object.fromEntries(['wide','portrait'].map(v=>[v,{key:`rig-private/${id}/${v}.webp`,size:45,sha256:'a'.repeat(64)}]))]))};
function fixture(){
 const docs=[],sessions=new Map(['alpha','bravo'].map(id=>[id[0].repeat(40),{tenant,erpOrigin,erpUser:id,expiresAt:5000,individualAccessToken:'fixture-native-'+id}]));let denyNativeFor=null;
 const fn=createIndividualRigReadService({tenant,erpOrigin,manifest:sample,readSession:({tenant:t,opaqueSession})=>t===tenant?sessions.get(opaqueSession):null,now:()=>1000,
  request:async(url,opts)=>{
   assert.equal(url.origin,erpOrigin);assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');
   const actor=opts.headers.Authorization.split('fixture-native-')[1];assert(['alpha','bravo'].includes(actor));
   if(url.pathname.endsWith('.get_logged_user'))return Response.json({message:actor});
   docs.push([url.pathname,actor]);const name=actor==='alpha'?'Fixture Rig 1':'Fixture Rig 2';
   if(actor===denyNativeFor||url.pathname!==`/api/resource/Rig/${encodeURIComponent(name)}`)return new Response(null,{status:403});
   return Response.json({data:{doctype:'Rig',name,rig_name:`Display ${name}`,secret:'no projection'}});
  }});
 return {docs,retire:id=>sessions.delete(id[0].repeat(40)),deny:id=>{denyNativeFor=id;},read:(id,path)=>fn(new Request(`https://private.invalid/v1/slots${path}`,{headers:{Cookie:`__Host-rig_actor=${id[0].repeat(40)}`}}))};
}
test('one private composition enforces approved roster, artwork and exact native identity',async()=>{
 const f=fixture();for(const [id,slot] of [['alpha',1],['bravo',2]]){
  assert.deepEqual(await (await f.read(id,'')).json(),{slots:[slot]});assert.equal((await f.read(id,`/${3-slot}/media/wide`)).status,404);
  assert.equal((await f.read(id,`/${3-slot}/panels/p01`)).status,404);
  assert.equal((await (await f.read(id,`/${slot}/media/wide`)).json()).asset.key,`rig-private/${id}/wide.webp`);
  const panel=await f.read(id,`/${slot}/panels/p01`);assert.equal(panel.status,200);
  assert.deepEqual(await panel.json(),{fields:[{label:'rig name',value:`Display Fixture Rig ${slot}`}]});
 }
 assert.deepEqual(f.docs,[['/api/resource/Rig/Fixture%20Rig%201','alpha'],['/api/resource/Rig/Fixture%20Rig%202','bravo']]);
 f.deny('bravo');assert.equal((await f.read('bravo','/2/panels/p01')).status,404);
 f.retire('alpha');assert.equal((await f.read('alpha','/1/media/wide')).status,401);assert.equal((await f.read('alpha','')).status,401);
});
