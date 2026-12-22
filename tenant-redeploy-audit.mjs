// Takes sanitized provider resource IDs collected by an independently authorized
// auditor. It never reads secrets, connects to providers, or provisions anything.
const providerKinds = ['erpSite','mariaStores','supabaseProjects','redisInstances','githubRepositories'];
export function auditTenantResourceSeparation(entries) {
 if(!Array.isArray(entries)||entries.length<2)throw new Error('At least two verified tenant inventories are required.');
 const tenants=new Set(), owners=new Map();
 for(const entry of entries){
  const tenant=entry?.tenant;
  if(typeof tenant!=='string'||!/^[a-z][a-z0-9-]{1,39}$/.test(tenant)||tenants.has(tenant))throw new Error('Missing or repeated tenant inventory.');
  tenants.add(tenant);
  for(const kind of providerKinds){
   const resources=entry[kind];
   if(!Array.isArray(resources)||!resources.length||(kind==='erpSite'&&resources.length!==1))throw new Error('Missing provider evidence: '+kind);
   for(const resource of resources){
    if(typeof resource!=='string'||!/^[A-Za-z0-9._:/-]{3,160}$/.test(resource))throw new Error('Expected a nonsecret stable provider resource ID.');
    const key=`${kind}:${resource.toLowerCase()}`;
    if(owners.has(key)&&owners.get(key)!==tenant)throw new Error('Cross-tenant resource reuse: '+kind);
    owners.set(key,tenant);
   }
  }
 }
 return {tenants:[...tenants].sort(),resourceKinds:[...providerKinds],distinctResources:owners.size};
}
