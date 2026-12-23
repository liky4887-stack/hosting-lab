import {createHash} from 'node:crypto';
// Expected binding schema only. No applications or resources are provisioned here.
export function privateRoleConfig(env) {
 const readable=value=>typeof value==='string'||typeof value?.get==='function';
 const deployed=env.RIG_REGISTRY_INDEX_KEY, seed=env.RIG_REGISTRY_INDEX_SEED;
 if(deployed!==undefined&&seed!==undefined)throw Error('Private Rig key is ambiguous.');
 if(!readable(env.RIG_PRIVATE_ROLE_CONFIG)||!readable(deployed??seed))throw Error('Private Rig service is not configured.');
 const read=value=>typeof value==='string'?value:value.get();
 return Promise.all([read(env.RIG_PRIVATE_ROLE_CONFIG),read(deployed??seed)]).then(([raw,key])=>{
  if(typeof raw!=='string'||raw.length>250000||typeof key!=='string'||!(deployed!==undefined?/^[a-f0-9]{64}$/.test(key):/^[A-Za-z0-9]{64}$/.test(key)))throw new Error('Private Rig service is not configured.');
  const cfg=JSON.parse(raw);if(!cfg||Object.getPrototypeOf(cfg)!==Object.prototype||Object.keys(cfg).length!==4||!['tenant','manifest','profiles','classifications'].every(x=>Object.hasOwn(cfg,x)))throw new Error('Private Rig service is not configured.');
  return {...cfg,indexKey:deployed!==undefined?Buffer.from(key,'hex'):createHash('sha256').update(JSON.stringify(['rig-registry-index-seed/v1',key])).digest()};
 });
}
export function withDatabase(Client,binding,run){
 if(typeof binding?.connectionString!=='string'||!binding.connectionString.startsWith('postgres://'))throw new Error('Private Rig registry is not configured.');
 const client=new Client({connectionString:binding.connectionString,connectionTimeoutMillis:4000,statement_timeout:4000,query_timeout:4500});
 return (async()=>{try{await client.connect();return await run(client);}finally{await client.end().catch(()=>{});}})();
}
export const unavailable=()=>Response.json({error:'unavailable'},{status:503,headers:{'cache-control':'private, no-store'}});
export const notFound=()=>new Response('Not found',{status:404,headers:{'cache-control':'private, no-store'}});
