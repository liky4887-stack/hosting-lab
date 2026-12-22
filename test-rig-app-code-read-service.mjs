import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRigAppCodeReadService} from './rig-app-code-read-service.mjs';
import {buildRigAppCodeVerifier} from './rig-app-code.mjs';
const tenant='fixture-rig-company',erpOrigin='https://service-erp.invalid',indexKey=Buffer.alloc(32,7);
const codes={alpha:'FixtureAlphaCode12345678',bravo:'FixtureBravoCode12345678',unlisted:'UnlistedPersonCode123456'};
const slots=Array.from({length:12},(_,i)=>i<2?{slot:i+1,status:'linked',rig:`Fixture Rig ${i+1}`,points:['p01'],records:{}}:{slot:i+1,status:'pending_real'});
const members=['alpha','bravo'].map((identity,i)=>({identity,viewOnly:true,grants:[{slot:i+1,points:['p01'],writePoints:[],artwork:identity,items:[{point:'p01',name:`Fixture Rig ${i+1}`,view:true,edit:false}]}]}));
const artwork=Object.fromEntries(members.map(({identity})=>[identity,Object.fromEntries(['wide','portrait'].map(v=>[v,{key:`rig-private/${identity}/${v}.webp`,size:60,sha256:'a'.repeat(64)}]))]));
const request=(session,path)=>new Request(`https://private.invalid/v1/slots${path}`,{headers:session?{Cookie:`__Host-rig_actor=${session}`}:{}});
test('one app code selects exactly one enrolled member, and the connector only gets approved canonical reads',async()=>{
 const rows=new Map(),index=new Map();let now=1000;const sessions=new Map(),audit=[],reads=[],limiter=[];
 const replace=async (identity,code)=>{const v=await buildRigAppCodeVerifier({tenant,identity,code,indexKey});if(rows.has(identity))index.delete(rows.get(identity).codeIndex);rows.set(identity,v);index.set(v.codeIndex,v);};
 for(const [id,pw] of Object.entries(codes))await replace(id,pw);
 const service=createRigAppCodeReadService({tenant,manifest:{slots,members,artwork},now:()=>now,
  registry:{indexKey,takeSourceAttempt:q=>{limiter.push(['source',q.trustedSource]);return q.trustedSource==='fixture-source';},
   takeMemberAttempt:q=>{limiter.push(['member',q.identity]);return true;},readCodeByIndex:q=>index.get(q.codeIndex),
   createSession:q=>{if(rows.get(q.identity)?.revision!==q.revision)return false;sessions.set(q.sessionKey,q);audit.push([q.identity,'created']);return true;},
   readActiveSession:q=>{const s=sessions.get(q.sessionKey);return s?{...s,activeRevision:rows.get(s.identity)?.revision}:null;},
   revokeSession:q=>sessions.delete(q.sessionKey)},
  erpOrigin,readCredential:({tenant:t})=>({tenant:t,erpOrigin,apiKey:'fixture_key_one',apiSecret:'fixture_secret_one'}),
  request:(url,opts)=>{assert.equal(url.origin,erpOrigin);assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'token fixture_key_one:fixture_secret_one');
   reads.push(url.pathname);const name=decodeURIComponent(url.pathname.split('/').at(-1));return Response.json({data:{doctype:'Rig',name,rig_name:`Sample ${name}`,private:'not returned'}});},
 });
 const attempt=(code,trustedSource='fixture-source')=>service.login({code,trustedSource,identity:'cannot-override'});
 assert.equal((await attempt(codes.alpha,'limited')).status,'try_later');assert.deepEqual(limiter,[['source','limited']]);
 assert.equal((await attempt(codes.unlisted)).status,'not_authorized');
 assert.equal((await attempt('InvalidSampleCode1234567')).status,'not_authorized');
 assert.equal((await service.read(request(null,'/1/media/wide'))).status,401);
 const a=await attempt(codes.alpha),b=await attempt(codes.bravo);
 for(const [v,id,n] of [[a,'alpha',1],[b,'bravo',2]]){
  assert.equal(v.status,'verified');assert.deepEqual(await (await service.read(request(v.opaqueSession,''))).json(),{slots:[n],expiresAt:901});
  assert.equal((await service.read(request(v.opaqueSession,`/${3-n}/media/wide`))).status,404);
  assert.equal((await service.read(request(v.opaqueSession,`/${3-n}/panels/p01`))).status,404);
  assert.equal((await (await service.read(request(v.opaqueSession,`/${n}/media/wide`))).json()).asset.key,`rig-private/${id}/wide.webp`);
  assert.equal((await service.read(request(v.opaqueSession,`/${n}/panels/p01`))).status,200);
 }
 assert.deepEqual(reads,['/api/resource/Rig/Fixture%20Rig%201','/api/resource/Rig/Fixture%20Rig%202']);
 assert.deepEqual(audit,[['alpha','created'],['bravo','created']]);
 for(const el of [...sessions.values(),...rows.values()])assert(!JSON.stringify(el).includes(codes[el.identity]));
 assert(!sessions.has(a.opaqueSession));
 const next='UpdatedAlphaCode12345678';await replace('alpha',next);
 assert.equal((await service.read(request(a.opaqueSession,''))).status,401);assert.equal((await service.read(request(b.opaqueSession,''))).status,200);
 assert.equal((await attempt(codes.alpha)).status,'not_authorized');
 const a2=await attempt(next);assert.equal(a2.status,'verified');assert(await service.logout(a2.opaqueSession));
 assert.equal((await service.read(request(a2.opaqueSession,''))).status,401);
 now+=900001;assert.equal((await service.read(request(b.opaqueSession,''))).status,401);
});
