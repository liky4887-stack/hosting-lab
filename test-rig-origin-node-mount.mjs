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
  assert.equal(mount.diagnostics().config,'ready');
  assert.equal(mount.diagnostics().counts.completed,1);
  assert.equal(disabled.diagnostics().config,'disabled');
  assert.equal(make({...env,RIG_PRIVATE_ORIGIN_KEY:'bad'}).diagnostics().config,'transport_key_or_origin_invalid');
  assert.equal(make({...env,RIG_PRIVATE_RIG_NAMES:''}).diagnostics().config,'allowlist_missing');
  for(const bad of ['Rig 01,Rig 02,Rig 03','uri:Fixture%20Rig%201,Fixture%20Rig%201,Fixture%20Rig%203','uri:Fixture%20Rig%201,Fixture%20Rig%202,Fixture%zzRig%203','uri:Fixture%20Rig%201,Fixture%20Rig%202,Other%2FPath','uri:Fixture%20Rig%201,Fixture%20Rig%202','uri:Fixture%20Rig%201,Fixture%20Rig%202,Fixture%20Rig%203,Fixture%20Rig%204'])assert.equal(make({...env,RIG_PRIVATE_RIG_NAMES:bad}).diagnostics().config,'allowlist_invalid');
  for(const origin of ['http://host.fixture.invalid','https://host.fixture.invalid/path','https://host.fixture.invalid/?query=1','https://host.fixture.invalid/#fragment','https://user@host.fixture.invalid'])assert.equal(createRigProtectedNodeMount({env,publicOrigin:origin}).diagnostics().config,'public_origin_invalid');
 }finally{server.closeAllConnections();server.close();}
});

test('Private diagnostics distinguish fixed failure stages without changing public denial',async()=>{
 const key=randomBytes(32).toString('base64url'), tenant='fixture-tenant', name='Fixture Rig 1', erpOrigin='https://erp.fixture.invalid';
 const env={RIG_PRIVATE_ORIGIN_ENABLE:'1',RIG_PRIVATE_RIG_NAMES:'uri:'+ [name,'Fixture Rig 2','Fixture Rig 3'].map(encodeURIComponent).join(','),RIG_PRIVATE_TENANT:tenant,RIG_PRIVATE_ERP_ORIGIN:erpOrigin,RIG_PRIVATE_ORIGIN_KEY:key};
 let link={site_url:erpOrigin,api_key:'fixture-api-key',api_secret:'fixture-api-secret'};
 let upstream = () => new Response('private provider detail',{status:403});
 const mount=createRigProtectedNodeMount({env,publicOrigin:'https://host.fixture.invalid/',getErpLink:async()=>link,request:async()=>upstream()});
 const server=http.createServer(mount);server.listen(0,'127.0.0.1');await once(server,'listening');
 const send=(auth,q={tenant,point:'p01',doctype:'Rig',name})=>fetch('http://127.0.0.1:'+server.address().port+rigIdentityPath,{method:'POST',headers:{'content-type':'application/json',...(auth?{authorization:auth}:{})},body:JSON.stringify(q),redirect:'manual'});
 const denied=async response=>{assert.equal(response.status,404);assert.equal(response.headers.get('cache-control'),'private, no-store');assert.deepEqual(await response.json(),{error:'not_found'});};
 const allowed='Bearer '+key;
 try {
  await denied(await send());
  await denied(await send('Bearer wrong'));
  await denied(await send(allowed,{tenant,point:'p01',doctype:'Rig',name:'Out of scope fixture'}));
  await denied(await send(allowed));
  const prior=link;link=null;await denied(await send(allowed));
  link={...prior,site_url:'https://different.fixture.invalid'};await denied(await send(allowed));
  link={...prior,api_key:'bad'};await denied(await send(allowed));
  link=prior;upstream=()=>Response.json({data:{doctype:'Rig',name:'Different record'}});await denied(await send(allowed));
  upstream=()=>Response.json({data:{doctype:'Rig',name,rig_name:'Allowed fixture',notes:'not projected'}});
  assert.deepEqual(await (await send(allowed)).json(),{doctype:'Rig',name,rig_name:'Allowed fixture'});
  const snapshot=mount.diagnostics();
  assert.equal(snapshot.config,'ready');assert.equal(snapshot.schema,2);
  for(const stage of ['header_missing','key_rejected','scope_rejected','link_unavailable','link_origin_mismatch','erp_credential_invalid','erp_access_denied','erp_response_invalid','completed'])assert.equal(snapshot.counts[stage],1,stage);
  assert.equal(snapshot.counts.key_accepted,7);
  const text=JSON.stringify(snapshot);
  for(const never of [key,tenant,name,erpOrigin,prior.api_key,prior.api_secret,'private provider detail'])assert(!text.includes(never));
  snapshot.counts.completed=999;
  assert.equal(mount.diagnostics().counts.completed,1);
 }finally{server.closeAllConnections();server.close();}
});

test('exactly twelve distinct names can be configured without weakening the three-name rollout or read boundary',async()=>{
 const key=randomBytes(32).toString('base64url'),tenant='fixture-tenant',origin='https://erp.fixture.invalid';
 const names=Array.from({length:12},(_,i)=>`Fixture Rig ${i+1}`);
 const env={RIG_PRIVATE_ORIGIN_ENABLE:'1',RIG_PRIVATE_RIG_NAMES:'',RIG_PRIVATE_TENANT:tenant,RIG_PRIVATE_ERP_ORIGIN:origin,RIG_PRIVATE_ORIGIN_KEY:key};
 const seen=[];
 const make=list=>createRigProtectedNodeMount({env:{...env,RIG_PRIVATE_RIG_NAMES:'uri:'+list.map(encodeURIComponent).join(',')},publicOrigin:'https://host.fixture.invalid',getErpLink:async()=>({site_url:origin,api_key:'fixture-key',api_secret:'fixture-secret'}),request:async(u,options)=>{
  const name=decodeURIComponent(u.pathname.split('/').at(-1));
  seen.push([options.method,name]);return Response.json({data:{doctype:'Rig',name,rig_name:name}});
 }});
 const full=make(names);assert.equal(full.diagnostics().config,'ready');
 assert.equal(make(names.slice(0,3)).diagnostics().config,'ready');
 for(const invalid of [names.slice(0,11),[...names,'Fixture Rig 13'],[...names.slice(0,11),names[0]]])assert.equal(make(invalid).diagnostics().config,'allowlist_invalid');
 const server=http.createServer(full);server.listen(0,'127.0.0.1');await once(server,'listening');
 const read=name=>fetch(`http://127.0.0.1:${server.address().port}${rigIdentityPath}`,{method:'POST',headers:{authorization:`Bearer ${key}`,'content-type':'application/json'},body:JSON.stringify({tenant,point:'p01',doctype:'Rig',name})});
 try{
  const last=await read(names[11]);assert.equal(last.status,200);assert.deepEqual(await last.json(),{doctype:'Rig',name:names[11],rig_name:names[11]});
  const unknown=await read('Fixture Rig 13');assert.equal(unknown.status,404);await unknown.text();
  assert.deepEqual(seen,[['GET',names[11]]]);
 }finally{server.closeAllConnections();server.close();}
});
