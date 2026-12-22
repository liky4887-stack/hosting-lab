import './env.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { DB_STORES, routeStore } from './shard-format.mjs';
import {
  isShardConfigured, loadShardData, insertShardRecord,
  getRedis, poolForTenant, siteUrlForTenant,
  poolNameForTenant, ensureCompanyPool, readPoolsConfig, writePoolsConfig,
  reloadPools, testStoreConfig, testRedisUrl, storeUsage, buildPgConfig
} from './pool-db.mjs';
import { stateEnabled, stateLoad, stateSave, resetStatePool } from './state-store.mjs';
import { startSupportKeepalive } from './support-store.mjs';
import { page, loginPage, dashboardPage, companyPage, erpPage } from './views.mjs';
import { getErpLink, saveErpLink, syncErp, daysLeft, trialState, countSynced } from './erp.mjs';
import { handleBridge, attachUpgradeProxy } from './bridge.mjs';
import { startSyncBot } from './sync-bot.mjs';
import { statelessRuntime } from './stateless-runtime.mjs';

const strictRuntime = statelessRuntime();

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.SERVER_PORT || process.env.PORT) || 7300;
const PUBLIC_MODE = process.env.LAB_PUBLIC_MODE === '1';
const ALLOWED_HOST = PUBLIC_MODE ? (process.env.LAB_ALLOWED_HOST || '') : `127.0.0.1:${PORT}`;
const PUBLIC_ORIGIN = PUBLIC_MODE ? (process.env.LAB_PUBLIC_ORIGIN || `https://${ALLOWED_HOST}`) : `http://${ALLOWED_HOST}`;
const ACCESS_FILE = process.env.LAB_ACCESS_FILE || path.join(process.env.HOME || '.', '.hosting-lab-access.json');
const DATA_DIR = process.env.LAB_DATA_DIR || path.join(ROOT, 'data');

const SITE_COLLECTION = 'site_content';
const CACHE_KEY = 'content';
const CACHE_TTL_MS = 30000;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONS = 512;
const COOKIE_NAME = 'lab_session';

const sessions = new Map();
const sha256hex = (s) => crypto.createHash('sha256').update(s).digest('hex');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

