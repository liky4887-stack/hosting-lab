import fs from 'node:fs/promises';
import path from 'node:path';
import { addSources, healthSnapshot, listSourceIds } from './mariadb-sources.mjs';
import { createApiKey, listApiKeys, revokeApiKey } from './api-keys.mjs';

function scopeHas(ctx, req) {
  if (ctx?.owner) return true;
  if (!ctx?.apiKey) return false;
  const sc = ctx.apiKey.scopes || [];
  if (sc.includes('admin')) return true;
  if (req === 'write') return sc.includes('write');
  return sc.includes('read') || sc.includes('write');
}
import { ringInfo, unifiedPut, unifiedGet, unifiedList, unifiedDelete, unifiedStats, botStatus, botTick, startBot, stopBot } from './mariadb-bot.mjs';
import { stateEnabled, stateLoad, stateSave } from './state-store.mjs';
import { getErpLink } from './erp.mjs';
import { buildCompanyCsv, pushCompanyCsvToGitHub } from './company-export.mjs';
import { syncRigPlatform, rigStatus } from './rig-platform.mjs';
import { statelessRuntime } from './stateless-runtime.mjs';

function json(res, code, obj) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); return true; }
function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 10 * 1024 * 1024) { req.destroy(); reject(new Error('body too large')); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
const DEFAULT_TENANT = () => process.env.BRIDGE_TENANT || 'fiaid';

async function readRegistrySafe() {
  const strict = statelessRuntime();
  if (strict) return strict.registry;
  if (stateEnabled()) { const d = await stateLoad('registry'); return d && d.companies ? d : { companies: {} }; }
  try { const dir = process.env.LAB_DATA_DIR || path.join(process.cwd(), 'data'); const j = JSON.parse(await fs.readFile(path.join(dir, 'registry.json'), 'utf8')); return j && j.companies ? j : { companies: {} }; } catch { return { companies: {} }; }
}
async function writeRegistrySafe(reg) {
  if (statelessRuntime()) throw new Error('Stateless registry is read-only.');
  if (stateEnabled()) { await stateSave('registry', reg); return; }
  const dir = process.env.LAB_DATA_DIR || path.join(process.cwd(), 'data');
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, 'registry.json'), JSON.stringify(reg, null, 2));
}

