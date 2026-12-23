import {test} from 'node:test';import assert from 'node:assert/strict';
import {createHostingRigWorkspaceReader} from './rig-hosting-workspace-read.mjs';
import {safeNativeWorkspace} from './rig-workspace-projection.mjs';
import {createRigPrivateOriginHandler} from './rig-private-origin-http.mjs';
const tenant='fixture-company',site='https://erp-fixture.invalid',origin='https://private-fixture.invalid',key='FixtureTransportKey'.repeat(4);
const rigs=Array.from({length:12},(_,i)=>'Rig '+String(i+1).padStart(2,'0'));
const credential={site_url:site,api_key:'fixture-api-key',api_secret:'fixture-api-secret'};
const config={tenant,erpOrigin:site,exactNames:rigs,getErpLink:()=>credential};
const query=name=>({tenant,point:'workspace-v1',doctype:'Rig Workspace',name});
const hse='safety-director',ops='operation-manager';
const canned=data=>Response.json({data});
test('workspace requests select only fixed fields and exact in-scope links; no native contact or attachment data',async()=>{
 const calls=[];
 const read=createHostingRigWorkspaceReader({...config,request:(u,i)=>{
   assert.equal(u.origin,site); assert.equal(i.method,'GET');assert.equal(i.redirect,'error');
   const path=decodeURIComponent(u.pathname.split('/').at(-1)),fields=JSON.parse(u.searchParams.get('fields')),filters=JSON.parse(u.searchParams.get('filters'));
   assert.deepEqual(filters,[['rig','in',rigs]]);calls.push(path);
   if(path==='HSE Incident'){assert.deepEqual(fields,['rig','incident_kind','incident_status','incident_date']);return canned([{rig:'Rig 09',incident_kind:'Example incident',incident_status:'Closed',incident_date:'2026-12-23',employee:'Never leak'}]);}
   assert.equal(path,'Crew Certificate');assert.deepEqual(fields,['rig','certificate_kind','expiry_date']);return canned([]);
 }});
 for(const bad of [query('safety-officer'),query('superintendent'),{...query(hse),tenant:'other-tenant'},{...query(hse),fields:['employee']}])assert.equal(await read(bad),null);
 assert.deepEqual(calls,[]);
 const response=await read(query(hse));assert.deepEqual(safeNativeWorkspace(response,hse),{version:1,role:hse,views:[{key:'incidents',state:'ready',rows:[{title:'Example incident',detail:'Rig 09 · Closed',date:'2026-12-23'}]},{key:'certificates',state:'empty',rows:[]}]});
 assert.equal(safeNativeWorkspace(response,ops),null);assert.doesNotMatch(JSON.stringify(response),/employee|Never leak/);
});
test('native 001 stays disconnected without a curated project binding; valid binding reads Task by Project and Project by exact ID',async()=>{
 let count=0;const unconfigured=createHostingRigWorkspaceReader({...config,request:()=>{count++;throw Error();}});
 assert.deepEqual((await unconfigured(query(ops))).views.map(v=>v.state),['not_connected','not_connected']);assert.equal(count,0);
 const read=createHostingRigWorkspaceReader({...config,projectScope:JSON.stringify([{project:'PROJ-009',rig:'Rig 09'}]),request:u=>{
  const isTask=u.pathname.endsWith('/Task');const field=isTask?'project':'name';
  assert.deepEqual(JSON.parse(u.searchParams.get('filters')),[[field,'in',['PROJ-009']]]);
  if(isTask)return canned([{project:'PROJ-009',subject:'Fixture task',status:'Open',completed_by:'Do not return'}]);
  return canned([{name:'PROJ-009',project_name:'Fixture project',status:'Open'}]);
 }});
 assert.deepEqual((await read(query(ops))).views,[{key:'tasks',state:'ready',rows:[{title:'Fixture task',detail:'Rig 09 · Open'}]},{key:'projects',state:'ready',rows:[{title:'Fixture project',detail:'Rig 09 · Open'}]}]);
 const noParent=createHostingRigWorkspaceReader({...config,projectScope:JSON.stringify([{project:'PROJ-009',rig:'Rig 09'}]),request:u=>{assert.ok(u.pathname.endsWith('/Project'));return canned([]);}});
 assert.deepEqual((await noParent(query(ops))).views.map(v=>v.state),['unavailable','unavailable']);
});
test('a denied native request or a wrong rig never looks like empty; a missing transport credential is non-disclosing',async()=>{
 const read=createHostingRigWorkspaceReader({...config,request:u=>u.pathname.includes('Incident')?Response.json({}, {status:403}):canned([{rig:'Rig 13',certificate_kind:'Outside'}])});
 assert.deepEqual((await read(query(hse))).views.map(v=>v.state),['unavailable','unavailable']);
 const handle=createRigPrivateOriginHandler({broker:{readExact:read},origin,key});
 const req=(role,header)=>new Request(origin+'/v1/rig-identity',{method:'POST',headers:{...(header?{Authorization:`Bearer ${key}`}:{}) ,'Content-Type':'application/json'},body:JSON.stringify(query(role))});
 assert.equal((await handle(req(hse,false))).status,404);
 assert.equal((await handle(req('safety-officer',true))).status,404);
 const authorized=await handle(req(hse,true));assert.equal(authorized.status,200);assert.equal(authorized.headers.get('Cache-Control'),'private, no-store');
});
