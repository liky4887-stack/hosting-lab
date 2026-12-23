import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {createRigProtectedNodeMount,rigIdentityPath} from './rig-origin-node-mount.mjs';

test('Node ingress projects exactly the approved identity and fails closed on wrong bindings or requests',async()=>{
 const key=randomBytes(32).toString('base64url'), approved='Evidence Fixture Rig 1';
 const env={RIG_PRIVATE_ORIGIN_ENABLE:'1',RIG_PRIVATE_RIG_NAMES:JSON.stringify([approved,'Evidence Fixture Rig 2','Evidence Fixture Rig 3']),RIG_PRIVATE_TENANT:'fixture-tenant',RIG_PRIVATE_ERP_ORIGIN:'https://erp.fixture.invalid',RIG_PRIVATE_ORIGIN_KEY:key};
 const history=[];
 const make=v=>createRigProtectedNodeMount({env:v,publicOrigin:'https://host.fixture.invalid',getErpLink:async()=>({site_url:env.RIG_PRIVATE_ERP_ORIGIN,api_key:'synthetic-key',api_secret:'synthetic-secret'}),request:async(u,opt)=>{
  history.push({method:opt.method,url:u.pathname,redirect:opt.redirect});
  return Response.json({data:{doctype:'Rig',name:approved,rig_name:'Allowed fixture',notes:'Do not disclose'}});
 }});
 const mount=make(env), disabled=make({...env,RIG_PRIVATE_ORIGIN_ENABLE:'0'});
 const server=http.createServer((q,s)=>(q.headers['x-fixture-disabled']==='1'?disabled:mount)(q,s));
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const base='http://127.0.0.1:'+server.address().port;
 const body={tenant:env.RIG_PRIVATE_TENANT,point:'p01',doctype:'Rig',name:approved};
 const post=(override={},path=rigIdentityPath,headers={})=>fetch(base+path,{method:'POST',headers:{authorization:'Bearer '+key,'content-type':'application/json',...headers},body:JSON.stringify({...body,...override}),redirect:'manual'});
 try{
  const valid=await post();assert.equal(valid.status,200);const data=await valid.json();assert.equal(data.rig_name,'Allowed fixture');assert.equal(Object.hasOwn(data,'notes'),false);
  assert.deepEqual(history,[{method:'GET',url:'/api/resource/Rig/Evidence%20Fixture%20Rig%201',redirect:'error'}]);
  const cases=[post({},rigIdentityPath,{authorization:'Bearer '+randomBytes(32).toString('base64url')}),post({name:'Not Approved'}),post({tenant:'other-tenant'}),post({point:'p02'}),post({doctype:'User'}),post({extra:true}),post({},rigIdentityPath+'?scope=identity'),post({},rigIdentityPath,{origin:'https://browser.fixture.invalid'}),post({},rigIdentityPath,{'x-fixture-disabled':'1'}),fetch(base+rigIdentityPath),post({name:'x'.repeat(2000)})];
  for(const [i,reply] of (await Promise.all(cases)).entries()){assert.equal(reply.status,404,`denial case ${i+1}`);await reply.arrayBuffer();}
  assert.equal(history.length,1);
 }finally{server.closeAllConnections();server.close();}
});
