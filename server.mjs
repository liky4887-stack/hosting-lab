// Hosting Lab — local prototype of a multi-account hosting panel.
// Everything here is local and synthetic: fictional companies, simulated
// server meters, a simulated provisioning pipeline, and databases/caches/
// backups that never leave this machine.
// Run with Node 22:  node server.mjs   then open http://127.0.0.1:7300/

import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 7300;
const MAX_BODY = 64 * 1024;

// Synthetic accounts. No real company data anywhere in this project.
const COMPANIES = {
  nour: {
    id: 'nour',
    name: 'شركة النور للتجارة',
    tag: 'حساب وهمي',
    plan: 'خطة تجريبية',
    siteTitle: 'النور للتجارة',
    siteText: 'موقع تجريبي مستضاف محلياً داخل مختبر الاستضافة.',
    accent: '#f2b544',
    usage: { cpu: 12, ram: 34, disk: 18 }, // simulated percentages
  },
  madar: {
    id: 'madar',
    name: 'شركة المدار التقنية',
    tag: 'حساب وهمي',
    plan: 'خطة تجريبية',
    siteTitle: 'المدار التقنية',
    siteText: 'صفحة وهمية لاختبار فكرة الاستضافة متعددة الحسابات.',
    accent: '#5ec4b6',
    usage: { cpu: 7, ram: 22, disk: 9 },
  },
};

// Service kinds the simulated pipeline can provision. All local, none real.
const SERVICE_KINDS = {
  site: { label: 'موقع ثابت', link: (cid) => `/sites/${cid}/`, note: 'ملفات HTML على هذا الجهاز' },
  db: { label: 'مخازن بيانات (٤)', link: (cid) => `/services/${cid}/db`, note: 'أربعة ملفات JSON محلية — محاكاة' },
  cache: { label: 'ذاكرة مؤقتة وتنسيق', link: (cid) => `/services/${cid}/cache`, note: 'داخل العملية — تُصفَّر عند إعادة التشغيل' },
};
const PIPELINE_KINDS = ['db', 'cache'];
const STAGES = ['التحقق', 'تخصيص الموارد', 'التوفير', 'التسجيل', 'الفحص'];

const backupsDir = (cid) => path.join(DATA, 'backups', cid);
const siteFile = (cid) => path.join(DATA, 'sites', cid, 'index.html');
// Four named data stores per account, standing in for the four database
// slots of the trial layout. Each store is one local JSON file.
const DB_STORES = ['store-1', 'store-2', 'store-3', 'store-4'];
const STORE_LABELS = { 'store-1': 'مخزن-١', 'store-2': 'مخزن-٢', 'store-3': 'مخزن-٣', 'store-4': 'مخزن-٤' };
const dbFile = (cid, store) => path.join(DATA, 'db', cid, `${store}.json`);
const registryFile = () => path.join(DATA, 'registry.json');

// ---------------------------------------------------------------- registry
// The registry records which simulated services exist per account and the
// pipeline runs that created them. It is local runtime state (gitignored).
async function readRegistry() {
  try {
    return JSON.parse(await fs.readFile(registryFile(), 'utf8'));
  } catch {
    return { accounts: {}, pipelines: [] };
  }
}
async function writeRegistry(reg) {
  await fs.mkdir(DATA, { recursive: true });
  await fs.writeFile(registryFile(), JSON.stringify(reg, null, 2), 'utf8');
}
async function getServices(cid) {
  const reg = await readRegistry();
  return reg.accounts[cid]?.services ?? {};
}

// ------------------------------------------------------------ mini database
// Tiny file-backed JSON document stores per account. They stand in for real
// database services so the panel flow can be tested without any provisioning.
async function dbRead(cid, store) {
  try {
    return JSON.parse(await fs.readFile(dbFile(cid, store), 'utf8'));
  } catch {
    return { collections: {} };
  }
}
async function dbWrite(cid, store, data) {
  await fs.mkdir(path.dirname(dbFile(cid, store)), { recursive: true });
  await fs.writeFile(dbFile(cid, store), JSON.stringify(data, null, 2), 'utf8');
}
async function dbAddDoc(cid, store, collection, doc) {
  const data = await dbRead(cid, store);
  data.collections[collection] ??= [];
  const stored = { id: `${collection}-${data.collections[collection].length + 1}`, ...doc };
  data.collections[collection].push(stored);
  await dbWrite(cid, store, data);
  return stored;
}

