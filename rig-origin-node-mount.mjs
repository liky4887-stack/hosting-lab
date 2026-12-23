// A single fail-closed Node mount. The front Worker never sees ERP credentials.
import { Readable } from 'node:stream';
import { createHostingRigIdentityBroker, validRigIdentityName } from './rig-hosting-exact-read.mjs';
import { createRigPrivateOriginHandler } from './rig-private-origin-http.mjs';
import { createHostingRigArchiveReader } from './rig-hosting-archive-read.mjs';
import { createHostingRigWorkspaceReader } from './rig-hosting-workspace-read.mjs';

// Fixed coarse labels only. Never record payloads, headers, or environment values.
const stages=['header_missing','key_rejected','key_accepted','scope_rejected','link_unavailable','link_origin_mismatch','erp_credential_invalid','erp_access_denied','erp_not_found','erp_non_success','erp_response_invalid','erp_request_failed','completed'];

export const rigIdentityPath = '/v1/rig-identity';

// Accept the existing JSON array or an explicit single-token URI format.
// The latter survives launchers that interpret quotes or spaces in values.
function parseAllowlist(value) {
  if(value.startsWith('uri:'))return value.slice(4).split(',').map(item=>{
    if(!/^[A-Za-z0-9._%~-]+$/.test(item))throw Error();
    const name=decodeURIComponent(item);
    if(encodeURIComponent(name)!==item)throw Error();
    return name;
  });
  return JSON.parse(value);
}
const deny = res => { res.writeHead(404, {'content-type':'application/json; charset=utf-8','cache-control':'private, no-store'}); res.end('{"error":"not_found"}'); };

export function createRigProtectedNodeMount({env, publicOrigin, getErpLink, request} = {}) {
  let handler, fixed;
  let config='disabled';
  const counts=Object.fromEntries(stages.map(stage=>[stage,0]));
  const mark=stage=>{if(Object.hasOwn(counts,stage)&&counts[stage]<Number.MAX_SAFE_INTEGER)counts[stage]++;};
  try {
    if (env?.RIG_PRIVATE_ORIGIN_ENABLE !== '1') throw Error();
    config='public_origin_invalid';
    fixed = new URL(publicOrigin);
    // Allow the conventional slash serialization, never a path, credentials,
    // query, fragment, or an alternative normalization of the host.
    if(fixed.protocol!=='https:'||(publicOrigin!==fixed.origin&&publicOrigin!==fixed.origin+'/'))throw Error();
    config='allowlist_missing';
    const raw=env.RIG_PRIVATE_RIG_NAMES;
    if(typeof raw!=='string'||!raw)throw Error();
    config='allowlist_invalid';
    const list=parseAllowlist(raw);
    if(!Array.isArray(list)||![3,12].includes(list.length)||!list.every(validRigIdentityName)||new Set(list).size!==list.length)throw Error();
    config='erp_settings_invalid';
    const broker = createHostingRigIdentityBroker({tenant:env.RIG_PRIVATE_TENANT,erpOrigin:env.RIG_PRIVATE_ERP_ORIGIN,exactNames:list,getErpLink,request,mark});
    config='transport_key_or_origin_invalid';
    let archive=null;
    if(env.RIG_PRIVATE_ARCHIVE_ENABLE==='1'){
      try{archive=createHostingRigArchiveReader({tenant:env.RIG_PRIVATE_TENANT,erpOrigin:env.RIG_PRIVATE_ERP_ORIGIN,exactNames:list,getErpLink,request,mark});}catch{/* Preserve the existing identity read when archive configuration fails. */}
    }
    let workspaces=null;
    if(env.RIG_PRIVATE_WORKSPACES_ENABLE==='1'){
      try{workspaces=createHostingRigWorkspaceReader({tenant:env.RIG_PRIVATE_TENANT,erpOrigin:env.RIG_PRIVATE_ERP_ORIGIN,exactNames:list,projectScope:env.RIG_PRIVATE_PROJECT_SCOPE_JSON,getErpLink,request});}catch{/* An unwired role source does not disable identity or archive. */}
    }
    const scopedBroker=Object.freeze({readExact:q=>q?.point==='archive-v1'&&archive?archive(q):q?.point==='workspace-v1'&&workspaces?workspaces(q):broker.readExact(q)});
    handler = createRigPrivateOriginHandler({broker:scopedBroker,key:env.RIG_PRIVATE_ORIGIN_KEY,origin:fixed,mark});
    config='ready';
  } catch { handler = null; }
  let active = 0;
  async function rigOrigin(req,res) {
    if (!handler || req.url !== rigIdentityPath || req.method !== 'POST' || req.headers.origin !== undefined || active >= 4) return deny(res);
    const auth = req.headers.authorization;
    const ct = req.headers['content-type'];
    if (typeof auth !== 'string') { mark('header_missing'); return deny(res); }
    if (typeof ct !== 'string') return deny(res);
    if (req.headers['content-length'] !== undefined && (!/^\d+$/.test(req.headers['content-length']) || Number(req.headers['content-length']) > 1024)) return deny(res);
    active++;
    try {
      const body = Readable.toWeb(req);
      const response = await handler(new Request(new URL(rigIdentityPath,fixed),{method:'POST',headers:{authorization:auth,'content-type':ct},body,duplex:'half'}));
      const payload = await response.text();
      if (res.destroyed) return;
      res.writeHead(response.status, {'content-type':'application/json; charset=utf-8','cache-control':'private, no-store'});
      res.end(payload);
    } catch { if (!res.destroyed && !res.headersSent) deny(res); }
    finally { active--; }
  }
  Object.defineProperty(rigOrigin,'diagnostics',{value:()=>({schema:2,config,counts:{...counts}})});
  return rigOrigin;
}