function loadAccess() {
  if (strictRuntime) return strictRuntime.access;
  try {
    const arr = JSON.parse(fs.readFileSync(ACCESS_FILE, 'utf8'));
    if (!Array.isArray(arr)) return [];
    const valid = arr.filter((x) => x && typeof x.sha256 === 'string' && /^[a-f0-9]{64}$/.test(x.sha256) && (x.role === 'owner' || (x.role === 'tenant' && typeof x.tenant === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(x.tenant))));
    if (valid.length !== arr.length) console.error('loadAccess: dropped ' + (arr.length - valid.length) + ' malformed account entries');
    return valid;
  } catch (e) { console.error('loadAccess: failed to read ACCESS_FILE:', e.message); return []; }
}
function parseCookies(req) {
  const h = req.headers.cookie || ''; const out = {};
  for (const part of h.split(';')) { const i = part.indexOf('='); if (i === -1) continue; out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
function currentSession(req) {
  const token = parseCookies(req)[COOKIE_NAME]; if (!token) return null;
  const s = sessions.get(token); if (!s) return null;
  if (s.expiresAt < Date.now()) { sessions.delete(token); return null; }
  return { ...s, token };
}
function setSessionCookie(res, token) {
  const attrs = [`${COOKIE_NAME}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`];
  if (PUBLIC_MODE) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}
function clearSessionCookie(res) {
  const attrs = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Strict', 'Max-Age=0'];
  if (PUBLIC_MODE) attrs.push('Secure');
  res.setHeader('Set-Cookie', attrs.join('; '));
}
function readBody(req, max = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > max) { reject(new Error('too large')); req.destroy(); return; } chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
const parseForm = (raw) => Object.fromEntries(new URLSearchParams(raw));

const json = (res, status, obj, hdr = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', ...hdr }); res.end(JSON.stringify(obj)); };
const html = (res, status, text, hdr = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-robots-tag': 'noindex, nofollow', ...hdr }); res.end(text); };
const plain = (res, status, text, hdr = {}) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store', ...hdr }); res.end(text); };
const redirect = (res, location) => { res.writeHead(303, { location, 'cache-control': 'private, no-store' }); res.end(); };

// ---------- state ----------
async function readRegistry() {
  if (strictRuntime) return strictRuntime.registry;
  if (stateEnabled()) { const d = await stateLoad('registry'); if (d && d.companies) return d; return { companies: {} }; }
  try { const j = JSON.parse(await fsp.readFile(path.join(DATA_DIR, 'registry.json'), 'utf8')); return j && j.companies ? j : { companies: {} }; }
  catch { return { companies: {} }; }
}
async function writeRegistry(reg) {
  if (strictRuntime) throw new Error('Stateless registry is read-only.');
  if (stateEnabled()) { await stateSave('registry', reg); return; }
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(path.join(DATA_DIR, 'registry.json'), JSON.stringify(reg, null, 2));
}

// ---------- company pool gather ----------
async function gatherCompany(cid) {
  const reg = await readRegistry();
  const c = reg.companies[cid];
  if (!c) return null;
  const poolName = poolNameForTenant(cid);
  const poolCfg = (poolName && readPoolsConfig().pools?.[poolName]) || { stores: {}, redis_url: null, site_url: null };
  const shards = await Promise.all(DB_STORES.map(async (store, idx) => {
    const n = idx + 1;
    const sconf = poolCfg.stores && poolCfg.stores[String(n)];
    if (!sconf) return { store, n, configured: false, ok: false, limitMb: 512 };
    const [t, u] = await Promise.all([testStoreConfig(sconf), storeUsage(sconf, n).catch(() => ({ ok: false }))]);
    return { store, n, configured: true, ok: Boolean(t.ok), ms: t.ms, error: t.error || null, host: sconf.host, port: Number(sconf.port), user: sconf.user, db: sconf.db || 'postgres', ssl: sconf.ssl || 'auto', rows: u.ok ? u.rows : 0, bytes: u.ok ? u.bytes : 0, pretty: u.ok ? u.pretty : '', limitMb: Number(sconf.meta?.limitMb) || 512 };
  }));
  const redisUrl = poolCfg.redis_url || '';
  const redisTest = redisUrl ? await testRedisUrl(redisUrl) : { ok: false };
  let redisHost = '', redisPort = '';
  if (redisUrl) { try { const u = new URL(redisUrl); redisHost = u.hostname; redisPort = u.port; } catch {} }
  const siteUrl = poolCfg.site_url || '';
  let shellOk = false, shellHost = '', shellPort = '';
  if (siteUrl) {
    try { const u = new URL(siteUrl); shellHost = u.hostname; shellPort = u.port; const r = await fetch(siteUrl, { signal: AbortSignal.timeout(4000) }); const t = await r.text(); shellOk = r.ok && t.includes('<!--LAB_CONTENT-->'); }
    catch {}
  } else {
    shellOk = true; shellHost = 'repo-shell';
  }
  return {
    c, poolName,
    shards,
    redis: { configured: Boolean(redisUrl), ok: Boolean(redisTest.ok), ms: redisTest.ms || null, host: redisHost, port: redisPort, error: redisTest.error || null },
    shell: { configured: Boolean(siteUrl), ok: shellOk, site_url: siteUrl || null, host: shellHost || 'repo-shell', port: shellPort }
  };
}

// ---------- content & cache ----------
async function listContent(cid) {
  const out = [];
  for (const store of DB_STORES) {
    const n = Number(String(store).split('-')[1]);
    if (!isShardConfigured(n, cid)) continue;
    try {
      const data = await loadShardData(n, cid, 1);
      const docs = data?.collections?.[SITE_COLLECTION] || [];
      out.push(...docs);
    } catch {}
  }
  return out.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
}
async function addContent(cid, title, text) {
  const id = crypto.randomUUID();
  const doc = { id, title: String(title || '').slice(0, 200), text: String(text || '').slice(0, 4000), createdAt: new Date().toISOString() };
  const store = routeStore(SITE_COLLECTION, id);
  const n = Number(String(store).split('-')[1]);
  if (!isShardConfigured(n, cid)) throw new Error('لا توجد قاعدة متصلة للشركة — اربط المخازن أولاً');
  await insertShardRecord(n, cid, 1, SITE_COLLECTION, doc);
  try { const r = await getRedis(cid); await r.del(`lab:${cid}:cache:${CACHE_KEY}`); } catch {}
  return doc;
}
async function cacheGetContent(cid) {
  try {
    const pool = poolForTenant(cid); if (!pool?.redis_url) return null;
    const r = await getRedis(cid); const v = await r.get(`lab:${cid}:cache:${CACHE_KEY}`);
    return v ? JSON.parse(v) : null;
  } catch { return null; }
}
async function cacheSetContent(cid, docs) {
  try {
    const pool = poolForTenant(cid); if (!pool?.redis_url) return;
    const r = await getRedis(cid);
    await r.set(`lab:${cid}:cache:${CACHE_KEY}`, JSON.stringify(docs), { PX: CACHE_TTL_MS });
  } catch {}
}
async function fetchShell(cid) {
  const url = siteUrlForTenant(cid);
  if (url) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { accept: 'text/html' } });
      if (r.ok) {
        const t = await r.text();
        if (t.includes('<!--LAB_CONTENT-->')) {
          let origin = 'shell'; try { origin = new URL(url).host; } catch {}
          return { shell: t, origin };
        }
      }
    } catch {}
  }
  try {
    const t = await fsp.readFile(path.join(ROOT, 'www', 'index.html'), 'utf8');
    if (t.includes('<!--LAB_CONTENT-->')) return { shell: t, origin: 'repo-shell' };
  } catch {}
  return { shell: '<!doctype html><html lang="ar" dir="rtl"><body><div><!--LAB_CONTENT--></div></body></html>', origin: 'builtin' };
}
function renderSiteContent(docs) {
  const style = '<style>.lab-docs{display:grid;gap:12px;margin:16px 0}.lab-doc{background:#fff;border:1px solid #e7e1d6;border-radius:14px;padding:14px 16px;text-align:right}.lab-doc h3{margin:0 0 6px;font-size:16px}.lab-doc p{margin:0;color:#3a3f46;font-size:14px;line-height:1.7}.lab-empty{color:#6b7280;font-size:14px}</style>';
  if (!docs || !docs.length) return style + '<div class="lab-empty">لا يوجد محتوى منشور بعد.</div>';
  return style + '<div class="lab-docs">' + docs.map((d) => `<article class="lab-doc"><h3>${esc(d.title)}</h3><p>${esc(d.text)}</p></article>`).join('') + '</div>';
}

