import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHostingRigIdentityBroker} from './rig-hosting-exact-read.mjs';

test('Hosting Lab keeps the existing connector and performs only an exact approved Rig identity read',async()=>{
 const tenant='fixture-company',erpOrigin='https://fixture.invalid';
 const lookups=[],requests=[];
 const broker=createHostingRigIdentityBroker({tenant,erpOrigin,exactNames:['Fixture Rig 1','Fixture Rig 2'],
  getErpLink:async id=>{lookups.push(id);return {site_url:erpOrigin+'/',api_key:'fixture-key',api_secret:'fixture-secret'};},
  request:async(url,options)=>{requests.push({url,options});return Response.json({data:{doctype:'Rig',name:'Fixture Rig 1',rig_name:'Test rig',connector_secret:'not a projected field'}});}});
 const exact={tenant,point:'p01',doctype:'Rig',name:'Fixture Rig 1'};
 for(const q of [{...exact,tenant:'other-company'},{...exact,point:'p02'},{...exact,name:'Unapproved fixture'},{...exact,doctype:'Daily Report'},{...exact,method:'POST'}])assert.equal(await broker.readExact(q),null);
 assert.deepEqual(lookups,[]);assert.deepEqual(requests,[]);
 const row=await broker.readExact(exact);
 assert.ok(row);assert.equal(row.rig_name,'Test rig');assert.doesNotMatch(JSON.stringify(row),/connector_secret|fixture-secret|fixture-key/);
 assert.deepEqual(lookups,[tenant]);assert.equal(requests[0].url.href,erpOrigin+'/api/resource/Rig/Fixture%20Rig%201');assert.equal(requests[0].options.method,'GET');assert.equal(requests[0].options.redirect,'error');
 assert.equal(await broker.readExact({...exact,name:'Fixture Rig 2'}),null);
});
