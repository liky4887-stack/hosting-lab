import { statelessRuntime } from './stateless-runtime.mjs';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import { getErpLink, syncErp, countSynced, daysLeft, trialState, SYNC_DOCTYPES } from './erp.mjs';
import { testAllSources, testSource, listSourceIds, getSource } from './mariadb-sources.mjs';
import { pushSource, pushAll, stageCounts } from './mariadb-bridge.mjs';
import { shardUsage, putBatch, drainAll, ingestAndDrain, pickShard } from './mariadb-shard.mjs';
import { handleBotRoutes } from './bridge-bot.mjs';
import { verifyApiKey } from './api-keys.mjs';
import { startBot } from './mariadb-bot.mjs';
import { DB_STORES } from './shard-format.mjs';
import { isShardConfigured, loadShardData } from './pool-db.mjs';
import { privateCollection } from './rig-private-coverage.mjs';

const TENANT = process.env.BRIDGE_TENANT || 'fiaid';
const PROXY_PREFIXES = (process.env.BRIDGE_PROXY_PREFIXES || '/rig-platform,/assets/rig_platform,/api/method/rig_platform.,/api/method/frappe.,/api/resource/,/files/,/private/files/,/socket.io/')
  .split(',').map(s => s.trim()).filter(Boolean);

function json(res, code, obj) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); return true; }
function plain(res, code, text) { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }); res.end(text); return true; }

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 10 * 1024 * 1024) { req.destroy(); reject(new Error('body too large')); } });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function matchPrefix(pathname) {
  for (const p of PROXY_PREFIXES) {
    if (p.endsWith('/')) { if (pathname === p.slice(0, -1) || pathname.startsWith(p)) return p; }
    else if (p.endsWith('.')) { if (pathname.startsWith(p)) return p; }
    else if (pathname === p || pathname.startsWith(p + '/')) return p;
  }
  return null;
}

function safeLink(link, synced) {
  if (!link) return null;
  const d = daysLeft(link.trial_end_date);
  return {
    tenant: TENANT,
    site_url: link.site_url || null,
    site_name: link.site_name || null,
    plan: link.plan || null,
    status: link.status || null,
    trial_end_date: link.trial_end_date || null,
    daysLeft: d,
    trial: trialState(d),
    webhookAt: link.webhookAt || null,
    updatedAt: link.updatedAt || null,
    synced: synced || null,
  };
}

async function readAll(collection, { limit = 200, offset = 0 } = {}) {
  const rows = [];
  for (const store of DB_STORES) {
    const n = Number(store.split('-')[1]);
    if (!isShardConfigured(n, TENANT)) continue;
    try {
      const data = await loadShardData(n, TENANT, 1);
      for (const d of (data?.collections?.[collection] || [])) rows.push({ ...d, _store: store });
    } catch {}
  }
  rows.sort((a, b) => String(b.updatedAt || b.modified || '').localeCompare(String(a.updatedAt || a.modified || '')));
  return { total: rows.length, limit, offset, rows: rows.slice(offset, offset + limit) };
}

async function collectionsSummary() {
  const names = new Set(['erp_link', ...SYNC_DOCTYPES.map(d => d.collection)]);
  const out = {};
  for (const name of names) {
    let count = 0;
    for (const store of DB_STORES) {
      const n = Number(store.split('-')[1]);
      if (!isShardConfigured(n, TENANT)) continue;
      try {
        const data = await loadShardData(n, TENANT, 1);
        count += ((data?.collections?.[name]) || []).length;
      } catch {}
    }
    out[name] = count;
  }
  return out;
}

async function proxyToErp(req, res, url, link) {
  const target = new URL(link.site_url);
  const isHttps = target.protocol === 'https:';
  const port = target.port || (isHttps ? 443 : 80);
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lk = k.toLowerCase();
    if (['host','connection','content-length','transfer-encoding','cookie','authorization'].includes(lk)) continue;
    headers[k] = v;
  }
  headers.host = target.host;
  const isLoginCall = url.pathname === '/api/method/login';
  if (!isLoginCall && link.api_key && link.api_secret) {
    headers.authorization = `token ${link.api_key}:${link.api_secret}`;
  }
  headers.accept = req.headers.accept || '*/*';

  const options = { protocol: target.protocol, hostname: target.hostname, port, method: req.method, path: url.pathname + url.search, headers, timeout: 30000 };
  const upstream = (isHttps ? https : http).request(options, (up) => {
    const h = {};
    for (const [k, v] of Object.entries(up.headers)) {
      const lk = k.toLowerCase();
      if (['transfer-encoding','connection'].includes(lk)) continue;
      h[k] = v;
    }
    if (h.location && typeof h.location === 'string' && h.location.startsWith(link.site_url)) {
      h.location = h.location.slice(link.site_url.length) || '/';
    }
    res.writeHead(up.statusCode || 502, h);
    up.pipe(res);
  });
  upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
  upstream.on('error', (e) => {
    if (!res.headersSent) json(res, 502, { error: 'upstream error', detail: String(e.message || e) });
    else res.end();
  });
  req.pipe(upstream);
  return true;
}

