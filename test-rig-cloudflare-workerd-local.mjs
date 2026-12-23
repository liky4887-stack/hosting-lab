import {test} from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,writeFile,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {execFileSync} from 'node:child_process';import {resolve} from 'node:path';
const optional=process.env.RIG_LOCAL_MINIFLARE_ENTRY,build=process.env.RIG_LOCAL_ESBUILD,frontend=process.env.RIG_LOCAL_WORKER_ENTRY;
const tenant='fixture-company',owner='fixture-admin',role='superintendent',value='FixtureAlphaCode12345678',manager='FixtureManager1234567890',director='FixtureDirector123456789',officer='FixtureOfficer1234567890',mechanical='FixtureMechanic123456789',proof='01234567890123456789012345',disableProof='01234567890123456789012346';
const slot=1,point='p01',name='Fixture Rig 1',backend='https://host-fixture.invalid',transportKey='fixture_'.repeat(7);
const plan={tenant,manifest:{slots:Array.from({length:12},(_,i)=>i+1===slot?{slot,status:'linked',rig:name,points:[point],records:{}}:{slot:i+1,status:'pending_real'}),members:[{identity:role,viewOnly:true,grants:[{slot,points:[point],writePoints:[],artwork:null,items:[{point,name,view:true,edit:false}]}]}],artwork:{}},profiles:[{identity:role,role,assignedSlots:[]}],classifications:[{slot,point,name,domain:'rig-identity'}]};
test('local workerd: named ingress, SQLite auth storage, first-use issued code, role disable', {skip:!optional||!build||!frontend,timeout:28000},async()=>{
 const {Miniflare,convertV4MiniflareOptions}=await import(optional),tmp=await mkdtemp(join(tmpdir(),'rig-cf-fixture-'));let mf;
 try{
  const bundle=(source,id)=>{const dest=join(tmp,`${id}.mjs`);execFileSync(build,[source,'--bundle','--platform=node','--format=esm','--external:cloudflare:workers',`--outfile=${dest}`],{stdio:'pipe'});return dest;};
  const component='deploy/rig-private-cloudflare/';const fixtures=join(tmp,'fixtures.mjs');
  await writeFile(fixtures,`import {WorkerEntrypoint} from 'cloudflare:workers';
    export class FixtureConfig extends WorkerEntrypoint {get(){return ${JSON.stringify(JSON.stringify(plan))}}}
    export class FixtureKey extends WorkerEntrypoint {get(){return 'FixtureSeed12345'.repeat(4)}}
    export class Limiter extends WorkerEntrypoint {limit(){return {success:true}}}
    export class FixtureControl extends WorkerEntrypoint {verifyRigOwnerDeployment(ref){return ref===${JSON.stringify(proof)}?{verified:true,tenant:'${tenant}',principal:'${owner}',purpose:'rig-initial-enrollment'}:ref===${JSON.stringify(disableProof)}?{verified:true,tenant:'${tenant}',principal:'${owner}',purpose:'rig-disable-enrollment',role:'${role}'}:null}}
    export default {fetch(){return new Response(null,{status:404})}};
  `);
  const harness=join(tmp,'owner-harness.mjs');await writeFile(harness,`export default {async fetch(r,env){const url=new URL(r.url);const out=url.pathname==='/apply'?await env.ADMIN.apply(url.searchParams.get('ref')):await env.ADMIN.disable(url.searchParams.get('ref'),'${role}');return Response.json(out)}}`);
  const roleHarness=join(tmp,'role-harness.mjs');await writeFile(roleHarness,`export default {fetch(r,env){return env.RECEIVER.fetch(new Request('https://rig-panels.internal/v1/slots',{headers:{Cookie:r.headers.get('Cookie')||''}}));}}`);
  const backendInput=join(tmp,'backend-input.mjs');await writeFile(backendInput,`import {createRigPrivateOriginHandler} from ${JSON.stringify(resolve('rig-private-origin-http.mjs'))};import {createHostingRigIdentityBroker} from ${JSON.stringify(resolve('rig-hosting-exact-read.mjs'))};import {createHostingRigWorkspaceReader} from ${JSON.stringify(resolve('rig-hosting-workspace-read.mjs'))};
    const tenant=${JSON.stringify(tenant)},erpOrigin='https://erp-fixture.invalid',name=${JSON.stringify(name)},getErpLink=()=>({site_url:erpOrigin,api_key:'fixture-erp-key',api_secret:'fixture-erp-secret'});
    const broker=createHostingRigIdentityBroker({tenant,erpOrigin,exactNames:[name],getErpLink,request:()=>Response.json({data:{doctype:'Rig',name,rig_name:'Fixture Rig only',hidden:'No leak'}})});
    const reader=createHostingRigWorkspaceReader({tenant,erpOrigin,getErpLink,exactNames:Array.from({length:12},(_,i)=>'Rig '+String(i+1).padStart(2,'0')),projectScope:JSON.stringify([{project:'PROJ-FIXTURE',rig:'Rig 03'}]),request:u=>Response.json({data:u.pathname.endsWith('/Task')?[{subject:'Fixture operational task',status:'Open',project:'PROJ-FIXTURE',completed_by:'No leak'}]:u.pathname.endsWith('/Project')?[{name:'PROJ-FIXTURE',project_name:'Fixture operational project',status:'Open'}]:[]})});
    export default {fetch:createRigPrivateOriginHandler({broker:{readExact:q=>q?.point==='workspace-v1'?reader(q):broker.readExact(q)},origin:${JSON.stringify(backend)},key:${JSON.stringify(transportKey)}})};
  `);
  const frontPath=join(tmp,'front-input.mjs');await writeFile(frontPath,`import {records} from ${JSON.stringify(frontend)}; export default {fetch:records};`);
  const worker=(name,scriptPath,extra={})=>({name,scriptPath,modulesRoot:tmp,modules:true,compatibilityDate:'2026-12-17',compatibilityFlags:['nodejs_compat','fetch_redirect_error'],...extra});
  const b=(name,entrypoint)=>({name,entrypoint});const fx=entrypoint=>b('fixtures',entrypoint),privateBinding={RIG_PRIVATE_ROLE_CONFIG:fx('FixtureConfig'),RIG_REGISTRY_INDEX_SEED:fx('FixtureKey')};
  mf=new Miniflare(convertV4MiniflareOptions({workers:[
   worker('front',bundle(frontPath,'front'),{bindings:{RIG_APP_CODE_GATE:'1'},serviceBindings:{RIG_SCOPED_PANELS:b('receiver','RigPrivateStaffReceiver'),RIG_RECORDS_RATE:fx('Limiter')}}),
   worker('fixtures',fixtures),
   worker('backend',bundle(backendInput,'backend')),
   worker('connector',bundle(component+'native-connector.mjs','connector'),{bindings:{RIG_PRIVATE_BACKEND_ORIGIN:backend,RIG_PRIVATE_ORIGIN_KEY:transportKey,RIG_REGISTRY_TENANT:tenant,RIG_NATIVE_WORKSPACES_ENABLE:'1'},serviceBindings:{RIG_ORIGIN_TRANSPORT:'backend'}}),
   worker('registry',bundle(component+'registry-worker.mjs','registry'),{bindings:{RIG_REGISTRY_TENANT:tenant},durableObjects:{RIG_AUTH_SQLITE:{className:'RigAuthSqliteObject',useSQLite:true}}}),
   worker('receiver',bundle(component+'receiver.mjs','receiver'),{bindings:{RIG_EMPLOYEE_CODE_002:value,RIG_ISSUED_002_FIRST_USE:'1',RIG_EMPLOYEE_CODE_001:manager,RIG_ISSUED_001_FIRST_USE:'1',RIG_EMPLOYEE_CODE_003:director,RIG_EMPLOYEE_CODE_004:officer,RIG_EMPLOYEE_CODE_005:mechanical,RIG_ISSUED_ROLE_FIRST_USE:'003,004',RIG_NATIVE_WORKSPACES_ENABLE:'1'},serviceBindings:{...privateBinding,RIG_NATIVE_EXACT_CONNECTOR:b('connector','RigNativeIdentityConnector'),RIG_EMPLOYEE_RUNTIME:b('registry','RigAuthRuntime'),RIG_PRIVATE_002_ENROLLMENT:b('registry','RigAuthEnrollment'),RIG_PRIVATE_001_ENROLLMENT:b('registry','RigAuthIssued001Enrollment'),RIG_PRIVATE_ISSUED_ROLE_ENROLLMENT:b('registry','RigAuthIssuedRoleEnrollment')}}),
   worker('role-harness',roleHarness,{serviceBindings:{RECEIVER:b('receiver','RigPrivateStaffReceiver')}}),
   worker('owner',bundle(component+'owner-provisioning.mjs','owner'),{bindings:{RIG_PINNED_OWNER:owner,RIG_EMPLOYEE_CODE_002:value},serviceBindings:{...privateBinding,RIG_OWNER_CONTROL_PLANE:fx('FixtureControl'),RIG_EMPLOYEE_ENROLLMENT:b('registry','RigAuthEnrollment')}}),
   worker('owner-harness',harness,{serviceBindings:{ADMIN:b('owner','RigPrivateOwnerProvisioning')}}),
  ]}));
  for(const target of ['registry','receiver','owner','connector'])assert.equal((await (await mf.getWorker(target)).fetch('http://fixture.invalid/v1/slots')).status,404,target);
  const admin=await mf.getWorker('owner-harness');
  const doApply=async (path,ref)=>await (await admin.fetch(`http://fixture.invalid/${path}?ref=${ref}`)).json();
  assert.equal((await doApply('apply','00000000000000000000000000')).status,'not_authorized');

  const base='https://rig.faiad-bergen.workers.dev';
  const call=(suffix='',cookie,body)=>mf.dispatchFetch(base+'/api/rig-records'+suffix,{method:body?'POST':'GET',headers:{...(cookie?{Cookie:cookie}:{}),...(body?{Origin:base,'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal((await call()).status,401);
  assert.equal((await call('/session',null,{password:'FixtureWrongCode12345678'})).status,401);
  const access=await call('/session',null,{password:value});assert.equal(access.status,200,await access.clone().text());assert.deepEqual(await access.json(),{refresh:true});
  const cookie=access.headers.get('Set-Cookie').split(';')[0];const view=await call('',cookie);assert.equal(view.status,200);assert.deepEqual((await view.json()).slots,[1]);
  const panel=await call('/slots/1/panels/p01',cookie);assert.equal(panel.status,200,await panel.clone().text());const projected=await panel.json();assert.match(JSON.stringify(projected),/Fixture Rig only/);assert.doesNotMatch(JSON.stringify(projected),/No leak/);
  const resetRole=await (await mf.getWorker('role-harness')).fetch('http://fixture.invalid');assert.equal(resetRole.status,401);
  const work=await call('/session',null,{password:manager});assert.equal(work.status,200,await work.clone().text());
  const managerCookie=work.headers.get('Set-Cookie').split(';')[0];
  const roleView=await (await mf.getWorker('role-harness')).fetch('http://fixture.invalid',{headers:{Cookie:managerCookie}});
  assert.equal(roleView.status,200);const body=await roleView.json();assert.deepEqual(body.slots,[]);
  assert.deepEqual(body.workspace,{version:1,role:'operation-manager',views:[{key:'tasks',state:'ready',rows:[{title:'Fixture operational task',detail:'Rig 03 · Open'}]},{key:'projects',state:'ready',rows:[{title:'Fixture operational project',detail:'Rig 03 · Open'}]}]});
  assert.equal((await call('/slots/1/panels/p01',managerCookie)).status,404);
  const existingAgain=await call('',cookie);assert.equal(existingAgain.status,200);assert.deepEqual((await existingAgain.json()).slots,[1]);
  for(const [issued,expected,state] of [[director,'safety-director','empty'],[officer,'safety-officer','unassigned']]){
   const activated=await call('/session',null,{password:issued});assert.equal(activated.status,200,await activated.clone().text());
   const issuedCookie=activated.headers.get('Set-Cookie').split(';')[0];
   const r=await (await mf.getWorker('role-harness')).fetch('http://fixture.invalid',{headers:{Cookie:issuedCookie}});
   assert.equal(r.status,200);const ws=await r.json();assert.deepEqual(ws.slots,[]);
   assert.deepEqual(ws.workspace,{version:1,role:expected,views:['incidents','certificates'].map(key=>({key,state,rows:[]}))});
   assert.equal((await call('/slots/1/panels/p01',issuedCookie)).status,404);
  }
  assert.equal((await call('/session',null,{password:mechanical})).status,401);
  assert.equal((await doApply('disable',disableProof)).status,'disabled');assert.equal((await call('',cookie)).status,401);
  assert.equal((await call('/session',null,{password:value})).status,401);
 }finally{if(mf)await mf.dispose();await rm(tmp,{recursive:true,force:true});}
});