export async function handleBotRoutes(req, res, url, ctx) {
  const p = url.pathname;

  if (p === '/api/bridge/unified/ring' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, ringInfo());
  }
  if (p === '/api/bridge/unified/stats' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, await unifiedStats());
  }
  if (p === '/api/bridge/unified/put' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
    const collection = String(body.collection || '').trim();
    if (!/^[a-zA-Z0-9_]{1,120}$/.test(collection)) return json(res, 400, { error: 'bad collection' });
    const doc = body.doc && typeof body.doc === 'object' ? body.doc : null;
    if (!doc) return json(res, 400, { error: 'doc required' });
    const tenant = String(body.tenant || url.searchParams.get('tenant') || DEFAULT_TENANT());
    try { return json(res, 200, await unifiedPut(collection, doc, { tenant, mirrorToSupabase: body.mirror !== false })); }
    catch (e) { return json(res, 500, { error: String(e.message || e).slice(0, 200) }); }
  }
  if (p === '/api/bridge/unified/get' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const collection = url.searchParams.get('collection') || '';
    const id = url.searchParams.get('id') || '';
    const tenant = String(url.searchParams.get('tenant') || DEFAULT_TENANT());
    if (!collection || !id) return json(res, 400, { error: 'collection+id required' });
    const r = await unifiedGet(collection, id, { tenant });
    if (!r) return json(res, 404, { error: 'not found' });
    return json(res, 200, r);
  }
  if (p === '/api/bridge/unified/list' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const collection = url.searchParams.get('collection') || '';
    if (!collection) return json(res, 400, { error: 'collection required' });
    const tenant = String(url.searchParams.get('tenant') || DEFAULT_TENANT());
    const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit') || 200)));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    return json(res, 200, await unifiedList(collection, { tenant, limit, offset }));
  }
  if (p === '/api/bridge/unified/delete' && (req.method === 'DELETE' || req.method === 'POST')) {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const collection = url.searchParams.get('collection') || '';
    const id = url.searchParams.get('id') || '';
    const tenant = String(url.searchParams.get('tenant') || DEFAULT_TENANT());
    if (!collection || !id) return json(res, 400, { error: 'collection+id required' });
    return json(res, 200, await unifiedDelete(collection, id, { tenant }));
  }

  if (p === '/api/bridge/company/storage' && req.method === 'POST') {
    if (statelessRuntime()) return json(res, 409, { error: 'deployment bindings are read-only' });
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
    const cid = String(body.cid || '').trim().toLowerCase();
    const storage = body.storage === 'mariadb' ? 'mariadb' : 'supabase';
    if (!/^[a-z][a-z0-9-]{1,30}$/.test(cid)) return json(res, 400, { error: 'bad cid' });
    const reg = await readRegistrySafe();
    const existing = reg.companies[cid] || { id: cid, name: cid, siteTitle: '', createdAt: new Date().toISOString(), provisionedAt: null };
    reg.companies[cid] = { ...existing, storage };
    await writeRegistrySafe(reg);
    return json(res, 200, { ok: true, company: reg.companies[cid] });
  }

  if (p === '/api/bridge/rig/sync' && req.method === 'POST') {
    if (!scopeHas(ctx, 'write')) return json(res, 401, { error: 'unauthorized' });
    if (ctx.apiKey && url.searchParams.get('cid') && url.searchParams.get('cid') !== ctx.apiKey.cid) { return json(res, 403, { error: 'cid mismatch' }); }
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch {}
    const cid = String(body.cid || url.searchParams.get('cid') || DEFAULT_TENANT());
    const link = await getErpLink(cid);
    if (!link) return json(res, 400, { error: 'erp_link not configured for ' + cid });
    try {
      const result = await syncRigPlatform(cid, link, { useMariaDb: body.useMariaDb !== false });
      return json(res, 200, result);
    } catch (e) { return json(res, 500, { error: String(e.message || e).slice(0, 200) }); }
  }
  if (p === '/api/bridge/rig/status' && req.method === 'GET') {
    if (!scopeHas(ctx, 'read')) return json(res, 401, { error: 'unauthorized' });
    if (ctx.apiKey && url.searchParams.get('cid') && url.searchParams.get('cid') !== ctx.apiKey.cid) { return json(res, 403, { error: 'cid mismatch' }); }
    const cid = String(url.searchParams.get('cid') || DEFAULT_TENANT());
    return json(res, 200, await rigStatus(cid));
  }

  if (p === '/api/bridge/bot/status' && req.method === 'GET') { if (!scopeHas(ctx, 'read')) return json(res, 401, { error: 'unauthorized' }); return json(res, 200, botStatus()); }
  if (p === '/api/bridge/bot/tick' && req.method === 'POST') { if (!scopeHas(ctx, 'write')) return json(res, 401, { error: 'unauthorized' }); return json(res, 200, await botTick()); }
  if (p === '/api/bridge/bot/start' && req.method === 'POST') { if (!scopeHas(ctx, 'write')) return json(res, 401, { error: 'unauthorized' }); return json(res, 200, startBot()); }
  if (p === '/api/bridge/bot/stop' && req.method === 'POST') { if (!scopeHas(ctx, 'write')) return json(res, 401, { error: 'unauthorized' }); return json(res, 200, stopBot()); }

  if (p === '/api/bridge/mariadb/health' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, { health: healthSnapshot(), sources: listSourceIds() });
  }

  if (p === '/api/bridge/apikeys' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'owner session required' });
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
    const cid = String(body.cid || '').trim().toLowerCase();
    const label = String(body.label || 'unnamed');
    const scopes = Array.isArray(body.scopes) ? body.scopes : ['read', 'write'];
    try { return json(res, 200, await createApiKey({ cid, label, scopes })); }
    catch (e) { return json(res, 400, { error: String(e.message || e).slice(0, 200) }); }
  }
  if (p === '/api/bridge/apikeys' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'owner session required' });
    const cid = url.searchParams.get('cid') || '';
    return json(res, 200, { keys: await listApiKeys(cid || null) });
  }
  const revokeMatch = p.match(/^\/api\/bridge\/apikeys\/([a-zA-Z0-9_]+)\/revoke$/);
  if (revokeMatch && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'owner session required' });
    return json(res, (await revokeApiKey(revokeMatch[1])) ? 200 : 404, { ok: true });
  }

  if (p === '/api/bridge/mariadb/sources' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    let body = {};
    try { body = JSON.parse((await readBody(req)) || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
    const sources = body.sources || body;
    if (!sources || typeof sources !== 'object') return json(res, 400, { error: 'sources object required' });
    const ids = addSources(sources);
    return json(res, 200, { ok: true, sources: ids });
  }
  const exportMatch = p.match(/^\/api\/bridge\/company\/([a-z0-9-]{1,40})\/export\.csv$/);
  if (exportMatch && req.method === 'GET') {
        const cid = exportMatch[1];
    const _scopes = ctx?.apiKey?.scopes || [];
        if (ctx?.apiKey && ctx.apiKey.cid !== cid) return json(res, 403, { error: "cid mismatch" });
    const _okRead = Boolean(ctx?.owner) || (ctx?.apiKey && ctx.apiKey.cid === cid && _scopes.includes("read"));
    if (!_okRead) return json(res, 401, { error: "unauthorized" });
    try {
      const csv = await buildCompanyCsv(cid);
      res.writeHead(200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': 'attachment; filename="' + cid + '-export.csv"',
        'cache-control': 'private, no-store',
      });
      res.end(csv);
      return true;
    } catch (e) {
      return json(res, 500, { error: String(e.message || e).slice(0, 200) });
    }
  }

  const refreshMatch = p.match(/^\/api\/bridge\/company\/([a-z0-9-]{1,40})\/refresh$/);
  if (refreshMatch && req.method === 'POST') {
    const cid = refreshMatch[1];
    if (ctx?.apiKey && ctx.apiKey.cid !== cid) return json(res, 403, { error: 'cid mismatch' });
    const _scopes = ctx?.apiKey?.scopes || [];
    const _okWrite = Boolean(ctx?.owner) || (ctx?.apiKey && ctx.apiKey.cid === cid && _scopes.includes('write'));
    if (!_okWrite) return json(res, 401, { error: 'unauthorized' });
    try {
      const { syncOneCompany } = await import('./sync-bot.mjs');
      const result = await syncOneCompany(cid);
      return json(res, 200, { ok: true, ...result });
    } catch (e) {
      return json(res, 500, { error: String(e.message || e).slice(0, 200) });
    }
  }

  const githubExportMatch = p.match(/^\/api\/bridge\/company\/([a-z0-9-]{1,40})\/export\/github$/);
  if (githubExportMatch && req.method === 'POST') {
        const cid = githubExportMatch[1];
    const _scopes = ctx?.apiKey?.scopes || [];
        if (ctx?.apiKey && ctx.apiKey.cid !== cid) return json(res, 403, { error: "cid mismatch" });
    const _okWrite = Boolean(ctx?.owner) || (ctx?.apiKey && ctx.apiKey.cid === cid && _scopes.includes("write"));
    if (!_okWrite) return json(res, 401, { error: "unauthorized" });
    try {
      const csv = await buildCompanyCsv(cid);
      const result = await pushCompanyCsvToGitHub(cid, csv);
      return json(res, 200, {
        ok: true,
        cid,
        path: 'exports/' + cid + '/latest.csv',
        commit: result?.commit?.sha || null,
      });
    } catch (e) {
      return json(res, 500, { error: String(e.message || e).slice(0, 200) });
    }
  }

  return false;
}