export async function handleBridge(req, res, url, ctx) {
  if (statelessRuntime()) {
    if (!url.pathname.startsWith('/api/bridge/')) return false;
    if (!ctx?.owner) return json(res, 401, { error: 'owner session required' });
    if (['/api/bridge/unified/put', '/api/bridge/unified/delete', '/api/bridge/mariadb/ingest'].includes(url.pathname))
      return json(res, 409, { error: 'direct destination mutation is disabled; use an approved canonical ERP workflow' });
    if (url.pathname.toLowerCase() === '/api/bridge/collection/erp_link') return json(res, 404, { error: 'not found' });
    for (const key of ['cid', 'tenant']) {
      const id = url.searchParams.get(key);
      if (id && id !== statelessRuntime().tenant) return json(res, 404, { error: 'tenant not found' });
    }
  }
  const _apiKeyRaw = req.headers['x-api-key'];
  if (_apiKeyRaw && !ctx.apiKey) {
    try { const info = await verifyApiKey(String(_apiKeyRaw)); if (info) ctx.apiKey = info; } catch {}
  }
  if (await handleBotRoutes(req, res, url, ctx)) return true;
  const p = url.pathname;

  if (p === '/api/bridge/mariadb' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const ids = listSourceIds();
    const results = await testAllSources();
    const byId = Object.fromEntries(results.map(r => [r.id, r]));
    const sources = ids.map(id => {
      const s = getSource(id);
      return {
        id,
        label: s.label,
        host: s.host,
        port: s.port,
        database: s.database,
        user: s.user,
        status: byId[id],
      };
    });
    return json(res, 200, { sources });
  }

  if (p.startsWith('/api/bridge/mariadb/') && p.endsWith('/ping') && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const id = p.slice('/api/bridge/mariadb/'.length, -'/ping'.length);
    const r = await testSource(id);
    return json(res, r.ok ? 200 : 502, r);
  }

  if (p === '/api/bridge/status' && req.method === 'GET') {
    const link = await getErpLink(TENANT);
    const synced = await countSynced(TENANT).catch(() => ({}));
    let erpAuth = false;
    if (link?.site_url && link.api_key) {
      try {
        const r = await fetch(`${link.site_url}/api/method/frappe.auth.get_logged_user`, {
          headers: { authorization: `token ${link.api_key}:${link.api_secret}`, accept: 'application/json' },
          signal: AbortSignal.timeout(8000),
          ...(statelessRuntime() ? { redirect: 'error' } : {}),
        });
        erpAuth = r.ok;
      } catch {}
    }
    return json(res, 200, { tenant: TENANT, erp: { configured: !!link?.site_url, auth: erpAuth, ...safeLink(link, synced) }, synced, proxy_prefixes: PROXY_PREFIXES });
  }

  if (p === '/api/bridge/erp-link' && req.method === 'GET') {
    const link = await getErpLink(TENANT);
    const synced = await countSynced(TENANT).catch(() => ({}));
    return json(res, 200, safeLink(link, synced));
  }

  if (p === '/api/bridge/mariadb/usage' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    return json(res, 200, { usage: await shardUsage(), threshold_mb: Number(process.env.MARIADB_SHARD_THRESHOLD_MB || 40) });
  }

  if (p === '/api/bridge/mariadb/ingest' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    let body = {};
    try { body = JSON.parse(await readBody(req) || '{}'); } catch { return json(res, 400, { error: 'bad json' }); }
    const collection = String(body.collection || '').trim();
    if (!/^[a-zA-Z0-9_]{1,120}$/.test(collection)) return json(res, 400, { error: 'bad collection' });
    const docs = Array.isArray(body.docs) ? body.docs : [];
    if (!docs.length) return json(res, 400, { error: 'docs required' });
    const drain = body.drain !== false && url.searchParams.get('drain') !== '0';
    const r = await ingestAndDrain(collection, docs, { drain });
    return json(res, 200, r);
  }

  if (p === '/api/bridge/mariadb/drain' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const onlyOver = url.searchParams.get('threshold') === '1';
    const r = await drainAll({ onlyOverThreshold: onlyOver });
    return json(res, 200, r);
  }

  if (p === '/api/bridge/mariadb/route' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const collection = url.searchParams.get('collection') || '';
    const id = url.searchParams.get('id') || '';
    if (!collection || !id) return json(res, 400, { error: 'collection+id required' });
    return json(res, 200, { collection, id, shard: pickShard(collection, id) });
  }

  if (p === '/api/bridge/mariadb/stage' && req.method === 'GET') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const ids = listSourceIds();
    const out = [];
    for (const id of ids) out.push(await stageCounts(id));
    return json(res, 200, { sources: out });
  }

  if (p === '/api/bridge/mariadb/sync' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const source = url.searchParams.get('source') || '';
    const wipe = url.searchParams.get('wipe') === '1';
    const dryRun = url.searchParams.get('dryRun') === '1';
    const batchSize = Math.min(1000, Math.max(1, Number(url.searchParams.get('batch') || 200)));
    try {
      if (!source || source === 'all') {
        const results = await pushAll({ wipe, dryRun, batchSize });
        return json(res, 200, { results });
      }
      const result = await pushSource(source, { wipe, dryRun, batchSize });
      return json(res, 200, { result });
    } catch (e) {
      return json(res, 500, { error: String(e.message || e).slice(0, 200) });
    }
  }

  if (p === '/api/bridge/collections' && req.method === 'GET') {
    return json(res, 200, { tenant: TENANT, collections: await collectionsSummary() });
  }

  const m = p.match(/^\/api\/bridge\/collection\/([a-zA-Z0-9_]+)$/);
  if (m && req.method === 'GET') {
    const name = m[1];
    if (privateCollection(name) && !ctx?.owner) return plain(res, 404, 'not found');
    if (!/^[a-zA-Z0-9_]+$/.test(name)) return plain(res, 400, 'bad collection');
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get('limit') || 100)));
    const offset = Math.max(0, Number(url.searchParams.get('offset') || 0));
    return json(res, 200, { tenant: TENANT, collection: name, ...(await readAll(name, { limit, offset })) });
  }

  if (p === '/api/bridge/sync' && req.method === 'POST') {
    if (!ctx?.owner) return json(res, 401, { error: 'unauthorized' });
    const link = await getErpLink(TENANT);
    if (!link?.site_url) return json(res, 400, { error: 'erp_link not configured' });
    const result = await syncErp(TENANT, link, { useMariaDb: Boolean(statelessRuntime()) });
    return json(res, 200, { tenant: TENANT, result, synced: await countSynced(TENANT) });
  }

  if (matchPrefix(p)) {
    const link = await getErpLink(TENANT);
    if (!link?.site_url) return json(res, 502, { error: 'erp_link not configured', tenant: TENANT });
    return proxyToErp(req, res, url, link);
  }

  return false;
}

