// A single fail-closed Node mount. The front Worker never sees ERP credentials.
import { Readable } from 'node:stream';
import { createHostingRigIdentityBroker } from './rig-hosting-exact-read.mjs';
import { createRigPrivateOriginHandler } from './rig-private-origin-http.mjs';

// Fixed coarse labels only. Never record payloads, headers, or environment values.
const stages=['header_missing','key_rejected','key_accepted','scope_rejected','link_unavailable','link_origin_mismatch','erp_credential_invalid','erp_access_denied','erp_not_found','erp_non_success','erp_response_invalid','erp_request_failed','completed'];

export const rigIdentityPath = '/v1/rig-identity';
const deny = res => { res.writeHead(404, {'content-type':'application/json; charset=utf-8','cache-control':'private, no-store'}); res.end('{"error":"not_found"}'); };

export function createRigProtectedNodeMount({env, publicOrigin, getErpLink, request} = {}) {
  let handler, fixed;
  let config='disabled';
  const counts=Object.fromEntries(stages.map(stage=>[stage,0]));
  const mark=stage=>{if(Object.hasOwn(counts,stage)&&counts[stage]<Number.MAX_SAFE_INTEGER)counts[stage]++;};
  try {
    if (env?.RIG_PRIVATE_ORIGIN_ENABLE !== '1') throw Error();
    config='origin_or_scope_invalid';
    fixed = new URL(publicOrigin);
    const list = JSON.parse(env.RIG_PRIVATE_RIG_NAMES);
    if (!Array.isArray(list) || list.length !== 3 || fixed.origin !== publicOrigin) throw Error();
    config='erp_settings_invalid';
    const broker = createHostingRigIdentityBroker({tenant:env.RIG_PRIVATE_TENANT,erpOrigin:env.RIG_PRIVATE_ERP_ORIGIN,exactNames:list,getErpLink,request,mark});
    config='transport_key_or_origin_invalid';
    handler = createRigPrivateOriginHandler({broker,key:env.RIG_PRIVATE_ORIGIN_KEY,origin:fixed,mark});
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
  Object.defineProperty(rigOrigin,'diagnostics',{value:()=>({schema:1,config,counts:{...counts}})});
  return rigOrigin;
}
