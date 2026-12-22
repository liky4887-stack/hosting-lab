import {test} from 'node:test';
import assert from 'node:assert/strict';
import {privateRoleConfig,withDatabase,notFound} from './deploy/rig-private-cloudflare/service-config.mjs';
import {createRigAppCodeReadService} from './rig-app-code-read-service.mjs';
import {buildRigAppCodeVerifier} from './rig-app-code.mjs';
test('private binding configuration and dedicated database only',async()=>{
 let denied=false;
 await assert.rejects(async()=>privateRoleConfig({RIG_PRIVATE_ROLE_CONFIG:{get:()=>{denied=true;}}}));assert.equal(denied,false);
 const fixture={tenant:'fixture-company',manifest:{slots:[],members:[],artwork:{}},profiles:[],classifications:[]};
 const cfg=await privateRoleConfig({RIG_PRIVATE_ROLE_CONFIG:{get:()=>JSON.stringify(fixture)},RIG_REGISTRY_INDEX_KEY:{get:()=> 'a'.repeat(64)}});
 assert.deepEqual({...cfg,indexKey:undefined},{...fixture,indexKey:undefined});assert.equal(cfg.indexKey.length,32);
 let ended=0;class Db{async connect(){}async end(){ended++;}}
 assert.equal(await withDatabase(Db,{connectionString:'postgres://local-fixture.invalid'},async()=>5),5);assert.equal(ended,1);
 await assert.rejects(withDatabase(Db,{connectionString:'postgres://local-fixture.invalid'},async()=>{throw Error('fixture');}));assert.equal(ended,2);
 assert.equal(notFound().status,404);
});
test('private native service receives only exact reads and cannot inject other rig fields',async()=>{
 const tenant='fixture-company',identity='superintendent',indexKey=Buffer.alloc(32,9),code='FixtureAlphaCode12345678',now=()=>1000;
 const manifest={slots:Array.from({length:12},(_,i)=>i===0?{slot:1,status:'linked',rig:'Fixture Rig',points:['p01'],records:{}}:{slot:i+1,status:'pending_real'}),members:[{identity,viewOnly:true,grants:[{slot:1,points:['p01'],writePoints:[],artwork:null,items:[{point:'p01',name:'Fixture Rig',view:true,edit:false}]}]}],artwork:{}};
 const verifier=await buildRigAppCodeVerifier({tenant,identity,indexKey,code});const calls=[];let session;
 const service=createRigAppCodeReadService({tenant,manifest,now,registry:{indexKey,takeSourceAttempt:()=>true,takeMemberAttempt:()=>true,readCodeByIndex:q=>q.codeIndex===verifier.codeIndex?verifier:null,createSession:q=>{session=q;return true;},readActiveSession:()=>({...session,activeRevision:session.revision}),revokeSession:()=>true},
  readExact:q=>{calls.push(q);return {doctype:'Rig',name:'Fixture Rig',rig_name:'Fixture Safe Name',other:'no projection'};}});
 const {opaqueSession}=await service.login({code,trustedSource:'test-edge'});const read=p=>service.read(new Request(`https://fixture-private.invalid/v1/slots${p}`,{headers:{Cookie:`__Host-rig_actor=${opaqueSession}`}}));
 assert.equal((await read('/2/panels/p01')).status,404);assert.equal(calls.length,0);
 const ok=await read('/1/panels/p01');assert.equal(ok.status,200);assert.deepEqual(await ok.json(),{fields:[{label:'rig name',value:'Fixture Safe Name'}]});
 assert.deepEqual(calls,[{tenant,point:'p01',doctype:'Rig',name:'Fixture Rig'}]);
});