export function attachUpgradeProxy(server, verify = () => false) {
  server.on('upgrade', async (req, socket, head) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/socket.io/')) { socket.destroy(); return; }
      try { if (!await verify(req)) { socket.destroy(); return; } } catch { socket.destroy(); return; }
      const link = await getErpLink(TENANT);
      if (!link?.site_url) { socket.destroy(); return; }
      const target = new URL(link.site_url);
      const port = target.port || (target.protocol === 'https:' ? 443 : 80);
      const onConnect = () => {
        const lines = [`${req.method} ${url.pathname}${url.search} HTTP/1.1`];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i], v = req.rawHeaders[i + 1];
          const lk = k.toLowerCase();
          if (lk === 'host') lines.push(`Host: ${target.host}`);
          else if (lk === 'cookie' || lk === 'authorization') continue;
          else lines.push(`${k}: ${v}`);
        }
        if (link.api_key && link.api_secret) lines.push(`Authorization: token ${link.api_key}:${link.api_secret}`);
        conn.write(lines.join('\r\n') + '\r\n\r\n');
        if (head?.length) conn.write(head);
        conn.pipe(socket); socket.pipe(conn);
      };
      const conn = target.protocol === 'https:'
        ? tls.connect({ host: target.hostname, port, servername: target.hostname }, onConnect)
        : net.connect(port, target.hostname, onConnect);
      conn.on('error', () => socket.destroy());
      socket.on('error', () => conn.destroy());
    } catch { socket.destroy(); }
  });
}

if (process.env.BRIDGE_BOT_DISABLE !== '1') { try { startBot(); } catch (e) { console.error('bot start error:', (e && e.stack) || e); } }
