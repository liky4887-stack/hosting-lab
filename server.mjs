// server.mjs — clean real-only gateway
import './env.mjs';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { DB_STORES, routeStore } from './shard-format.mjs';
import {
  isShardConfigured, loadShardData, insertShardRecord, shardStamp,
  getRedis, poolForTenant, siteUrlForTenant
} from './pool-db.mjs';
import { stateEnabled, stateLoad, stateSave } from './state-store.mjs';
import { gatherInfra, infraBody, infraAction } from './infra.mjs';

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
const COOKIE_NAME = 'lab_session';

const sessions = new Map();
const sha256hex = (s) => crypto.createHash('sha256').update(s).digest('hex');

function loadAccess() {
  try {
    const arr = JSON.parse(fs.readFileSync(ACCESS_FILE, 'utf8'));
    return Array.isArray(arr) ? arr.filter((x) => x && typeof x.sha256 === 'string') : [];
  } catch { return []; }
}

function parseCookies(req) {
  const h = req.headers.cookie || '';
  const out = {};
  for (const part of h.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function currentSession(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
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
function parseForm(raw) {
  const out = {};
  for (const [k, v] of new URLSearchParams(raw)) out[k] = v;
  return out;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const BASE_CSS = `
:root{--bg:#f6f2e9;--card:#fff;--line:#e6e0d4;--ink:#17191c;--muted:#6b7280;--lime:#d9f24f;--dark:#17191c}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{font-family:system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;background:var(--bg);color:var(--ink);direction:rtl}
a{color:inherit}
.wrap{max-width:1080px;margin:0 auto;padding:24px 20px 60px}
.top{display:flex;justify-content:space-between;align-items:center;padding:10px 0 26px;gap:12px}
.brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:18px}
.brand .mark{width:34px;height:34px;border-radius:10px;background:var(--lime);color:#17191c;display:grid;place-items:center;font-weight:800}
.brand small{display:block;color:var(--muted);font-weight:500;font-size:12px}
.badge{display:inline-block;padding:4px 10px;border-radius:999px;background:#f0ede4;font-size:12px;color:#3a3f46}
.badge.ok{background:var(--lime);color:#17191c}
.badge.warn{background:#ffe9d6;color:#8a4a12}
.badge.err{background:#ffe1e1;color:#8a1c1c}
h1{font-size:30px;margin:0 0 6px}
.sub{color:var(--muted);margin:0 0 22px;font-size:14px}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px 20px}
.grid{display:grid;gap:14px}
.card h2{font-size:18px;margin:0 0 12px}
.btn{display:inline-block;border:0;cursor:pointer;font:inherit;padding:10px 16px;border-radius:12px;background:var(--dark);color:#fff;text-decoration:none}
.btn.alt{background:#f0ede4;color:var(--ink)}
.btn.lime{background:var(--lime);color:#17191c;font-weight:700}
.btn.small{padding:6px 10px;font-size:12px;border-radius:10px}
input,textarea{width:100%;font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:#fbf9f4;color:var(--ink)}
textarea{min-height:90px;resize:vertical}
label{display:block;font-size:12px;color:var(--muted);margin:10px 0 4px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.spacer{flex:1}
table.svc{width:100%;border-collapse:collapse}
table.svc td,table.svc th{padding:10px 8px;border-bottom:1px solid var(--line);text-align:right;font-size:13px}
table.svc tr:last-child td{border-bottom:0}
.doc{padding:12px 14px;border:1px solid var(--line);border-radius:14px;margin-bottom:10px;background:#fbf9f4}
.doc h3{margin:0 0 4px;font-size:15px}
.doc p{margin:0;color:#3a3f46;font-size:13px}
.empty{color:var(--muted);font-size:13px}
.loginbox{max-width:420px;margin:60px auto}
.loginbox .card{padding:24px}
.error{color:#8a1c1c;background:#ffe9e9;border:1px solid #f3c9c9;padding:10px 12px;border-radius:12px;font-size:13px;margin-bottom:12px}
.notice{color:#14532d;background:#e8f7d6;border:1px solid #cfe6a8;padding:10px 12px;border-radius:12px;font-size:13px;margin-bottom:12px}
.note{font-size:12px;color:var(--muted)}
.co{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 16px;border:1px solid var(--line);border-radius:16px;background:#fff;margin-bottom:10px}
.co h3{margin:0 0 4px;font-size:16px}
.co .meta{font-size:12px;color:var(--muted)}
`;

const EXTRA_CSS = `
select{width:100%;font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:#fbf9f4;color:var(--ink)}
.topo{display:grid;gap:14px}
.topo-row{display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap}
.node{padding:12px 16px;border-radius:14px;border:1px solid var(--line);background:#fff;min-width:170px;text-align:center;font-size:14px}
.node small{display:block;color:var(--muted);font-size:11px;margin-top:4px}
.node.ok{border-color:#b7d96b;background:#f7fde6}
.node.err{border-color:#f3c9c9;background:#fff2f2}
.node.gateway{background:#17191c;color:#fff}
.node.gateway small{color:#c9cfd8}
.arrow{font-size:20px;color:#8a8f98}
.topo-shards{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:12px;margin-top:6px}
.shard-card{border:1px solid var(--line);border-radius:14px;padding:12px;background:#fff}
.shard-card.ok{border-color:#cfe6a8}
.shard-card.err{border-color:#f3c9c9}
.shard-edit{margin-top:10px;border-top:1px dashed var(--line);padding-top:10px}
.shard-edit summary{cursor:pointer;font-size:13px;font-weight:600}
.shard-edit input,.shard-edit select{margin-bottom:6px}
`;

function pageLayout({ title, body, user }) {
  const nav = user
    ? `${user.role === 'owner' ? '<a class="btn alt small" href="/infrastructure">خريطة الاتصالات</a> ' : ''}<span class="badge">${user.role === 'owner' ? 'المالك' : 'شركة: ' + esc(user.tenant)}</span>
       <form method="post" action="/session/logout" style="display:inline"><button class="btn alt small" type="submit">خروج</button></form>`
    : '';
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — مختبر الاستضافة</title><style>${BASE_CSS}${EXTRA_CSS}</style></head><body><div class="wrap"><header class="top"><div class="brand"><div class="mark">H</div><div>مختبر الاستضافة<small>لوحة إدارة حقيقية</small></div></div><div class="row">${nav}</div></header>${body}</div></body></html>`;
}

function loginPage(error) {
  return pageLayout({
    title: 'الدخول', user: null,
    body: `<div class="loginbox"><h1>الدخول إلى المختبر</h1><p class="sub">أدخل مفتاح الحساب للمتابعة.</p><div class="card">${error ? `<div class="error">${esc(error)}</div>` : ''}<form method="post" action="/session/login"><label for="key">مفتاح الدخول</label><input id="key" name="key" type="password" autocomplete="off" required><div style="margin-top:14px"><button class="btn lime" type="submit">دخول</button></div></form></div></div>`
  });
}

const json = (res, status, obj, hdr = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', ...hdr }); res.end(JSON.stringify(obj)); };
const html = (res, status, text, hdr = {}) => { res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-robots-tag': 'noindex, nofollow', ...hdr }); res.end(text); };
const plain = (res, status, text, hdr = {}) => { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store', ...hdr }); res.end(text); };
const redirect = (res, location) => { res.writeHead(303, { location, 'cache-control': 'private, no-store' }); res.end(); };

// ---------- data ----------
async function readRegistry() {
  if (stateEnabled()) {
    const d = await stateLoad('registry');
    if (d && d.companies) return d;
    return { companies: {} };
  }
  try {
    const raw = await fsp.readFile(path.join(DATA_DIR, 'registry.json'), 'utf8');
    const j = JSON.parse(raw);
    return j && j.companies ? j : { companies: {} };
  } catch { return { companies: {} }; }
}
async function writeRegistry(reg) {
  if (stateEnabled()) { await stateSave('registry', reg); return; }
  await fsp.mkdir(DATA_DIR, { recursive: true });
  await fsp.writeFile(path.join(DATA_DIR, 'registry.json'), JSON.stringify(reg, null, 2));
}

async function listContent(cid) {
  const out = [];
  for (const store of DB_STORES) {
    const n = Number(String(store).split('-')[1]);
    if (!isShardConfigured(n, cid)) continue;
    try {
      const data = await loadShardData(n, cid, 1);
      const docs = data?.collections?.[SITE_COLLECTION] || [];
      out.push(...docs);
    } catch (e) { /* skip shard */ }
  }
  out.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  return out;
}

async function addContent(cid, title, text) {
  const id = crypto.randomUUID();
  const doc = { id, title: String(title || '').slice(0, 200), text: String(text || '').slice(0, 4000), createdAt: new Date().toISOString() };
  const store = routeStore(SITE_COLLECTION, id);
  const n = Number(String(store).split('-')[1]);
  if (!isShardConfigured(n, cid)) throw new Error('الشريحة ' + store + ' غير مهيأة');
  await insertShardRecord(n, cid, 1, SITE_COLLECTION, doc);
  await invalidateContentCache(cid);
  return doc;
}

async function cacheGetContent(cid) {
  try {
    const pool = poolForTenant(cid);
    if (!pool?.redis_url && !process.env.REDIS_URL) return null;
    const r = await getRedis(cid);
    const v = await r.get(`lab:${cid}:cache:${CACHE_KEY}`);
    if (!v) return null;
    return JSON.parse(v);
  } catch (e) { console.error('cache get failed:', e.message); return null; }
}
async function cacheSetContent(cid, docs) {
  try {
    const pool = poolForTenant(cid);
    if (!pool?.redis_url && !process.env.REDIS_URL) return;
    const r = await getRedis(cid);
    await r.set(`lab:${cid}:cache:${CACHE_KEY}`, JSON.stringify(docs), { PX: CACHE_TTL_MS });
  } catch (e) { console.error('cache set failed:', e.message); }
}
async function invalidateContentCache(cid) {
  try {
    const r = await getRedis(cid);
    await r.del(`lab:${cid}:cache:${CACHE_KEY}`);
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
          let origin = 'shell';
          try { origin = new URL(url).host; } catch {}
          return { shell: t, origin };
        }
      }
    } catch (e) { console.error('shell fetch failed:', url, e.message); }
  }
  try {
    const t = await fsp.readFile(path.join(ROOT, 'www', 'index.html'), 'utf8');
    if (t.includes('<!--LAB_CONTENT-->')) return { shell: t, origin: 'repo-shell' };
  } catch {}
  return { shell: '<!doctype html><html lang="ar" dir="rtl"><body><div><!--LAB_CONTENT--></div></body></html>', origin: 'builtin' };
}

function renderSiteContent(docs) {
  const style = '<style>.lab-docs{display:grid;gap:12px;margin:16px 0}.lab-doc{background:#fff;border:1px solid #e6e0d4;border-radius:14px;padding:14px 16px;text-align:right}.lab-doc h3{margin:0 0 6px;font-size:16px}.lab-doc p{margin:0;color:#3a3f46;font-size:14px;line-height:1.7}.lab-empty{color:#6b7280;font-size:14px}</style>';
  if (!docs || !docs.length) return style + '<div class="lab-empty">لا يوجد محتوى منشور بعد.</div>';
  return style + '<div class="lab-docs">' + docs.map((d) => `<article class="lab-doc"><h3>${esc(d.title)}</h3><p>${esc(d.text)}</p></article>`).join('') + '</div>';
}

async function provisionCompany(cid) {
  const checks = { at: new Date().toISOString(), shards: {}, redis: { ok: false }, shell: null };
  let allShardsOk = true;
  for (const store of DB_STORES) {
    const n = Number(String(store).split('-')[1]);
    if (!isShardConfigured(n, cid)) { checks.shards[store] = { ok: false, reason: 'not_configured' }; allShardsOk = false; continue; }
    const t0 = Date.now();
    try { await loadShardData(n, cid, 1); checks.shards[store] = { ok: true, ms: Date.now() - t0 }; }
    catch (e) { checks.shards[store] = { ok: false, ms: Date.now() - t0, error: String(e.message || e).slice(0, 140) }; allShardsOk = false; }
  }
  try {
    const r = await getRedis(cid);
    const pong = await r.ping();
    checks.redis = { ok: pong === 'PONG' };
  } catch (e) { checks.redis = { ok: false, error: String(e.message || e).slice(0, 140) }; }
  const sh = await fetchShell(cid);
  checks.shell = { origin: sh.origin };
  return { ok: allShardsOk, checks };
}

async function diagDb() {
  const out = { checkedAt: new Date().toISOString(), publicMode: PUBLIC_MODE, stateInDb: stateEnabled() };
  try { const reg = await readRegistry(); out.registry = { ok: true, companies: Object.keys(reg.companies || {}).length }; }
  catch (e) { out.registry = { ok: false, error: String(e.message || e).slice(0, 200) }; }
  out.shards = {};
  for (const store of DB_STORES) {
    const n = Number(String(store).split('-')[1]);
    if (!isShardConfigured(n, '__diag__')) { out.shards[store] = { configured: false }; continue; }
    const t0 = Date.now();
    try { await loadShardData(n, '__diag__', 1); out.shards[store] = { ok: true, ms: Date.now() - t0 }; }
    catch (e) { out.shards[store] = { ok: false, ms: Date.now() - t0, error: String(e.message || e).slice(0, 160) }; }
  }
  try { const r = await getRedis('__diag__'); out.redis = { ok: (await r.ping()) === 'PONG' }; }
  catch (e) { out.redis = { ok: false, error: String(e.message || e).slice(0, 160) }; }
  const sh = await fetchShell('__diag__');
  out.shell = { origin: sh.origin, siteUrl: siteUrlForTenant('__diag__') || null };
  return out;
}

// ---------- pages ----------
function dashboardBody({ companies, error, notice }) {
  const list = companies.length ? companies.map((c) => `
    <div class="co">
      <div><h3>${esc(c.name || c.id)}</h3><div class="meta">${esc(c.id)}${c.siteTitle ? ' · ' + esc(c.siteTitle) : ''}${c.provisionedAt ? ' · مهيأة' : ' · غير مهيأة'}</div></div>
      <div class="row"><a class="btn alt small" href="/companies/${encodeURIComponent(c.id)}">لوحة الشركة</a><a class="btn small" href="/sites/${encodeURIComponent(c.id)}/" target="_blank">الموقع</a></div>
    </div>`).join('') : '<div class="empty">لا توجد شركات بعد. أضف أول شركة من النموذج أعلاه.</div>';

  return `
  ${error ? `<div class="error">${esc(error)}</div>` : ''}
  ${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
  <h1>الشركات</h1>
  <p class="sub">إدارة الشركات الحقيقية المرتبطة بقواعد البيانات والقشرة.</p>
  <div class="card" style="margin-bottom:18px">
    <h2>إضافة شركة</h2>
    <form method="post" action="/companies">
      <div class="row" style="gap:14px;align-items:flex-end">
        <div style="flex:1;min-width:160px"><label>المعرّف (لاتيني)</label><input name="id" placeholder="مثال: acme" pattern="[a-z][a-z0-9-]{1,30}" required></div>
        <div style="flex:2;min-width:200px"><label>اسم الشركة</label><input name="name" required></div>
        <div style="flex:2;min-width:200px"><label>عنوان الموقع</label><input name="siteTitle"></div>
        <div><button class="btn lime" type="submit">إضافة</button></div>
      </div>
    </form>
  </div>
  <div class="card"><h2>القائمة</h2>${list}</div>`;
}

function companyBody({ c, shards, shellUrl, content, checks, notice, error }) {
  const rows = DB_STORES.map((store) => {
    const n = Number(String(store).split('-')[1]);
    const cfg = isShardConfigured(n, c.id);
    let statusHtml = cfg ? '<span class="badge ok">مهيأة</span>' : '<span class="badge err">غير مهيأة</span>';
    let extra = '';
    if (checks && checks.shards && checks.shards[store]) {
      const r = checks.shards[store];
      if (r.ok) { statusHtml = '<span class="badge ok">متصل</span>'; extra = `${r.ms || 0} ms`; }
      else { statusHtml = '<span class="badge err">تعذّر</span>'; extra = r.reason || r.error || ''; }
    }
    return `<tr><td><code>${esc(store)}</code></td><td>${statusHtml}</td><td class="note">${esc(extra)}</td></tr>`;
  }).join('');

  let redisStatus = '<span class="badge err">غير مهيأة</span>';
  let redisExtra = '';
  if (poolForTenant(c.id)?.redis_url || process.env.REDIS_URL) redisStatus = '<span class="badge ok">مهيأة</span>';
  if (checks && checks.redis) {
    redisStatus = checks.redis.ok ? '<span class="badge ok">متصل</span>' : '<span class="badge err">تعذّر</span>';
    redisExtra = checks.redis.ok ? '' : (checks.redis.error || '');
  }

  const shellStatus = shellUrl ? '<span class="badge ok">محددة</span>' : '<span class="badge err">غير محددة</span>';
  const shellExtra = checks && checks.shell ? ('القشرة: ' + esc(checks.shell.origin)) : '';

  const docs = content.length ? content.map((d) => `<div class="doc"><h3>${esc(d.title)}</h3><p>${esc(d.text)}</p></div>`).join('') : '<div class="empty">لا يوجد محتوى بعد.</div>';

  return `
  ${error ? `<div class="error">${esc(error)}</div>` : ''}
  ${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
  <h1>${esc(c.name || c.id)}</h1>
  <p class="sub">${esc(c.id)} · ${c.provisionedAt ? 'مهيأة ' + esc(c.provisionedAt) : 'لم تُهيَّأ بعد'}</p>

  <div class="card" style="margin-bottom:16px">
    <h2>البيانات</h2>
    <form method="post" action="/companies/${encodeURIComponent(c.id)}/edit">
      <div class="row" style="gap:14px;align-items:flex-end">
        <div style="flex:2;min-width:200px"><label>اسم الشركة</label><input name="name" value="${esc(c.name || '')}" required></div>
        <div style="flex:2;min-width:200px"><label>عنوان الموقع</label><input name="siteTitle" value="${esc(c.siteTitle || '')}"></div>
        <div><button class="btn" type="submit">حفظ</button></div>
      </div>
    </form>
  </div>

  <div class="card" style="margin-bottom:16px">
    <div class="row"><h2 style="margin:0">الخدمات</h2><div class="spacer"></div>
      <form method="get" action="/companies/${encodeURIComponent(c.id)}" style="display:inline"><input type="hidden" name="check" value="1"><button class="btn alt small" type="submit">فحص الاتصال الآن</button></form>
      <form method="post" action="/companies/${encodeURIComponent(c.id)}/provision" style="display:inline"><button class="btn small" type="submit">تهيئة / إعادة تهيئة</button></form>
    </div>
    <table class="svc">
      <tbody>
        ${rows}
        <tr><td><code>cache</code> (Redis)</td><td>${redisStatus}</td><td class="note">${esc(redisExtra)}</td></tr>
        <tr><td><code>site-host</code></td><td>${shellStatus}</td><td class="note">${esc(shellUrl || '')} ${shellExtra}</td></tr>
      </tbody>
    </table>
  </div>

  <div class="card" style="margin-bottom:16px">
    <h2>محتوى الموقع</h2>
    ${docs}
    <form method="post" action="/companies/${encodeURIComponent(c.id)}/content" style="margin-top:12px">
      <label>عنوان</label><input name="title" required>
      <label>نص</label><textarea name="text" required></textarea>
      <div style="margin-top:12px"><button class="btn lime" type="submit">إضافة محتوى</button></div>
    </form>
  </div>

  <div class="row">
    <a class="btn" href="/sites/${encodeURIComponent(c.id)}/" target="_blank">فتح الموقع</a>
    <a class="btn alt" href="/">رجوع للشركات</a>
  </div>`;
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  try {
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'same-origin');
    res.setHeader('content-security-policy', "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    if (req.headers.host !== ALLOWED_HOST || !req.url || !req.url.startsWith('/') || req.url.startsWith('//')) return plain(res, 400, 'عنوان المختبر غير صالح');
    const url = new URL(req.url, 'http://' + ALLOWED_HOST);

    if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true });

    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (origin && origin !== PUBLIC_ORIGIN) return plain(res, 403, 'مصدر الطلب غير مصرح');
    }

    if (url.pathname === '/session/login' && req.method === 'GET') {
      if (currentSession(req)) return redirect(res, '/');
      return html(res, 200, loginPage());
    }
    if (url.pathname === '/session/login' && req.method === 'POST') {
      if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) return plain(res, 415, 'صيغة غير صالحة');
      const form = parseForm(await readBody(req));
      const key = form.key || '';
      const hash = sha256hex(key);
      const entry = loadAccess().find((a) => a.sha256 === hash);
      if (!entry) return html(res, 401, loginPage('مفتاح الدخول غير صحيح.'));
      const token = crypto.randomBytes(32).toString('base64url');
      sessions.set(token, { role: entry.role || 'owner', tenant: entry.tenant || null, expiresAt: Date.now() + SESSION_TTL_MS });
      setSessionCookie(res, token);
      if (entry.role === 'tenant' && entry.tenant) return redirect(res, '/companies/' + encodeURIComponent(entry.tenant));
      return redirect(res, '/');
    }
    if (url.pathname === '/session/logout' && req.method === 'POST') {
      const s = currentSession(req);
      if (s) sessions.delete(s.token);
      clearSessionCookie(res);
      return redirect(res, '/session/login');
    }

    // public site
    const siteMatch = url.pathname.match(/^\/sites\/([a-z0-9-]{1,40})\/?$/);
    if (siteMatch && req.method === 'GET') {
      const cid = siteMatch[1];
      const sh = await fetchShell(cid);
      let docs = await cacheGetContent(cid);
      let cacheHeader = 'hit';
      if (docs === null) {
        cacheHeader = 'miss';
        docs = await listContent(cid);
        await cacheSetContent(cid, docs);
      }
      const out = sh.shell.replace('<!--LAB_CONTENT-->', () => renderSiteContent(docs));
      return html(res, 200, out, { 'x-lab-origin': sh.origin, 'x-lab-cache': cacheHeader });
    }

    const session = currentSession(req);
    if (!session) {
      if (req.method === 'GET') return redirect(res, '/session/login');
      return plain(res, 401, 'يلزم تسجيل الدخول');
    }
    const owner = session.role === 'owner';

    if (url.pathname === '/diag/db' && req.method === 'GET') {
      if (!owner) return plain(res, 404, 'غير موجود');
      return json(res, 200, await diagDb());
    }

    if (owner && url.pathname === '/infrastructure' && req.method === 'GET') {
      const pool = url.searchParams.get('pool') || 'lab';
      const infra = await gatherInfra(pool);
      if (!infra.ok) return plain(res, 404, 'المجمّعة غير موجودة');
      const body = infraBody({ infra, poolName: pool, notice: url.searchParams.get('notice'), error: url.searchParams.get('err') });
      return html(res, 200, pageLayout({ title: 'خريطة الاتصالات', user: session, body }));
    }
    if (owner && url.pathname === '/api/infrastructure' && req.method === 'GET') {
      const pool = url.searchParams.get('pool') || 'lab';
      const infra = await gatherInfra(pool);
      return json(res, infra.ok ? 200 : 404, infra);
    }
    if (owner && url.pathname.startsWith('/infrastructure/') && req.method === 'POST') {
      const m = url.pathname.match(/^\/infrastructure\/(store\/([1-9])\/(save|replace)|redis\/save|site\/save)$/);
      if (m) {
        const f = parseForm(await readBody(req));
        let action = 'unknown', n = null;
        if (m[1].startsWith('store/')) { n = Number(m[2]); action = m[3] === 'replace' ? 'replace_store' : 'save_store'; }
        else if (m[1] === 'redis/save') action = 'save_redis';
        else if (m[1] === 'site/save') action = 'save_site';
        const result = await infraAction({ action, n, f });
        return redirect(res, result.location);
      }
    }

    if (url.pathname === '/' && req.method === 'GET') {
      if (!owner) return redirect(res, '/companies/' + encodeURIComponent(session.tenant));
      let reg;
      try { reg = await readRegistry(); }
      catch (e) { return html(res, 200, pageLayout({ title: 'الشركات', user: session, body: dashboardBody({ companies: [], error: 'تعذّر قراءة الحالة: ' + e.message }) })); }
      const companies = Object.values(reg.companies || {}).sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      const notice = url.searchParams.get('created') ? 'تم إنشاء الشركة.' : '';
      return html(res, 200, pageLayout({ title: 'الشركات', user: session, body: dashboardBody({ companies, notice }) }));
    }

    if (url.pathname === '/companies' && req.method === 'POST') {
      if (!owner) return plain(res, 403, 'غير مصرح');
      if (!String(req.headers['content-type'] || '').startsWith('application/x-www-form-urlencoded')) return plain(res, 415, 'صيغة غير صالحة');
      const f = parseForm(await readBody(req));
      const id = String(f.id || '').trim().toLowerCase();
      const name = String(f.name || '').trim();
      const siteTitle = String(f.siteTitle || '').trim();
      if (!/^[a-z][a-z0-9-]{1,30}$/.test(id)) return html(res, 400, pageLayout({ title: 'الشركات', user: session, body: dashboardBody({ companies: Object.values((await readRegistry()).companies || {}), error: 'المعرّف يجب أن يبدأ بحرف لاتيني ويحتوي حروف/أرقام/شرطات (2-31 حرف).' }) }));
      if (!name) return html(res, 400, pageLayout({ title: 'الشركات', user: session, body: dashboardBody({ companies: Object.values((await readRegistry()).companies || {}), error: 'اسم الشركة مطلوب.' }) }));
      const reg = await readRegistry();
      if (reg.companies[id]) return html(res, 409, pageLayout({ title: 'الشركات', user: session, body: dashboardBody({ companies: Object.values(reg.companies), error: 'المعرّف مستخدم بالفعل.' }) }));
      const company = { id, name, siteTitle, createdAt: new Date().toISOString(), provisionedAt: null };
      reg.companies[id] = company;
      await writeRegistry(reg);
      try {
        const p = await provisionCompany(id);
        if (p.ok) { company.provisionedAt = new Date().toISOString(); await writeRegistry(reg); }
      } catch (e) { console.error('provision failed:', e.message); }
      return redirect(res, '/companies/' + encodeURIComponent(id));
    }

    const companyMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/?$/);
    if (companyMatch && req.method === 'GET') {
      const cid = companyMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const reg = await readRegistry();
      const c = reg.companies[cid];
      if (!c) return plain(res, 404, 'الشركة غير موجودة');
      let checks = null;
      if (url.searchParams.get('check') === '1') {
        try { checks = (await provisionCompany(cid)).checks; } catch (e) { checks = null; }
      }
      let content = [];
      try { content = await listContent(cid); } catch (e) { content = []; }
      const shellUrl = siteUrlForTenant(cid);
      const body = companyBody({ c, shards: DB_STORES, shellUrl, content, checks, notice: checks ? 'تم تنفيذ الفحص.' : '', error: '' });
      return html(res, 200, pageLayout({ title: c.name || cid, user: session, body }));
    }

    const editMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/edit$/);
    if (editMatch && req.method === 'POST') {
      const cid = editMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const f = parseForm(await readBody(req));
      const reg = await readRegistry();
      const c = reg.companies[cid];
      if (!c) return plain(res, 404, 'الشركة غير موجودة');
      c.name = String(f.name || c.name).trim();
      c.siteTitle = String(f.siteTitle || '').trim();
      await writeRegistry(reg);
      return redirect(res, '/companies/' + encodeURIComponent(cid));
    }

    const contentMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/content$/);
    if (contentMatch && req.method === 'POST') {
      const cid = contentMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const f = parseForm(await readBody(req));
      try {
        await addContent(cid, f.title, f.text);
      } catch (e) {
        return plain(res, 500, 'تعذّر حفظ المحتوى: ' + e.message);
      }
      return redirect(res, '/companies/' + encodeURIComponent(cid));
    }

    const provMatch = url.pathname.match(/^\/companies\/([a-z0-9-]{1,40})\/provision$/);
    if (provMatch && req.method === 'POST') {
      const cid = provMatch[1];
      if (!owner && session.tenant !== cid) return plain(res, 404, 'غير موجود');
      const reg = await readRegistry();
      const c = reg.companies[cid];
      if (!c) return plain(res, 404, 'الشركة غير موجودة');
      try {
        const p = await provisionCompany(cid);
        if (p.ok) { c.provisionedAt = new Date().toISOString(); await writeRegistry(reg); }
      } catch (e) { console.error('provision failed:', e.message); }
      return redirect(res, '/companies/' + encodeURIComponent(cid));
    }

    return plain(res, 404, 'غير موجود');
  } catch (e) {
    console.error('request error:', e && e.stack || e);
    try { res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }); res.end('خطأ داخلي'); } catch {}
  }
});

const bindHost = PUBLIC_MODE ? '0.0.0.0' : '127.0.0.1';
server.listen(PORT, bindHost, () => {
  console.log(PUBLIC_MODE ? `hosting-lab listening on ${PUBLIC_ORIGIN}/` : `hosting-lab listening on http://127.0.0.1:${PORT}/`);
});
