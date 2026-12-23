// A single fail-closed Node mount. The front Worker never sees ERP credentials.
import { Readable } from 'node:stream';
import { createHostingRigIdentityBroker } from './rig-hosting-exact-read.mjs';
import { createRigPrivateOriginHandler } from './rig-private-origin-http.mjs';

export const rigIdentityPath = '/v1/rig-identity';
const deny = res => { res.writeHead(404, {'content-type':'application/json; charset=utf-8','cache-control':'private, no-store'}); res.end('{"error":"not_found"}'); };

export function createRigProtectedNodeMount({env, publicOrigin, getErpLink, request} = {}) {
  let handler, fixed;
  try {
    if (env?.RIG_PRIVATE_ORIGIN_ENABLE !== '1') throw Error();
    fixed = new URL(publicOrigin);
    const list = JSON.parse(env.RIG_PRIVATE_RIG_NAMES);
    if (!Array.isArray(list) || list.length !== 3 || fixed.origin !== publicOrigin) throw Error();
    const broker = createHostingRigIdentityBroker({tenant:env.RIG_PRIVATE_TENANT,erpOrigin:env.RIG_PRIVATE_ERP_ORIGIN,exactNames:list,getErpLink,request});
    handler = createRigPrivateOriginHandler({broker,key:env.RIG_PRIVATE_ORIGIN_KEY,origin:fixed});
  } catch { handler = null; }
  let active = 0;
  return async function rigOrigin(req,res) {
    if (!handler || req.url !== rigIdentityPath || req.method !== 'POST' || req.headers.origin !== undefined || active >= 4) return deny(res);
    const auth = req.headers.authorization;
    const ct = req.headers['content-type'];
    if (typeof auth !== 'string' || typeof ct !== 'string') return deny(res);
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
  };
}