// ---------- migration for company store replace ----------
import pg from 'pg';
async function runShardMigration(cid, n, newCfg) {
  const poolName = poolNameForTenant(cid);
  const cfg = readPoolsConfig();
  const oldCfg = poolName && cfg.pools?.[poolName]?.stores?.[String(n)];
  if (!oldCfg) throw new Error('store_not_configured');
  const oldPool = new pg.Pool(buildPgConfig(oldCfg, 2));
  const newPool = new pg.Pool(buildPgConfig(newCfg, 2));
  const t0 = Date.now();
  try {
    await newPool.query('CREATE SCHEMA IF NOT EXISTS store_' + n + '; CREATE TABLE IF NOT EXISTS store_' + n + '.records (tenant text NOT NULL, generation integer NOT NULL, collection text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant, generation, collection, id));');
    const startAt = new Date(Date.now() - 1000).toISOString();
    let oldRows = [];
    const regOld = await oldPool.query('SELECT to_regclass($1) AS reg', ['store_' + n + '.records']);
    if (regOld.rows[0] && regOld.rows[0].reg) {
      const r = await oldPool.query('SELECT tenant, generation, collection, id, data, updated_at FROM store_' + n + '.records ORDER BY tenant, generation, collection, id');
      oldRows = r.rows;
    }
    const upsertBatch = async (client, rows) => {
      const B = 100;
      for (let i = 0; i < rows.length; i += B) {
        const batch = rows.slice(i, i + B);
        const vals = []; const params = []; let p = 1;
        for (const row of batch) {
          vals.push('($' + (p++) + ', $' + (p++) + ', $' + (p++) + ', $' + (p++) + ', $' + (p++) + '::jsonb, $' + (p++) + ')');
          params.push(row.tenant, row.generation, row.collection, row.id, JSON.stringify(row.data), row.updated_at);
        }
        await client.query('INSERT INTO store_' + n + '.records (tenant, generation, collection, id, data, updated_at) VALUES ' + vals.join(',') + ' ON CONFLICT (tenant, generation, collection, id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at', params);
      }
    };
    const client = await newPool.connect();
    try {
      await client.query('BEGIN'); await client.query('DELETE FROM store_' + n + '.records'); await upsertBatch(client, oldRows); await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    await new Promise((r) => setTimeout(r, 250));
    let deltaRows = [];
    if (regOld.rows[0] && regOld.rows[0].reg) {
      const dr = await oldPool.query('SELECT tenant, generation, collection, id, data, updated_at FROM store_' + n + '.records WHERE updated_at >= $1 ORDER BY tenant, generation, collection, id', [startAt]);
      deltaRows = dr.rows;
    }
    const client2 = await newPool.connect();
    try {
      await client2.query('BEGIN'); await upsertBatch(client2, deltaRows);
      const cOld = await oldPool.query('SELECT count(*)::int AS c FROM store_' + n + '.records');
      const cNew = await client2.query('SELECT count(*)::int AS c FROM store_' + n + '.records');
      if (cNew.rows[0].c !== cOld.rows[0].c) throw new Error('row count mismatch');
      await client2.query('COMMIT');
      return { storeRows: cNew.rows[0].c, deltaRows: deltaRows.length, ms: Date.now() - t0 };
    } catch (e) { await client2.query('ROLLBACK').catch(() => {}); throw e; } finally { client2.release(); }
  } finally { await oldPool.end().catch(() => {}); await newPool.end().catch(() => {}); }
}

function parseStoreForm(f, oldCfg, requirePass) {
  const host = String(f.host || '').trim();
  const port = Number(f.port);
  const user = String(f.user || '').trim();
  const password = f.password ? String(f.password) : (oldCfg?.password || '');
  const db = String(f.db || '').trim() || 'postgres';
  const ssl = String(f.ssl || 'auto').trim();
  if (!host || !user || !password || !Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('بيانات غير مكتملة');
  if (requirePass && !f.password) throw new Error('كلمة المرور مطلوبة');
  return { host, port, user, password, db, ssl };
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    if (req.headers.host !== ALLOWED_HOST || !req.url || !req.url.startsWith('/') || req.url.startsWith('//')) return plain(res, 400, 'عنوان المختبر غير صالح');
    const url = new URL(req.url, 'http://' + ALLOWED_HOST);

    if (strictRuntime) {
      const routed = url.pathname.match(/^\/(?:companies|sites)\/([a-z0-9-]+)(?:\/|$)/);
      if (routed && routed[1] !== strictRuntime.tenant) return plain(res, 404, 'not found');
      if (req.method === 'POST' && (url.pathname === '/companies' || url.pathname === '/api/bridge/company/storage' || /^\/companies\/[^/]+\/(?:edit|store\/|redis\/|site\/|erp\/link)/.test(url.pathname))) {
        return plain(res, 409, 'Deployment bindings are managed separately.');
      }
    }

    if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true });
    if (req.method === 'POST') { const origin = req.headers.origin; if (origin && origin !== PUBLIC_ORIGIN) return plain(res, 403, 'مصدر الطلب غير مصرح'); }

    if (url.pathname === '/session/login' && req.method === 'GET') { if (currentSession(req)) return redirect(res, '/'); return html(res, 200, loginPage()); }
    if (url.pathname === '/session/login' && req.method === 'POST') {
      if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) return plain(res, 415, 'صيغة غير صالحة');
      const form = parseForm(await readBody(req));
      const entry = loadAccess().find((a) => a.sha256 === sha256hex(form.key || ''));
      if (!entry) return html(res, 401, loginPage('مفتاح الدخول غير صحيح.'));
      const token = crypto.randomBytes(32).toString('base64url');
      while (sessions.size >= MAX_SESSIONS) { const oldest = sessions.keys().next().value; if (!oldest) break; sessions.delete(oldest); }
      sessions.set(token, { role: entry.role || 'owner', tenant: entry.tenant || null, expiresAt: Date.now() + SESSION_TTL_MS });
      setSessionCookie(res, token);
      if (entry.role === 'tenant' && entry.tenant) return redirect(res, '/companies/' + encodeURIComponent(entry.tenant));
      return redirect(res, '/');
    }
    if (url.pathname === '/session/logout' && req.method === 'POST') { const s = currentSession(req); if (s) sessions.delete(s.token); clearSessionCookie(res); return redirect(res, '/session/login'); }

    // public site
    const siteMatch = url.pathname.match(/^\/sites\/([a-z0-9-]{1,40})\/?$/);
    if (siteMatch && req.method === 'GET') {
      const cid = siteMatch[1];
      const sh = await fetchShell(cid);
      let docs = await cacheGetContent(cid);
      let cacheHeader = 'hit';
      if (docs === null) { cacheHeader = 'miss'; docs = await listContent(cid); await cacheSetContent(cid, docs); }
      return html(res, 200, sh.shell.replace('<!--LAB_CONTENT-->', () => renderSiteContent(docs)), { 'x-lab-origin': sh.origin, 'x-lab-cache': cacheHeader });
    }

    // ERP webhook from Frappe Cloud (public, protected by shared secret)
    if (req.method === 'POST' && url.pathname === '/api/erp/webhook') {
      const secret = url.searchParams.get('secret') || req.headers['x-webhook-secret'] || '';
      const expected = process.env.ERP_WEBHOOK_SECRET || '';
      if (!expected || secret !== expected) return plain(res, 403, 'forbidden');
      let payload = {};
      try { payload = JSON.parse(await readBody(req) || '{}'); } catch { return plain(res, 400, 'bad json'); }
      if (payload.event === 'Webhook Validate') return plain(res, 200, 'OK');
      const eventType = payload.event || payload.webhook_docevent || payload.event_type || '';
      const eventDoctype = payload.webhook_doctype || payload.doctype || '';
      const dataEvents = ['after_insert', 'on_update', 'on_submit', 'on_cancel', 'on_trash'];
      if (dataEvents.includes(eventType)) {
        const cid2 = url.searchParams.get('cid') || strictRuntime?.tenant || 'fiaid';
        if (strictRuntime && cid2 !== strictRuntime.tenant) return plain(res, 404, 'not found');
        try {
          const { scheduleSync } = await import('./sync-bot.mjs');
          const result = scheduleSync(cid2, 3000);
          console.log('[webhook]', eventDoctype || 'doc', eventType, 'for', cid2, '->', result.queued ? 'queued' : 'coalesced');
          return json(res, 200, { ok: true, queued: result.queued, coalesced: result.coalesced, cid: cid2 });
        } catch (e) {
          console.error('webhook scheduleSync failed:', e.message);
          return json(res, 200, { ok: true, error: 'schedule failed' });
        }
      }
      const data = payload.data || {};
      const site = data.name || payload.name || payload.site || payload.site_name;
      const cid = url.searchParams.get('cid') || strictRuntime?.tenant || 'fiaid';
      if (strictRuntime) return cid === strictRuntime.tenant ? json(res, 200, { ok: true }) : plain(res, 404, 'not found');
      try {
        const link = await getErpLink(cid);
        if (link) {
          const next = { ...link };
          if (data.trial_end_date) next.trial_end_date = data.trial_end_date;
          if (data.plan) next.plan = data.plan;
          if (data.status) next.status = data.status;
          if (data.name) next.site_name = data.name;
          next.webhookAt = new Date().toISOString();
          await saveErpLink(cid, next);
        }
      } catch (e) { console.error('webhook save failed:', e.message); }
      return json(res, 200, { ok: true });
    }

    // === /api/bridge/* intercept applied ===
    if (url.pathname.startsWith('/api/bridge/')) {
      const _bSession = currentSession(req);
      const _bOwner = _bSession ? _bSession.role === 'owner' : false;
      if (strictRuntime && !_bOwner) return plain(res, 401, 'owner session required');
      if (await handleBridge(req, res, url, { owner: _bOwner, session: _bSession })) return;
      return plain(res, 404, 'غير موجود');
    }

    const session = currentSession(req);
    if (!session) { if (req.method === 'GET') return redirect(res, '/session/login'); return plain(res, 401, 'يلزم تسجيل الدخول'); }
    const owner = session.role === 'owner';

    if (owner && url.pathname === '/diag/db' && req.method === 'GET') {
      const out = { checkedAt: new Date().toISOString(), publicMode: PUBLIC_MODE, stateInDb: stateEnabled() };
      try { const reg = await readRegistry(); out.registry = { ok: true, companies: Object.keys(reg.companies || {}).length }; } catch (e) { out.registry = { ok: false, error: e.message }; }
      return json(res, 200, out);
    }

    const erpPageMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/erp\/?$/);
    if (erpPageMatch && req.method === 'GET') {
      const cid = erpPageMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const reg = await readRegistry();
      const c = reg.companies[cid];
      if (!c) return plain(res, 404, 'الشركة غير موجودة');
      const link = await getErpLink(cid);
      const synced = await countSynced(cid).catch(() => ({}));
      const g = await gatherCompany(cid);
      const body = erpPage({ c, link, synced, days: link ? daysLeft(link.trial_end_date) : null, trial: link ? trialState(daysLeft(link.trial_end_date)) : null, notice: url.searchParams.get('notice'), error: url.searchParams.get('err'), connected: g ? g.shards.filter(x => x.ok).length : 0 });
      return html(res, 200, page({ title: 'ERP — ' + (c.name || cid), user: session, body }));
    }

    const erpLinkMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/erp\/link$/);
    if (erpLinkMatch && req.method === 'POST') {
      const cid = erpLinkMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const f = parseForm(await readBody(req));
      try {
        const site_url = String(f.site_url || '').trim();
        if (!/^https?:\/\//i.test(site_url)) throw new Error('site_url يجب أن يبدأ بـ https://');
        const existing = await getErpLink(cid) || {};
        const next = {
          ...existing,
          site_url,
          site_name: String(f.site_name || '').trim() || existing.site_name || '',
          admin_email: String(f.admin_email || '').trim() || existing.admin_email || '',
          api_key: String(f.api_key || '').trim() || existing.api_key || '',
          api_secret: String(f.api_secret || '').trim() || existing.api_secret || '',
          trial_end_date: String(f.trial_end_date || '').trim() || existing.trial_end_date || null,
          plan: String(f.plan || '').trim() || existing.plan || 'ERPNext Trial',
        };
        if (!next.api_key || !next.api_secret) throw new Error('API Key و API Secret مطلوبان');
        await saveErpLink(cid, next);
        return redirect(res, '/companies/' + encodeURIComponent(cid) + '/erp?notice=' + encodeURIComponent('تم حفظ ربط ERP.'));
      } catch (e) {
        return redirect(res, '/companies/' + encodeURIComponent(cid) + '/erp?err=' + encodeURIComponent(e.message || 'فشل'));
      }
    }

    const erpSyncMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/erp\/sync$/);
    if (erpSyncMatch && req.method === 'POST') {
      const cid = erpSyncMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const link = await getErpLink(cid);
      if (!link) return redirect(res, '/companies/' + encodeURIComponent(cid) + '/erp?err=' + encodeURIComponent('اربط الحساب أولاً'));
      try {
        const reg = await readRegistry();
        const useMariaDb = reg.companies[cid]?.storage === 'mariadb';
        const result = await syncErp(cid, link, { useMariaDb });
        let total = Object.values(result.doctypes).reduce((n, d) => n + (d.count || 0), 0);
        let rigTotal = 0, rigErrors = 0;
        try {
          const { syncRigPlatform } = await import('./rig-platform.mjs');
          const rig = await syncRigPlatform(cid, link, { useMariaDb });
          rigTotal = rig.total || 0;
          rigErrors = rig.errors || 0;
          total += rigTotal;
        } catch {}
        const where = useMariaDb ? 'MariaDB + Supabase' : 'Supabase';
        const extra = rigErrors ? ' — بعض DocTypes من rig_platform غير متاحة (تأكد من تثبيت التطبيق على موقع ERPNext).' : '';
        return redirect(res, '/companies/' + encodeURIComponent(cid) + '/erp?notice=' + encodeURIComponent('تمت المزامنة (' + total + ' سجل محفوظ في ' + where + ').' + extra));
      } catch (e) {
        return redirect(res, '/companies/' + encodeURIComponent(cid) + '/erp?err=' + encodeURIComponent(e.message || 'فشل'));
      }
    }

    if (url.pathname === '/' && req.method === 'GET') {
      if (!owner) return redirect(res, '/companies/' + encodeURIComponent(session.tenant));
      const reg = await readRegistry();
      const list = Object.values(reg.companies || {}).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      const summaries = await Promise.all(list.map(async (c) => {
        const g = await gatherCompany(c.id);
        if (!g) return { id: c.id, name: c.name, connectedCount: 0, totalCount: 7, pills: [] };
        const connectedCount = g.shards.filter((s) => s.ok).length + (g.redis.ok ? 1 : 0) + (g.shell.ok ? 1 : 0);
        const storage = c.storage === 'mariadb' ? 'mariadb' : 'supabase';
        const pills = g.shards.map((s) => ({ label: s.store, ok: s.ok })).concat([{ label: 'Redis', ok: g.redis.ok }, { label: 'Site', ok: g.shell.ok }]);
        if (storage === 'mariadb') pills.push({ label: 'MariaDB', ok: true });
        return { id: c.id, name: c.name || c.id, connectedCount, totalCount: g.shards.length + 2 + (storage === 'mariadb' ? 1 : 0), pills, storage };
      }));
      const labG = await gatherCompany('__diag__').catch(() => null);
      let labConnected = 0, labTotal = 7;
      try {
        const labPools = readPoolsConfig().pools?.lab;
        if (labPools) {
          const sh = await Promise.all(DB_STORES.map(async (st, i) => {
            const sc = labPools.stores?.[String(i + 1)];
            if (!sc) return false;
            const t = await testStoreConfig(sc).catch(() => ({ ok: false }));
            return Boolean(t.ok);
          }));
          labConnected = sh.filter(Boolean).length + (labPools.redis_url ? 1 : 0) + (labPools.site_url ? 1 : 0);
        }
      } catch (e) { console.error('lab summary error:', e && e.stack || e); }
      return html(res, 200, page({ title: 'لوحة التحكم', user: session, body: dashboardPage({ companies: summaries, labSummary: { connected: labConnected, total: labTotal, ok: labConnected > 0 }, notice: url.searchParams.get('notice'), error: url.searchParams.get('err') }) }));
    }

    if (url.pathname === '/companies' && req.method === 'POST') {
      if (!owner) return plain(res, 403, 'غير مصرح');
      const f = parseForm(await readBody(req));
      const id = String(f.id || '').trim().toLowerCase();
      const name = String(f.name || '').trim();
      const siteTitle = String(f.siteTitle || '').trim();
      if (!/^[a-z][a-z0-9-]{1,30}$/.test(id)) return html(res, 400, page({ title: 'لوحة التحكم', user: session, body: dashboardPage({ companies: [], labSummary: null, error: 'المعرّف غير صالح' }) }));
      if (!name) return html(res, 400, page({ title: 'لوحة التحكم', user: session, body: dashboardPage({ companies: [], labSummary: null, error: 'اسم الشركة مطلوب' }) }));
      const reg = await readRegistry();
      if (reg.companies[id]) return html(res, 409, page({ title: 'لوحة التحكم', user: session, body: dashboardPage({ companies: [], labSummary: null, error: 'المعرّف مستخدم' }) }));
      const storage = f.storage === 'mariadb' ? 'mariadb' : 'supabase';
      reg.companies[id] = { id, name, siteTitle, storage, createdAt: new Date().toISOString(), provisionedAt: null };
      await writeRegistry(reg);
      ensureCompanyPool(id);
      await reloadPools(); await resetStatePool();
      return redirect(res, '/companies/' + encodeURIComponent(id));
    }

    const companyMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/?$/);
    if (companyMatch && req.method === 'GET') {
      const cid = companyMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const g = await gatherCompany(cid);
      if (!g) return plain(res, 404, 'الشركة غير موجودة');
      const content = await listContent(cid).catch(() => []);
      const body = companyPage({ c: g.c, poolName: g.poolName, shards: g.shards, redis: g.redis, shell: g.shell, content, notice: url.searchParams.get('notice'), error: url.searchParams.get('err') });
      return html(res, 200, page({ title: g.c.name || cid, user: session, body }));
    }

    const editMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/edit$/);
    if (editMatch && req.method === 'POST') {
      const cid = editMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const f = parseForm(await readBody(req));
      const reg = await readRegistry(); const c = reg.companies[cid]; if (!c) return plain(res, 404, 'الشركة غير موجودة');
      c.name = String(f.name || c.name).trim(); c.siteTitle = String(f.siteTitle || '').trim();
      if (f.storage === 'mariadb' || f.storage === 'supabase') c.storage = f.storage;
      await writeRegistry(reg);
      return redirect(res, '/companies/' + encodeURIComponent(cid) + '?notice=' + encodeURIComponent('تم حفظ بيانات الشركة.'));
    }

    const storeSaveMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/store\/([1-5])\/(save|replace)$/);
    if (storeSaveMatch && req.method === 'POST') {
      const [, cid, nStr, op] = storeSaveMatch;
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const n = Number(nStr);
      const f = parseForm(await readBody(req));
      const poolName = poolNameForTenant(cid) || ensureCompanyPool(cid);
      const cfg = readPoolsConfig();
      const poolCfg = cfg.pools?.[poolName]; if (!poolCfg) return plain(res, 500, 'المجمّعة غير موجودة');
      try {
        const old = poolCfg.stores?.[String(n)] || null;
        if (op === 'save') {
          const newCfg = parseStoreForm(f, old, !old);
          const t = await testStoreConfig(newCfg);
          if (!t.ok) return redirect(res, '/companies/' + encodeURIComponent(cid) + '?err=' + encodeURIComponent('تعذّر الاتصال: ' + (t.code || t.error || '')));
          poolCfg.stores[String(n)] = newCfg;
          writePoolsConfig(cfg); await reloadPools(); await resetStatePool();
          return redirect(res, '/companies/' + encodeURIComponent(cid) + '?notice=' + encodeURIComponent('تم حفظ اتصال ' + ('store-' + n) + '.'));
        }
        const newCfg = parseStoreForm(f, null, true);
        const t = await testStoreConfig(newCfg);
        if (!t.ok) return redirect(res, '/companies/' + encodeURIComponent(cid) + '?err=' + encodeURIComponent('تعذّر الاتصال بالخادم الجديد: ' + (t.code || t.error || '')));
        const mig = await runShardMigration(cid, n, newCfg);
        poolCfg.stores[String(n)] = newCfg;
        writePoolsConfig(cfg); await reloadPools(); await resetStatePool();
        try { const r = await getRedis(cid); await r.del(`lab:${cid}:cache:${CACHE_KEY}`); } catch {}
        return redirect(res, '/companies/' + encodeURIComponent(cid) + '?notice=' + encodeURIComponent('تم ترحيل واستبدال store-' + n + ' (' + mig.storeRows + ' سجل).'));
      } catch (e) {
        return redirect(res, '/companies/' + encodeURIComponent(cid) + '?err=' + encodeURIComponent(e.message || 'فشل'));
      }
    }

    const redisSaveMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/redis\/save$/);
    if (redisSaveMatch && req.method === 'POST') {
      const cid = redisSaveMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const f = parseForm(await readBody(req));
      const poolName = poolNameForTenant(cid) || ensureCompanyPool(cid);
      const cfg = readPoolsConfig();
      const url = String(f.redis_url || '').trim();
      if (!url) return redirect(res, '/companies/' + encodeURIComponent(cid) + '?err=' + encodeURIComponent('أدخل رابط Redis'));
      const t = await testRedisUrl(url);
      if (!t.ok) return redirect(res, '/companies/' + encodeURIComponent(cid) + '?err=' + encodeURIComponent('فشل الاتصال بـ Redis: ' + (t.error || '')));
      cfg.pools[poolName].redis_url = url; writePoolsConfig(cfg); await reloadPools(); await resetStatePool();
      return redirect(res, '/companies/' + encodeURIComponent(cid) + '?notice=' + encodeURIComponent('تم حفظ Redis.'));
    }

    const siteSaveMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/site\/save$/);
    if (siteSaveMatch && req.method === 'POST') {
      const cid = siteSaveMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const f = parseForm(await readBody(req));
      const poolName = poolNameForTenant(cid) || ensureCompanyPool(cid);
      const cfg = readPoolsConfig();
      const siteUrl = String(f.site_url || '').trim();
      cfg.pools[poolName].site_url = siteUrl || null; writePoolsConfig(cfg); await reloadPools(); await resetStatePool();
      return redirect(res, '/companies/' + encodeURIComponent(cid) + '?notice=' + encodeURIComponent(siteUrl ? 'تم حفظ رابط القالب.' : 'تم تعيين القالب إلى repo-shell.'));
    }

    const contentMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/content$/);
    if (contentMatch && req.method === 'POST') {
      const cid = contentMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const f = parseForm(await readBody(req));
      try { await addContent(cid, f.title, f.text); return redirect(res, '/companies/' + encodeURIComponent(cid) + '?notice=' + encodeURIComponent('تم إضافة المحتوى.')); }
      catch (e) { return redirect(res, '/companies/' + encodeURIComponent(cid) + '?err=' + encodeURIComponent(e.message || 'فشل')); }
    }

    if (await handleBridge(req, res, url, { owner, session })) return;
    return plain(res, 404, 'غير موجود');
  } catch (e) {
    console.error('request error:', e && e.stack || e);
    try { res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }); res.end('خطأ داخلي'); } catch {}
  }
});

if (!strictRuntime) attachUpgradeProxy(server, (req) => { try { const s = currentSession(req); return Boolean(s && s.role === 'owner'); } catch { return false; } });
if (!strictRuntime) { try { startSupportKeepalive(); } catch {} }
if (process.env.SYNC_BOT_DISABLE !== '1') { try { startSyncBot(); } catch (e) { console.error('syncbot start error:', e.message); } }
const bindHost = PUBLIC_MODE ? '0.0.0.0' : '127.0.0.1';
server.listen(PORT, bindHost, () => {
  console.log(PUBLIC_MODE ? `hosting-lab listening on ${PUBLIC_ORIGIN}/` : `hosting-lab listening on http://127.0.0.1:${PORT}/`);
});
