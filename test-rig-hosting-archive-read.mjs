import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {createHostingRigArchiveReader} from './rig-hosting-archive-read.mjs';
import {createRigProtectedNodeMount,rigIdentityPath} from './rig-origin-node-mount.mjs';
const tenant='fixture-tenant',erpOrigin='https://erp.fixture.invalid',key='x'.repeat(43),exactNames=['Rig 06','Rig 09','Rig 11'];
const link={site_url:erpOrigin,api_key:'fixture-api-key',api_secret:'fixture-api-secret'};
const q={tenant,point:'archive-v1',doctype:'Rig Archive',name:'Rig 06'};
const doc={rig:'Rig 06',title:'Rig 06 PMS checklist | Fixture compressor | 2026-01-24',doc_kind:'Inspection report',revision:'Not stated in source',document_file:'/private/files/rig-06-'+'a'.repeat(18)+'.docx',owner:'not projected'};
const repair={rig:'Rig 06',equipment:'Fixture engine',repair_date:'2025-01-17',repair_note:'Internal content; Archive SHA-256 '+'b'.repeat(64)+'; historical event 2025-01-17.',cost:123};
const projected={version:1,rig:'Rig 06',rows:[{kind:'pms',rig:'Rig 06',title:'Fixture compressor',date:'2026-01-24'},{kind:'repair',rig:'Rig 06',title:'Fixture engine',date:'2025-01-17'}]};
function fixture(seen,fail=false){return {tenant,erpOrigin,exactNames,getErpLink:async t=>{assert.equal(t,tenant);return link;},request:async (u,opt)=>{
 assert.equal(u.origin,erpOrigin);assert.equal(opt.method,'GET');assert.equal(opt.redirect,'error');assert.equal(opt.headers.Authorization,'token '+link.api_key+':'+link.api_secret);
 if(u.pathname==='/api/resource/Rig/Rig%2006')return Response.json({data:{name:'Rig 06',rig_name:'Rig 06',doctype:'Rig'}});
 const filters=JSON.parse(u.searchParams.get('filters')); assert.deepEqual(filters[0],['rig','=','Rig 06']); assert.equal(u.searchParams.get('limit_page_length'),'8'); const fields=JSON.parse(u.searchParams.get('fields'));assert(!fields.includes('owner')&&!fields.includes('repair_cost')&&!fields.includes('downtime_hours'));seen.push(u.pathname);
 if(u.pathname==='/api/resource/Controlled%20Document')return Response.json({data:[doc,{...doc,rig:'Rig 07'},{...doc,document_file:'/wrong.docx'},{...doc,title:'Rig 06 PMS checklist | Another tool | 2026-02-31'}]});
 if(u.pathname==='/api/resource/Repair%20Log')return fail?new Response('Fixture overload',{status:502}):Response.json({data:[repair,{...repair,repair_note:'Unrelated repair'}, {...repair,rig:'Rig 07'}]});
 throw Error('Unexpected native path');
 }};}
test('archive is exact by tenant and rig, clips to curated imported business rows and returns no native attachment or notes',async()=>{
 const seen=[],read=createHostingRigArchiveReader(fixture(seen));
 for(const denied of [{...q,tenant:'other'},{...q,name:'Rig 07'},{...q,name:'Rig 06&rig=Rig 07'},{...q,doctype:'User'},{...q,filters:[]}])assert.equal(await read(denied),null);
 assert.deepEqual(seen,[]);assert.deepEqual(await read(q),projected);assert.equal(seen.length,2);
 assert.equal(await createHostingRigArchiveReader(fixture([],true))(q),null);
});
test('private Node mount requires the existing private binding and a separate archive enable flag, leaving identity available',async()=>{
 const config={RIG_PRIVATE_ORIGIN_ENABLE:'1',RIG_PRIVATE_RIG_NAMES:JSON.stringify(exactNames),RIG_PRIVATE_TENANT:tenant,RIG_PRIVATE_ERP_ORIGIN:erpOrigin,RIG_PRIVATE_ORIGIN_KEY:key};
 const seen=[],{getErpLink,request}=fixture(seen);
 const mount=mode=>createRigProtectedNodeMount({env:{...config,RIG_PRIVATE_ARCHIVE_ENABLE:mode},publicOrigin:'https://origin.fixture.invalid',getErpLink,request});
 const enabled=mount('1'),disabled=mount('0');const server=http.createServer((req,res)=>(req.headers['x-test-disabled']?disabled:enabled)(req,res));
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const send=(body,options={})=>fetch('http://127.0.0.1:'+server.address().port+rigIdentityPath,{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+key,...options},body:JSON.stringify(body)});
 try{
  assert.equal((await send(q,{'x-test-disabled':'1'})).status,404);assert.equal((await send(q,{Authorization:'Bearer incorrect'})).status,404);assert.equal((await send(q,{Origin:'https://public.fixture.invalid'})).status,404);assert.deepEqual(seen,[]);
  assert.deepEqual(await (await send(q)).json(),projected);
  assert.deepEqual(await (await send({tenant,point:'p01',doctype:'Rig',name:'Rig 06'})).json(),{name:'Rig 06',rig_name:'Rig 06',doctype:'Rig'});
 }finally{server.closeAllConnections();server.close();}
});
