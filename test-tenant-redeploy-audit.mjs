import assert from 'node:assert/strict';
import {test} from 'node:test';
import {validateStatelessRuntime} from './stateless-runtime.mjs';
import {auditTenantResourceSeparation} from './tenant-redeploy-audit.mjs';
const sites=['tenant-a','tenant-b'];
const manifest={version:1,tenants:sites.map((id,i)=>({id,secretRef:`BINDING_TEST_${i}`,exportRepos:[`example/repo-${i}`]}))};
const stores=(id,port)=>({host:`${id}.example.invalid`,user:'fixture',port,password:'fixture-only',ssl:true});
const inventory=id=>({tenant:id,erpSite:[`site-${id}`],mariaStores:[`maria-${id}`],supabaseProjects:[`pg-${id}`],redisInstances:[`redis-${id}`],githubRepositories:[`example/${id}`]});
const setup=id=>({tenant:id,stores:Object.fromEntries([1,2,3,4,5].map(n=>[n,stores(`${id}-${n}`,5432)])),
 maria:{fixture:{...stores(id,3306),database:id}},redisUrl:`rediss://redis-${id}.example.invalid`,siteUrl:null,
 erp:{site_url:`https://${id}.erp.invalid`,api_key:'fixture_key',api_secret:'fixture_secret'},access:[{role:'owner',sha256:'9'.repeat(64)}]});

test('two independent cold selections and repeat deployment use only their own remote bindings',()=>{
 const targets=[];
 for(const entry of [...manifest.tenants,...manifest.tenants]){
  const lookups=[];
  const process=validateStatelessRuntime(manifest,{tenant:entry.id,bridgeTenant:entry.id,secret: ref=>{lookups.push(ref);return JSON.stringify(setup(entry.id));}});
  assert.deepEqual(lookups,[entry.secretRef]);assert.deepEqual(Object.keys(process.registry.companies),[entry.id]);
  assert.deepEqual(Object.keys(process.pools.tenant_pools),[entry.id]);
  targets.push({maria:process.sources.fixture.host,redis:process.pools.pools.lab.redis_url,postgres:process.pools.pools.lab.stores[1].host,git:process.exports[0]});
 }
 assert.deepEqual(targets[0],targets[2]);assert.deepEqual(targets[1],targets[3]);
 for(const store of Object.keys(targets[0]))assert.notEqual(targets[0][store],targets[1][store]);
 const shared={...manifest,tenants:[manifest.tenants[0],{...manifest.tenants[1],exportRepos:['EXAMPLE/REPO-0']}]};
 assert.throws(()=>validateStatelessRuntime(shared,{tenant:sites[0],bridgeTenant:sites[0],secret:()=>JSON.stringify(setup(sites[0]))}),/no local fallback/);
});

test('sanitized provider audit requires all resources and exposes cross-company reuse',()=>{
 const [a,b]=sites.map(inventory);
 assert.equal(auditTenantResourceSeparation([a,b]).distinctResources,10);
 for(const store of ['erpSite','mariaStores','supabaseProjects','redisInstances','githubRepositories']){
  assert.throws(()=>auditTenantResourceSeparation([a,{...b,[store]:a[store]}]),/Cross-tenant resource reuse/);
  assert.throws(()=>auditTenantResourceSeparation([a,{...b,[store]:[]}]),/Missing provider evidence/);
 }
});