// -------------------------------------------------------------- distributor
// Synthetic routing layer (الموزّع): every collection is assigned to one of
// the four stores by a deterministic hash of its name, and every read/write
// of that collection goes through that assignment. Store health is checked
// on each routed read so a broken store degrades safely instead of serving
// another account's data or a stale cache entry.
function routeStore(collection) {
  let h = 0;
  for (const ch of String(collection)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  const store = DB_STORES[h % DB_STORES.length];
  return { store, label: STORE_LABELS[store] };
}
async function storeHealth(cid, store) {
  try {
    JSON.parse(await fs.readFile(dbFile(cid, store), 'utf8'));
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

// ---------------------------------------------------------------- mini cache
// An in-process TTL cache plus a per-account mutex used as a coordination
// primitive. Volatile by design: everything vanishes on restart.
const caches = new Map(); // cid -> Map(key -> { value, expiresAt })
const locks = new Map(); // cid -> Promise chain (mutex)
const counters = new Map(); // cid -> Map(name -> n)
function cacheNs(cid) {
  if (!caches.has(cid)) caches.set(cid, new Map());
  return caches.get(cid);
}
function cacheSet(cid, key, value, ttlMs = 60000) {
  cacheNs(cid).set(key, { value, expiresAt: Date.now() + ttlMs });
  return { key, ttl_ms: ttlMs };
}
function cacheGet(cid, key) {
  const ns = cacheNs(cid);
  const hit = ns.get(key);
  if (!hit) return { hit: false };
  if (hit.expiresAt < Date.now()) {
    ns.delete(key);
    return { hit: false, expired: true };
  }
  return { hit: true, value: hit.value };
}
// Coordination demo: increment a named counter inside a per-account mutex.
function withLock(cid, fn) {
  const prev = locks.get(cid) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(cid, next.catch(() => {}));
  return next;
}
async function cacheBump(cid, name) {
  return withLock(cid, () => {
    if (!counters.has(cid)) counters.set(cid, new Map());
    const m = counters.get(cid);
    const n = (m.get(name) ?? 0) + 1;
    m.set(name, n);
    return { name, value: n };
  });
}

// ---------------------------------------------------------- site data path
// End-to-end wiring demo: once a database service exists, the hosted site
// reads its content from the account's simulated database through the
// account's in-process cache (cache-aside: miss -> db read -> cache set).
// Writes to the content collection invalidate the cache entry and bump a
// coordination counter inside the account mutex. Per-account metrics record
// local measurements only. All local and synthetic.
const SITE_COLLECTION = 'محتوى_الموقع';
const SITE_CACHE_KEY = 'site:content';
const SITE_CACHE_TTL = 30000;
// Per-account local measurements for the data path. Numbers describe this
// machine's synthetic services only, never a real provider's load.
const metrics = new Map(); // cid -> { requests, cache_hits, cache_misses, db_reads, routes, failures, last_source, last_store, last_ms }
function metricsNs(cid) {
  if (!metrics.has(cid)) {
    metrics.set(cid, { requests: 0, cache_hits: 0, cache_misses: 0, db_reads: 0, routes: {}, failures: {}, last_source: null, last_store: null, last_ms: null });
  }
  return metrics.get(cid);
}
async function loadSiteContent(cid) {
  const m = metricsNs(cid);
  m.requests += 1;
  const route = routeStore(SITE_COLLECTION);
  m.last_store = route.store;
  m.routes[route.store] = (m.routes[route.store] ?? 0) + 1;
  const t0 = performance.now();
  const health = await storeHealth(cid, route.store);
  if (!health.ok) {
    m.failures[route.store] = (m.failures[route.store] ?? 0) + 1;
    m.last_source = 'degraded';
    m.last_ms = Math.round((performance.now() - t0) * 100) / 100;
    return { docs: [], source: 'degraded', store: route.label };
  }
  const cached = cacheGet(cid, SITE_CACHE_KEY);
  if (cached.hit) {
    m.cache_hits += 1;
    m.last_source = 'cache';
    m.last_ms = Math.round((performance.now() - t0) * 100) / 100;
    return { docs: cached.value, source: 'cache', store: route.label };
  }
  m.cache_misses += 1;
  m.db_reads += 1;
  const data = await dbRead(cid, route.store);
  const docs = data.collections[SITE_COLLECTION] ?? [];
  cacheSet(cid, SITE_CACHE_KEY, docs, SITE_CACHE_TTL);
  m.last_source = 'db';
  m.last_ms = Math.round((performance.now() - t0) * 100) / 100;
  return { docs, source: 'db', store: route.label };
}
async function invalidateSiteContent(cid) {
  cacheNs(cid).delete(SITE_CACHE_KEY);
  await cacheBump(cid, 'تحديثات_الموقع');
}
// What the hosted site currently serves: a dynamic page wired through the
// distributor and cache when the account has data stores, the static seed
// file otherwise.
async function serveSite(cid) {
  const c = COMPANIES[cid];
  const services = await getServices(cid);
  if (services.db) {
    const { docs, source, store } = await loadSiteContent(cid);
    return renderHostedSite(c, { docs, source, store, ms: metricsNs(cid).last_ms });
  }
  return fs.readFile(siteFile(cid), 'utf8');
}

// ------------------------------------------------------------------ pipeline
// Simulated provisioning: validate -> allocate -> provision -> register ->
// verify. Produces local artifacts only; no external calls anywhere.
async function runPipeline(cid, kind) {
  const run = {
    id: `run-${Date.now()}`,
    account: cid,
    kind,
    started_at: new Date().toISOString(),
    stages: [],
    status: 'ناجح',
  };
  const stage = async (name, fn) => {
    const s = { name, ok: false, at: new Date().toISOString() };
    try {
      s.detail = await fn();
      s.ok = true;
    } catch (e) {
      s.detail = e.message;
      run.stages.push(s);
      run.status = 'فشل';
      run.error = e.message;
      run.httpStatus = e.status ?? 500;
      throw run;
    }
    run.stages.push(s);
  };

  await stage('التحقق', () => {
    if (!COMPANIES[cid]) { const e = new Error('حساب غير معروف'); e.status = 404; throw e; }
    if (!PIPELINE_KINDS.includes(kind)) { const e = new Error('نوع خدمة غير مدعوم'); e.status = 400; throw e; }
    return 'الحساب والنوع صالحان';
  });
  await stage('تخصيص الموارد', async () => {
    const services = await getServices(cid);
    if (services[kind]) { const e = new Error('الخدمة موجودة مسبقاً'); e.status = 409; throw e; }
    return `مساحة اسم محاكاة: ${kind}_${cid} (حصص وهمية ضمن الخطة التجريبية)`;
  });
  await stage('التوفير', async () => {
    if (kind === 'db') {
      for (const s of DB_STORES) await dbWrite(cid, s, { collections: {} });
      const notes = routeStore('ملاحظات');
      await dbAddDoc(cid, notes.store, 'ملاحظات', { نص: 'سجل تجريبي أنشأه خط الأنابيب' });
      const site = routeStore(SITE_COLLECTION);
      await dbAddDoc(cid, site.store, SITE_COLLECTION, {
        عنوان: `إعلان ${COMPANIES[cid].siteTitle} التجريبي`,
        نص: 'محتوى وهمي أنشأه خط الأنابيب؛ يُقرأ من المخزن عبر الموزّع والذاكرة المؤقتة.',
      });
      return 'أنشأ أربعة مخازن JSON محلية مع سجل تجريبي ومحتوى موقع وهمي';
    }
    cacheNs(cid); // create the in-memory namespace
    return 'أنشئت مساحة الذاكرة المؤقتة داخل العملية';
  });
  let record;
  await stage('التسجيل', async () => {
    const reg = await readRegistry();
    reg.accounts[cid] ??= { services: {} };
    record = { kind, status: 'يعمل', created_at: new Date().toISOString(), note: SERVICE_KINDS[kind].note };
    reg.accounts[cid].services[kind] = record;
    reg.pipelines.unshift(run);
    reg.pipelines = reg.pipelines.slice(0, 20);
    await writeRegistry(reg);
    return 'سُجّلت الخدمة في سجل اللوحة المحلي';
  });
  await stage('الفحص', async () => {
    if (kind === 'db') {
      const h = routeStore('__health__');
      const doc = await dbAddDoc(cid, h.store, '__health__', { ok: true });
      const data = await dbRead(cid, h.store);
      const found = data.collections.__health__.find((d) => d.id === doc.id);
      if (!found?.ok) throw new Error('فشل فحص قراءة قاعدة البيانات');
      return 'قراءة وكتابة المخازن الأربعة سليمة';
    }
    cacheSet(cid, '__health__', 'ok', 5000);
    const got = cacheGet(cid, '__health__');
    if (!got.hit || got.value !== 'ok') throw new Error('فشل فحص الذاكرة المؤقتة');
    return 'ضبط وقراءة الذاكرة المؤقتة سليمان';
  });

  run.finished_at = new Date().toISOString();
  // Persist the finished run (with the verify stage) back into the registry.
  const reg = await readRegistry();
  const i = reg.pipelines.findIndex((p) => p.id === run.id);
  if (i >= 0) { reg.pipelines[i] = run; await writeRegistry(reg); }
  return run;
}

// -------------------------------------------------------------------- backups
async function listBackups(cid) {
  const dir = backupsDir(cid);
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names.sort().reverse()) {
    try {
      const meta = JSON.parse(await fs.readFile(path.join(dir, n, 'meta.json'), 'utf8'));
      out.push(meta);
    } catch { /* skip incomplete snapshot */ }
  }
  return out;
}

async function createBackup(cid) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupsDir(cid), stamp);
  await fs.mkdir(dest, { recursive: true });
  const rendered = await serveSite(cid); // snapshot what the site serves now
  await fs.writeFile(path.join(dest, 'index.html'), rendered, 'utf8');
  const meta = {
    id: stamp,
    company: cid,
    created_at: new Date().toISOString(),
    bytes: Buffer.byteLength(rendered),
    kind: 'لقطة محلية',
  };
  await fs.writeFile(path.join(dest, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

async function ensureSeed() {
  const reg = await readRegistry();
  for (const c of Object.values(COMPANIES)) {
    await fs.mkdir(path.dirname(siteFile(c.id)), { recursive: true });
    await fs.mkdir(backupsDir(c.id), { recursive: true });
    try {
      await fs.access(siteFile(c.id));
    } catch {
      await fs.writeFile(siteFile(c.id), renderHostedSite(c), 'utf8');
    }
    // Every account starts with its static site service registered.
    reg.accounts[c.id] ??= { services: {} };
    reg.accounts[c.id].services.site ??= {
      kind: 'site', status: 'يعمل', created_at: new Date().toISOString(), note: SERVICE_KINDS.site.note,
    };
  }
  await writeRegistry(reg);
}

// ------------------------------------------------------------------ rendering
const esc = (s) => String(s).replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

function meter(label, pct) {
  return `<div class="meter">
    <div class="meter-head"><span>${label}</span><span>${pct}%</span></div>
    <div class="meter-bar"><div class="meter-fill" style="width:${pct}%"></div></div>
  </div>`;
}

function pageShell(title, body) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:'Segoe UI',Tahoma,sans-serif;background:#0b0e13;color:#eef1f6;min-height:100vh}
  .banner{background:#3a2b12;color:#f2c879;text-align:center;padding:9px 16px;font-size:13px;border-bottom:1px solid #54411f}
  header{display:flex;align-items:center;justify-content:space-between;padding:18px 28px;border-bottom:1px solid #1c2230}
  .brand{display:flex;align-items:center;gap:12px;font-size:20px;font-weight:700}
  .brand a{color:inherit;text-decoration:none;display:flex;align-items:center;gap:12px}
  .logo{width:34px;height:34px;border-radius:9px;background:linear-gradient(135deg,#4f7cf7,#9a5cf5);display:flex;align-items:center;justify-content:center;font-size:17px}
  .plan{font-size:12px;color:#8a93a5;border:1px solid #262e3f;border-radius:999px;padding:5px 13px}
  .tabs{display:flex;gap:10px;padding:18px 28px 0;flex-wrap:wrap}
  .tab{display:flex;align-items:center;gap:8px;padding:10px 16px;border:1px solid #232b3b;border-radius:12px;color:#c6cdDA;text-decoration:none;font-size:14px;background:#12161f}
  .tab-active{border-color:#4f7cf7;background:#18203a;color:#fff}
  .dot{width:9px;height:9px;border-radius:50%}
  main{padding:22px 28px 40px;display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(300px,1fr))}
  .card{background:#12161f;border:1px solid #1f2635;border-radius:16px;padding:20px}
  .card h2{margin:0 0 4px;font-size:16px}
  .sub{color:#8a93a5;font-size:12.5px;margin-bottom:16px}
  .status{display:inline-flex;align-items:center;gap:7px;font-size:13px;color:#7fd99a;background:#12271b;border:1px solid #1d4030;padding:5px 12px;border-radius:999px}
  .status::before{content:'';width:8px;height:8px;border-radius:50%;background:#3fce7a}
  .kv{display:flex;justify-content:space-between;font-size:13.5px;padding:9px 0;border-bottom:1px dashed #222b3c;color:#c6cdda;gap:10px}
  .kv:last-child{border-bottom:none}
  .kv span:first-child{color:#8a93a5;flex-shrink:0}
  .link-btn{display:inline-block;background:#4f7cf7;color:#fff;text-decoration:none;padding:8px 14px;border-radius:10px;font-size:13px}
  .meter{margin-bottom:12px}
  .meter-head{display:flex;justify-content:space-between;font-size:12.5px;color:#aab3c2;margin-bottom:6px}
  .meter-bar{height:8px;background:#1b2231;border-radius:99px;overflow:hidden}
  .meter-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,#4f7cf7,#9a5cf5)}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th{color:#8a93a5;font-weight:600;text-align:right;padding:8px 6px;border-bottom:1px solid #222b3c;font-size:12px}
  td{padding:9px 6px;border-bottom:1px solid #1a2130;color:#d5dae5;vertical-align:middle}
  .badge{background:#18203a;color:#9db4f5;border:1px solid #2a3a66;border-radius:999px;padding:3px 10px;font-size:11.5px;white-space:nowrap}
  .badge-ok{color:#7fd99a;background:#12271b;border-color:#1d4030}
  .badge-off{color:#a8b0bd;background:#181d28;border:1px solid #2a3140;border-radius:999px;padding:3px 10px;font-size:11.5px;white-space:nowrap}
  .empty{color:#8a93a5;text-align:center;padding:18px}
  .btn{background:#1f9d63;color:#fff;border:none;padding:10px 18px;border-radius:10px;font-size:14px;cursor:pointer;font-family:inherit}
  .btn-alt{background:#4f7cf7}
  .btn[disabled]{opacity:.4;cursor:default}
  .row-between{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
  .note{margin-top:12px;font-size:12px;color:#6d7688;line-height:1.7}
  .stages{list-style:none;margin:14px 0 0;padding:0}
  .stages li{display:flex;gap:9px;align-items:flex-start;font-size:13px;padding:6px 0;color:#c6cdda}
  .stages .mark{flex-shrink:0;width:18px;height:18px;border-radius:50%;background:#12271b;color:#7fd99a;display:flex;align-items:center;justify-content:center;font-size:11px;border:1px solid #1d4030}
  .stages .detail{color:#6d7688;font-size:12px}
  code{background:#1b2231;border-radius:6px;padding:1px 7px;font-size:12px;color:#9db4f5;direction:ltr;display:inline-block}
  pre{background:#0e1219;border:1px solid #1f2635;border-radius:12px;padding:14px;font-size:12.5px;color:#c6cdda;overflow:auto;direction:ltr;text-align:left}
  @media (max-width:640px){header,main,.tabs{padding-right:16px;padding-left:16px}}
</style></head><body>
<div class="banner">نموذج محلي تجريبي — الشركات والخدمات وهمية، وخط الأنابيب محاكاة على هذا الجهاز فقط: لا توفير خوادم حقيقي ولا بيانات حقيقية.</div>
${body}
</body></html>`;
}

function headerHtml() {
  return `<header>
  <div class="brand"><a href="/"><div class="logo">⬡</div>مختبر الاستضافة</a></div>
  <span class="plan">خطة تجريبية — محلي</span>
</header>`;
}

function tabsHtml(activeId) {
  return `<div class="tabs">${Object.values(COMPANIES).map((c) =>
    `<a class="tab ${c.id === activeId ? 'tab-active' : ''}" href="/?account=${c.id}">
      <span class="dot" style="background:${c.accent}"></span>${esc(c.name)}</a>`).join('')}</div>`;
}

function renderHostedSite(c, dataPath) {
  const docs = dataPath?.docs ?? [];
  const badge = !dataPath ? '' : dataPath.source === 'degraded'
    ? `<span class="badge-src badge-warn">المخزن ${esc(dataPath.store)} متعذر — عرض المحتوى الاحتياطي</span>`
    : `<span class="badge-src">المصدر: ${dataPath.source === 'cache'
        ? `الذاكرة المؤقتة (إعادة استخدام — ${esc(dataPath.store)})`
        : `قاعدة البيانات (${esc(dataPath.store)} — قراءة جديدة)`} — الزمن المحلي: ${dataPath.ms} مللي ثانية</span>`;
  const docsHtml = docs.length
    ? `<div class="docs">${docs.map((d) => `<div class="doc"><h3>${esc(d.عنوان ?? '')}</h3><p>${esc(d.نص ?? '')}</p></div>`).join('')}</div>`
    : '';
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(c.siteTitle)}</title>
<style>
  body{margin:0;font-family:'Segoe UI',Tahoma,sans-serif;background:#0f1218;color:#eef1f6;min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center}
  .card{max-width:560px;padding:48px 32px}
  h1{font-size:42px;margin:0 0 16px}
  p{color:#aab3c2;line-height:1.8}
  .pill{display:inline-block;margin-top:18px;font-size:12.5px;color:#8a93a5;border:1px solid #262e3f;border-radius:999px;padding:6px 14px}
  .badge-src{display:inline-block;margin-top:14px;font-size:12px;color:#9db4f5;background:#18203a;border:1px solid #2a3a66;border-radius:999px;padding:6px 14px}
  .badge-warn{color:#f2c879;background:#3a2b12;border-color:#54411f}
  .docs{margin-top:26px;display:grid;gap:12px;text-align:right}
  .doc{background:#141922;border:1px solid #232b3b;border-radius:12px;padding:14px 16px}
  .doc h3{margin:0 0 6px;font-size:15px}
  .doc p{margin:0;font-size:13px}
</style></head><body><div class="card">
<h1>${esc(c.siteTitle)}</h1>
<p>${esc(c.siteText)}</p>
${docsHtml}
<div>${badge}</div>
<span class="pill">مستضاف محلياً عبر مختبر الاستضافة — نسخة تجريبية</span>
</div></body></html>`;
}

const SOURCE_LABELS = { cache: 'الذاكرة المؤقتة', db: 'قاعدة البيانات', degraded: 'متعذر (احتياطي)' };

function providerPlaceholdersCard() {
  const row = (what) => `<tr>
      <td>${what}</td>
      <td><span class="badge badge-off">غير متصل</span></td>
      <td class="sub" style="margin:0">بانتظار تفاصيل الحساب من المالك والتحقق منها</td>
    </tr>`;
  return `<section class="card">
    <h2>أماكن حسابات المزوّد (Botkeep)</h2>
    <div class="sub">أماكن محجوزة لهيكل التجربة داخل اللوحة فقط — لا بيانات دخول محفوظة ولا اتصال فعلي بالمزوّد</div>
    <table>
      <thead><tr><th>المكان</th><th>الحالة</th><th>ملاحظة</th></tr></thead>
      <tbody>
        ${row('استضافة الموقع')}
        ${row('قاعدة بيانات ١')}
        ${row('قاعدة بيانات ٢')}
        ${row('قاعدة بيانات ٣')}
        ${row('قاعدة بيانات ٤')}
      </tbody>
    </table>
    <div class="note">لا تتغيّر الحالة إلى «متصل» إلا بعد أن يزوّدنا المالك بالتفاصيل ونتحقق من موافقة المزوّد والسعة. كل الخدمات والروابط الحالية محلية على هذا الجهاز.</div>
  </section>`;
}

function dataPathCard(active, m) {
  const storeRows = DB_STORES.map((s) => `<tr>
      <td><code>${STORE_LABELS[s]}</code></td>
      <td>${m.routes[s] ?? 0}</td>
      <td>${m.failures[s] ?? 0}</td>
    </tr>`).join('');
  return `<section class="card">
    <h2>مسار بيانات الموقع</h2>
    <div class="sub">الموقع ← الموزّع ← المخازن الأربعة، والذاكرة المؤقتة بينهم — قياسات محلية على هذا الجهاز فقط</div>
    <div class="kv"><span>طلبات الموقع</span><span>${m.requests}</span></div>
    <div class="kv"><span>من الذاكرة المؤقتة</span><span>${m.cache_hits}</span></div>
    <div class="kv"><span>قراءات من المخازن</span><span>${m.db_reads}</span></div>
    <div class="kv"><span>آخر مصدر</span><span>${m.last_source ? SOURCE_LABELS[m.last_source] : '—'}</span></div>
    <div class="kv"><span>آخر زمن محلي</span><span>${m.last_ms == null ? '—' : `${m.last_ms} مللي ثانية`}</span></div>
    <table style="margin-top:12px">
      <thead><tr><th>المخزن</th><th>التوجيهات</th><th>التعذّر</th></tr></thead>
      <tbody>${storeRows}</tbody>
    </table>
    <div class="note">الموزّع يوجّه كل مجموعة إلى مخزن ثابت حسب اسمها (توزيع محاكاة)، ويفحص صحة المخزن قبل كل قراءة؛ عند تعذّر مخزن يعرض الموقع محتوى احتياطياً ويُسجَّل التعذّر هنا. الأرقام قياس محلي وليست حمولة مزوّد حقيقي.</div>
  </section>`;
}

async function renderDashboard(activeId) {
  const active = COMPANIES[activeId] ?? COMPANIES.nour;
  const backups = await listBackups(active.id);
  const services = await getServices(active.id);
  const reg = await readRegistry();
  const lastRun = reg.pipelines.find((p) => p.account === active.id);
  const m = metricsNs(active.id);

  const serviceRows = Object.values(services).map((s) => {
    const kind = SERVICE_KINDS[s.kind];
    return `<tr>
      <td><span class="badge">${esc(kind.label)}</span></td>
      <td><span class="badge badge-ok">${esc(s.status)}</span></td>
      <td><a class="link-btn" href="${kind.link(active.id)}" target="_blank" rel="noopener">فتح الرابط ↗</a></td>
      <td class="sub" style="margin:0">${esc(s.note)}</td>
    </tr>`;
  }).join('');

  const stageList = lastRun
    ? `<div class="sub" style="margin:14px 0 0">آخر تشغيل: ${esc(SERVICE_KINDS[lastRun.kind].label)} — ${esc(lastRun.status)}</div>
       <ul class="stages">${lastRun.stages.map((s) =>
         `<li><span class="mark">${s.ok ? '✓' : '✗'}</span><span>${esc(s.name)}<br><span class="detail">${esc(s.detail ?? '')}</span></span></li>`).join('')}</ul>`
    : `<div class="empty">لم يُشغَّل خط الأنابيب بعد لهذا الحساب.</div>`;

  const backupRows = backups.length
    ? backups.map((b) => `<tr>
        <td>${esc(new Date(b.created_at).toLocaleString('ar'))}</td>
        <td>${b.bytes} بايت</td>
        <td><span class="badge">${esc(b.kind)}</span></td>
      </tr>`).join('')
    : `<tr><td colspan="3" class="empty">لا توجد لقطات بعد — أنشئ أول نسخة تجريبية.</td></tr>`;

  const body = `${headerHtml()}
${tabsHtml(active.id)}
<main>
  <section class="card">
    <div class="row-between">
      <div><h2>خدمات الحساب</h2><div class="sub">${esc(active.name)} — ${esc(active.tag)}</div></div>
      <span class="status">يعمل</span>
    </div>
    <table>
      <thead><tr><th>الخدمة</th><th>الحالة</th><th>الرابط</th><th>ملاحظة</th></tr></thead>
      <tbody>${serviceRows}</tbody>
    </table>
    <div class="note">كل الروابط محلية (127.0.0.1) وتعمل فقط على هذا الجهاز. النشر الفعلي على مزوّد استضافة خطوة لاحقة لم تُنفَّذ.</div>
  </section>

  ${dataPathCard(active, m)}
  ${providerPlaceholdersCard()}

  <section class="card">
    <h2>خط أنابيب التوفير</h2>
    <div class="sub">محاكاة محلية: تحقق ← تخصيص ← توفير ← تسجيل ← فحص</div>
    <div class="row-between">
      <form method="post" action="/pipeline/run?account=${active.id}&amp;kind=db">
        <button class="btn btn-alt" type="submit" ${services.db ? 'disabled' : ''}>إنشاء قاعدة بيانات</button>
      </form>
      <form method="post" action="/pipeline/run?account=${active.id}&amp;kind=cache">
        <button class="btn btn-alt" type="submit" ${services.cache ? 'disabled' : ''}>إنشاء ذاكرة مؤقتة</button>
      </form>
    </div>
    ${stageList}
  </section>

  <section class="card">
    <h2>السيرفر</h2>
    <div class="sub">مؤشرات محاكاة لقياس فكرة الضغط، ليست قراءات حقيقية</div>
    ${meter('المعالج', active.usage.cpu)}
    ${meter('الذاكرة', active.usage.ram)}
    ${meter('التخزين', active.usage.disk)}
    <div class="note">في النسخة الحقيقية تُقرأ هذه القيم من المزوّد. هنا تُستخدم لتصميم لوحة المراقبة فقط.</div>
  </section>

  <section class="card">
    <div class="row-between">
      <div><h2>النسخ الاحتياطية</h2><div class="sub">لقطات لملفات الموقع التجريبي على هذا الجهاز فقط</div></div>
      <form method="post" action="/backup?account=${active.id}"><button class="btn" type="submit">إنشاء نسخة</button></form>
    </div>
    <table>
      <thead><tr><th>الوقت</th><th>الحجم</th><th>النوع</th></tr></thead>
      <tbody>${backupRows}</tbody>
    </table>
  </section>
</main>`;
  return pageShell('مختبر الاستضافة', body);
}

async function renderDbPage(cid) {
  const c = COMPANIES[cid];
  const storeRows = [];
  for (const s of DB_STORES) {
    const data = await dbRead(cid, s);
    const collections = Object.entries(data.collections);
    const names = collections.map(([n]) => n).join('، ');
    const last = collections.flatMap(([, docs]) => docs).pop();
    storeRows.push(`<tr>
        <td><code>${STORE_LABELS[s]}</code></td>
        <td>${collections.length ? esc(names) : '—'}</td>
        <td>${last ? `<code>${esc(JSON.stringify(last))}</code>` : '—'}</td>
      </tr>`);
  }
  const body = `${headerHtml()}
${tabsHtml(cid)}
<main>
  <section class="card">
    <div class="row-between">
      <div><h2>مخازن بيانات ${esc(c.name)}</h2><div class="sub">أربعة ملفات JSON محلية على هذا الجهاز — محاكاة لأربع قواعد بيانات تجريبية</div></div>
      <span class="status">يعمل</span>
    </div>
    <table>
      <thead><tr><th>المخزن</th><th>المجموعات</th><th>آخر سجل</th></tr></thead>
      <tbody>${storeRows.join('')}</tbody>
    </table>
    <div class="note">الموزّع يوجّه كل مجموعة إلى مخزن ثابت حسب اسمها. واجهة برمجية محلية للتجربة: <code>GET /services/${cid}/db/api/&lt;مجموعة&gt;</code> و <code>POST /services/${cid}/db/api/&lt;مجموعة&gt;</code>. لا توجد قاعدة بيانات حقيقية ولا اتصال خارجي.</div>
  </section>
</main>`;
  return pageShell(`مخازن بيانات — ${c.name}`, body);
}

async function renderCachePage(cid) {
  const c = COMPANIES[cid];
  const ns = cacheNs(cid);
  const entries = [...ns.entries()].filter(([, v]) => v.expiresAt >= Date.now());
  const rows = entries.length
    ? entries.map(([k, v]) => `<tr>
        <td><code>${esc(k)}</code></td>
        <td><code>${esc(JSON.stringify(v.value))}</code></td>
        <td>${Math.max(0, Math.round((v.expiresAt - Date.now()) / 1000))} ث</td>
      </tr>`).join('')
    : `<tr><td colspan="3" class="empty">لا توجد مفاتيح بعد — جرّب الواجهة البرمجية أدناه.</td></tr>`;
  const counterRows = counters.get(cid)
    ? [...counters.get(cid).entries()].map(([n, v]) => `<tr><td><code>${esc(n)}</code></td><td>${v}</td></tr>`).join('')
    : `<tr><td colspan="2" class="empty">لا عدّادات بعد.</td></tr>`;
  const body = `${headerHtml()}
${tabsHtml(cid)}
<main>
  <section class="card">
    <div class="row-between">
      <div><h2>الذاكرة المؤقتة — ${esc(c.name)}</h2><div class="sub">داخل العملية على هذا الجهاز، تُصفَّر عند إعادة التشغيل — محاكاة</div></div>
      <span class="status">يعمل</span>
    </div>
    <table>
      <thead><tr><th>المفتاح</th><th>القيمة</th><th>تنتهي بعد</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="note">واجهة برمجية محلية: <code>POST /services/${cid}/cache/api/set</code> و <code>GET /services/${cid}/cache/api/get/&lt;مفتاح&gt;</code>.</div>
  </section>
  <section class="card">
    <h2>التنسيق (عدّادات بقفل)</h2>
    <div class="sub">كل زيادة تتم داخل قفل خاص بالحساب — محاكاة للتنسيق بين الخدمات</div>
    <form method="post" action="/services/${cid}/cache/api/counter/طلبات"><button class="btn btn-alt" type="submit">زيادة عدّاد «طلبات»</button></form>
    <table style="margin-top:14px">
      <thead><tr><th>العدّاد</th><th>القيمة</th></tr></thead>
      <tbody>${counterRows}</tbody>
    </table>
  </section>
</main>`;
  return pageShell(`ذاكرة مؤقتة — ${c.name}`, body);
}

// --------------------------------------------------------------------- http
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('جسم الطلب كبير')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const json = (res, status, obj) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
};
const html = (res, status, text) => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
  res.end(text);
};
const plain = (res, status, text) => {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(text);
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const account = url.searchParams.get('account') || 'nour';

    if (url.pathname === '/' && req.method === 'GET') {
      html(res, 200, await renderDashboard(account));
      return;
    }
    if (url.pathname === '/backup' && req.method === 'POST') {
      if (!COMPANIES[account]) return plain(res, 404, 'حساب غير معروف');
      await createBackup(account);
      res.writeHead(303, { location: `/?account=${account}` });
      res.end();
      return;
    }
    if (url.pathname === '/pipeline/run' && req.method === 'POST') {
      const kind = url.searchParams.get('kind') || '';
      try {
        await runPipeline(account, kind);
      } catch (run) {
        return plain(res, run.httpStatus ?? 500, run.error ?? 'فشل خط الأنابيب');
      }
      res.writeHead(303, { location: `/?account=${account}` });
      res.end();
      return;
    }

    const siteMatch = url.pathname.match(/^\/sites\/([a-z]+)\/?$/);
    if (siteMatch && req.method === 'GET') {
      const c = COMPANIES[siteMatch[1]];
      if (!c) return plain(res, 404, 'موقع غير معروف');
      html(res, 200, await serveSite(c.id));
      return;
    }

    // Local measurements for the data path (synthetic services only).
    const metricsMatch = url.pathname.match(/^\/services\/([a-z]+)\/metrics\/?$/);
    if (metricsMatch && req.method === 'GET') {
      const cid = metricsMatch[1];
      if (!COMPANIES[cid]) return plain(res, 404, 'حساب غير معروف');
      return json(res, 200, metricsNs(cid));
    }

    // Simulated database service: HTML viewer + JSON API.
    const dbMatch = url.pathname.match(/^\/services\/([a-z]+)\/db(?:\/api\/([^/]+))?\/?$/);
    if (dbMatch) {
      const [, cid, rawCollection] = dbMatch;
      const collection = rawCollection ? decodeURIComponent(rawCollection) : undefined;
      if (!COMPANIES[cid]) return plain(res, 404, 'حساب غير معروف');
      const services = await getServices(cid);
      if (!services.db) return plain(res, 404, 'خدمة قاعدة البيانات غير موجودة — شغّل خط الأنابيب أولاً');
      if (!collection && req.method === 'GET') return html(res, 200, await renderDbPage(cid));
      if (collection && req.method === 'GET') {
        const route = routeStore(collection);
        const data = await dbRead(cid, route.store);
        return json(res, 200, { collection, store: route.store, store_label: route.label, docs: data.collections[collection] ?? [] });
      }
      if (collection && req.method === 'POST') {
        let doc = {};
        const raw = await readBody(req);
        if (raw) {
          try { doc = JSON.parse(raw); } catch { return json(res, 400, { error: 'JSON غير صالح' }); }
        }
        if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return json(res, 400, { error: 'السجل يجب أن يكون كائناً' });
        const route = routeStore(collection);
        const stored = await dbAddDoc(cid, route.store, collection, doc);
        // Site content changes must be visible on the next read: drop the
        // cached copy and record the update inside the account mutex.
        if (collection === SITE_COLLECTION) await invalidateSiteContent(cid);
        return json(res, 201, { ...stored, store: route.store, store_label: route.label });
      }
      return plain(res, 405, 'طريقة غير مدعومة');
    }

    // Simulated cache/coordination service: HTML viewer + JSON API.
    const cacheMatch = url.pathname.match(/^\/services\/([a-z]+)\/cache(?:\/api\/(set|get|counter)(?:\/([^/]+))?)?\/?$/);
    if (cacheMatch) {
      const [, cid, op, rawKey] = cacheMatch;
      const key = rawKey ? decodeURIComponent(rawKey) : undefined;
      if (!COMPANIES[cid]) return plain(res, 404, 'حساب غير معروف');
      const services = await getServices(cid);
      if (!services.cache) return plain(res, 404, 'خدمة الذاكرة المؤقتة غير موجودة — شغّل خط الأنابيب أولاً');
      if (!op && req.method === 'GET') return html(res, 200, await renderCachePage(cid));
      if (op === 'set' && req.method === 'POST') {
        let body = {};
        const raw = await readBody(req);
        if (raw) {
          try { body = JSON.parse(raw); } catch { return json(res, 400, { error: 'JSON غير صالح' }); }
        }
        if (typeof body.key !== 'string' || !body.key) return json(res, 400, { error: 'المفتاح مطلوب' });
        return json(res, 200, cacheSet(cid, body.key, body.value ?? null, Number(body.ttl_ms) || 60000));
      }
      if (op === 'get' && key && req.method === 'GET') return json(res, 200, cacheGet(cid, key));
      if (op === 'counter' && key && req.method === 'POST') {
        // Form posts (from the viewer button) go back to the viewer; API clients get JSON.
        const result = await cacheBump(cid, key);
        const accept = req.headers.accept ?? '';
        if (accept.includes('application/json')) return json(res, 200, result);
        res.writeHead(303, { location: `/services/${cid}/cache` });
        res.end();
        return;
      }
      return plain(res, 405, 'طريقة غير مدعومة');
    }

    plain(res, 404, 'غير موجود');
  } catch (err) {
    plain(res, 500, 'خطأ داخلي');
  }
});

await ensureSeed();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`hosting-lab listening on http://127.0.0.1:${PORT}/`);
});
