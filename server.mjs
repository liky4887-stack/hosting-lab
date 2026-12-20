// Hosting Lab — local prototype of a multi-account hosting panel.
// Everything here is local and synthetic: fictional companies, simulated
// server meters, a simulated provisioning pipeline, and databases/caches/
// backups that never leave this machine.
// Run with Node 22:  node server.mjs   then open http://127.0.0.1:7300/

import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import './env.mjs';
import { DB_STORES, expandPartitions, partitionForDisk, routeStore, validateRecords } from './shard-format.mjs';
import { encodeCheckpoint, MAX_CHECKPOINT_BYTES } from './checkpoint-codec.mjs';
import { createRecoveryJobs } from './recovery-jobs.mjs';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createController } from './controller.mjs';
import { createProviderStatus } from './provider-status.mjs';
import { loadAccess, tenantRoute } from './access.mjs';
import { loadAdaptersFromEnv } from './adapters.mjs';
import { isShardConfigured, loadShardData, saveShardData, insertShardRecord, shardStamp, getRedis, poolForTenant, siteUrlForTenant } from './pool-db.mjs';
import { stateEnabled, stateLoad, stateSave } from './state-store.mjs';
const redisEnabled = (cid) => Boolean(poolForTenant(cid)?.redis_url || process.env.REDIS_URL) && process.env.LAB_TEST_FIXTURES !== '1' && process.env.NODE_ENV !== 'test';
const storeNumber = (slot) => Number(String(slot).split('-')[1]);
import { components, loginPage, operationsPage } from './operations.mjs';
import { screens } from './ui/screens.mjs';
import { renderScreen } from './ui/view.mjs';
const labCss = await fs.readFile(new URL('./ui/lab.css', import.meta.url), 'utf8');

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(process.env.LAB_DATA_DIR || path.join(ROOT, 'data'));
const PORT = Number(process.env.SERVER_PORT || process.env.PORT) || 7300;
const PUBLIC_MODE = process.env.LAB_PUBLIC_MODE === '1';
const MAX_BODY = 64 * 1024;
const operationsCss = await fs.readFile(new URL('./operations.css', import.meta.url), 'utf8');
const allowedHost = PUBLIC_MODE ? (process.env.LAB_ALLOWED_HOST || '') : `127.0.0.1:${PORT}`;
const publicOrigin = PUBLIC_MODE ? (process.env.LAB_PUBLIC_ORIGIN || `https://${allowedHost}`) : `http://${allowedHost}`;
const access = process.argv[2] === 'restore' ? null : await loadAccess(process.env.LAB_ACCESS_FILE);
const adapters = process.argv[2] === 'restore' ? null : loadAdaptersFromEnv(process.env);
const requests = new Map();
const routingLabel = i => `origin-${i+1}`;

// Hosted tenant companies. The dashboard starts EMPTY by default: no company
// is pre-populated. Tenants are added at runtime (form or local API) and
// persist in the local registry across restarts. Tests create two synthetic
// companies to exercise the flow; all data stays fictional.
const COMPANIES = Object.create(null);
const ACCENTS = ['#f2b544', '#5ec4b6', '#9a5cf5', '#4f7cf7', '#f5765e'];
async function loadTenants() {
  const reg = await readRegistry();
  for (const [cid, account] of Object.entries(reg.accounts)) {
    if (account.profile) COMPANIES[cid] = account.profile;
  }
}
const safeTenant = id => typeof id === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(id) && id !== 'constructor';
const safeRepo = repo => typeof repo === 'string' && /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,99}$/.test(repo) && !repo.includes('..');
const safeBranch = branch => typeof branch === 'string' && /^data-[a-z0-9][a-z0-9-]{0,49}$/.test(branch);
async function addTenant({ id, name, siteTitle, siteText, accent, repo, branch }) {
  if (typeof name !== 'string' || !name.trim() || name.length > 120) { const e = new Error('اسم الشركة مطلوب'); e.status = 400; throw e; }
  const cid = id === undefined ? `co-${randomUUID().slice(0, 12)}` : id;
  if (!safeTenant(cid)) throw Object.assign(new Error('معرّف غير صالح'), { status: 400 });
  if (COMPANIES[cid]) { const e = new Error('الحساب موجود مسبقاً'); e.status = 409; throw e; }
  repo ||= `demo-lab/${cid}`;
  branch ||= 'data-checkpoints';
  if (!safeRepo(repo) || !safeBranch(branch)) throw error(400, 'عنوان الريبو أو فرع البيانات غير صالح');
  if (Object.values(COMPANIES).some(c => c.checkpoint_target?.repo.toLowerCase() === repo.toLowerCase() && c.id !== cid)) throw error(409, 'هذا الريبو مخصص لشركة أخرى');
  const h = [...cid].reduce((a, ch) => a + ch.codePointAt(0), 0);
  const profile = {
    id: cid,
    name: name.trim(),
    checkpoint_target: {repo, branch},
    tag: 'شركة مسجلة',
    plan: 'خطة تشغيل',
    siteTitle: siteTitle || name,
    siteText: siteText || 'موقع مستضاف عبر مختبر الاستضافة.',
    accent: accent && /^#[0-9a-fA-F]{6}$/.test(accent) ? accent : ACCENTS[h % ACCENTS.length],
    usage: { cpu: 5 + (h % 15), ram: 15 + (h % 25), disk: 5 + (h % 15) }, // simulated percentages
  };
  const reg = await readRegistry();
  reg.accounts[cid] ??= { services: {} };
  reg.accounts[cid].profile = profile;
  reg.accounts[cid].services.site ??= {
    kind: 'site', status: 'يعمل', created_at: new Date().toISOString(), note: SERVICE_KINDS.site.note,
  };
  await fs.mkdir(path.dirname(siteFile(cid)), { recursive: true });
  await fs.mkdir(backupsDir(cid), { recursive: true });
  await Promise.all([0,1].map(i => fs.writeFile(siteFile(cid,i), renderHostedSite(profile), 'utf8')));
  await writeRegistry(reg);
  COMPANIES[cid] = profile;
  return profile;
}

// Service kinds the simulated pipeline can provision. All local, none real.
const SERVICE_KINDS = {
  site: { label: 'موقع ثابت', link: (cid) => `/sites/${cid}/`, note: 'ملفات HTML على هذا الجهاز' },
  db: { label: 'مخازن بيانات (٥)', link: (cid) => `/services/${cid}/db`, note: 'قواعد PostgreSQL حقيقية' },
  cache: { label: 'ذاكرة مؤقتة وتنسيق', link: (cid) => `/services/${cid}/cache`, note: 'داخل العملية — تُصفَّر عند إعادة التشغيل' },
  hybrid: { label: 'شركة هجينة (SillyDev بيانات + Wispbyte واجهة)', link: (cid) => `/sites/${cid}/`, note: 'بيانات PostgreSQL/Valkey على SillyDev وواجهة HTML على Wispbyte مع احتياط تلقائي' }
};
const PIPELINE_KINDS = ['db', 'cache', 'hybrid'];
const STAGES = ['التحقق', 'تخصيص الموارد', 'التوفير', 'التسجيل', 'الفحص'];

const backupsDir = (cid) => path.join(DATA, 'backups', cid);
const siteFile = (cid, origin = 0) => path.join(DATA, 'sites', cid, `origin-${origin + 1}.html`);
// Four named data stores per account, standing in for the four database
// slots of the trial layout. Each store is one local JSON file.
const STORE_LABELS = { 'store-1': 'مخزن-١', 'store-2': 'مخزن-٢', 'store-3': 'مخزن-٣', 'store-4': 'مخزن-٤', 'store-5': 'مخزن-٥' };
const dbFile = (cid, store, generation = 1) => path.join(DATA, 'db', cid, generation === 1 ? `${store}.json` : `${store}.g${generation}.json`);
const atomicJson = async (file, value) => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try { await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8'); await fs.rename(tmp, file); }
  finally { await fs.rm(tmp,{ force: true }); }
};
const error = (status, message) => Object.assign(new Error(message), { status });
const registryFile = () => path.join(DATA, 'registry.json');

// ------------------------------------------------- provider slots (synthetic)
// The four database slots are OUR hosting company's provider-side accounts
// (the trial layout: one site-host account + four database accounts at the
// provider), not customer tenants. The hosted companies (nour/madar) are
// tenants whose data is partitioned per account inside each slot's files.
// Replacing a slot swaps our provider-side account; tenant data resumes
// from the slot's last checkpoint. All metadata below is simulated.
const PROVIDER_SLOTS = DB_STORES.map((store, i) => ({ store, label: `قاعدة بيانات ${['١', '٢', '٣', '٤', '٥'][i] ?? String(i + 1)}` }));
const TRIAL_DAYS = 30;
// Synthetic seed: one slot near expiry (store-1, 3 days left), one under
// simulated memory pressure (store-2, 88% RAM) so alert states are visible.
const SLOT_SEED = {
  'store-1': { days_ago: 27, ram: 41, disk: 33 },
  'store-2': { days_ago: 10, ram: 88, disk: 47 },
  'store-3': { days_ago: 2, ram: 55, disk: 21 },
  'store-4': { days_ago: 15, ram: 23, disk: 62 },
  'store-5': { days_ago: 5, ram: 60, disk: 40 },
};
// Synthetic site-hosting accounts of our own company. The site's address in
// the lab stays the same whichever origin account serves it.
const SITE_ORIGINS = ['حساب استضافة-١', 'حساب استضافة-٢'];
const providerFile = () => path.join(DATA, 'provider.json');
const checkpointsDir = (slot) => path.join(DATA, 'checkpoints', slot);
const toArNum = (n) => String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);

async function readProvider() {
  if (stateEnabled()) { const d = await stateLoad('provider'); if (d) return d; }
  try {
    return JSON.parse(await fs.readFile(providerFile(), 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { slots: {}, site_origins: {}, swaps: [] };
  }
}
async function writeProvider(p) {
  if (stateEnabled()) await stateSave('provider', p);
  await atomicJson(providerFile(), p);
}
async function ensureProvider() {
  const p = await readProvider();
  for (const { store } of PROVIDER_SLOTS) {
    p.slots[store] ??= {
      status: 'يعمل',
      generation: 1,
      fixture_binding: `sim-${randomUUID()}`,
      trial_days: TRIAL_DAYS,
      started_at: new Date(Date.now() - SLOT_SEED[store].days_ago * 86400000).toISOString(),
      usage: { ram: SLOT_SEED[store].ram, disk: SLOT_SEED[store].disk },
      checkpoints: [],
      replaced_at: null,
      resumed_from: null,
    };
  }
  for (const {store} of PROVIDER_SLOTS) p.slots[store].fixture_binding ??= `sim-${randomUUID()}`;
  for (const {store} of PROVIDER_SLOTS) p.slots[store].binding ??= { address: `sim://accounts.botkeep.invalid/${store}-${randomUUID().slice(0,8)}`, updated_at: null };
  p.site_host ??= { trial_days: TRIAL_DAYS, started_at: new Date(Date.now()-25*86400000).toISOString(), usage: {ram: 91, disk: 42} };
  p.site_host.binding ??= { address: `sim://accounts.botkeep.invalid/site-host-${randomUUID().slice(0,8)}`, updated_at: null };
  for (const cid of Object.keys(COMPANIES)) p.site_origins[cid] ??= SITE_ORIGINS[0];
  await writeProvider(p);
}
function slotExpiry(slot) {
  const remaining = new Date(slot.started_at).getTime() + slot.trial_days * 86400000 - Date.now();
  return {
    days_left: Math.ceil(remaining / 86400000), expired: remaining <= 0,
    ends_at: new Date(new Date(slot.started_at).getTime() + slot.trial_days * 86400000).toISOString(),
  };
}
// Synthetic alert rules: free trial ending (<=7 days warning, <=2 critical,
// elapsed expiry) and simulated resource pressure (RAM/disk >= 85%).
function computeAlerts(p) {
  const alerts = [];
  for (const { store, label } of [...PROVIDER_SLOTS, { store: 'site-host', label: 'استضافة المواقع' }]) {
    const s = store === 'site-host' ? p.site_host : p.slots[store];
    if (!s) continue;
    const { days_left, expired } = slotExpiry(s);
    if (expired) {
      alerts.push({ slot: store, slot_label: label, kind: 'expiry', level: 'منتهي', text: 'انتهت الفترة المجانية في المحاكاة' });
    } else if (days_left <= 2) {
      alerts.push({ slot: store, slot_label: label, kind: 'expiry', level: 'حرج', text: `الفترة المجانية تنتهي خلال ${toArNum(days_left)} يوم — جهّز حساباً بديلاً` });
    } else if (days_left <= 7) {
      alerts.push({ slot: store, slot_label: label, kind: 'expiry', level: 'تحذير', text: `الفترة المجانية تنتهي خلال ${toArNum(days_left)} أيام` });
    }
    if (s.usage.ram >= 85) {
      alerts.push({ slot: store, slot_label: label, kind: 'resource', level: s.usage.ram >= 95 ? 'حرج' : 'تحذير', text: `ضغط ذاكرة (RAM) محاكى وصل ${toArNum(s.usage.ram)}٪` });
    }
    if (s.usage.disk >= 85) {
      alerts.push({ slot: store, slot_label: label, kind: 'resource', level: s.usage.disk >= 95 ? 'حرج' : 'تحذير', text: `ضغط تخزين محاكى وصل ${toArNum(s.usage.disk)}٪` });
    }
  }
  return alerts;
}

// ---------------------------------------------------------------- registry
// The registry records which simulated services exist per account and the
// pipeline runs that created them. It is local runtime state (gitignored).
async function readRegistry() {
  if (stateEnabled()) { const d = await stateLoad('registry'); if (d) return d; }
  try {
    return JSON.parse(await fs.readFile(registryFile(), 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { accounts: {}, pipelines: [] };
  }
}
async function writeRegistry(reg) {
  if (stateEnabled()) await stateSave('registry', reg);
  await atomicJson(registryFile(), reg);
}
async function getServices(cid) {
  const reg = await readRegistry();
  return reg.accounts[cid]?.services ?? {};
}

// ------------------------------------------------------------ mini database
// Tiny file-backed JSON document stores per account. They stand in for real
// database services so the panel flow can be tested without any provisioning.
async function dbRead(cid, store, generation, month) {
  const n = storeNumber(store);
  const raw = isShardConfigured(n, cid)
    ? await loadShardData(n, cid, generation)
    : JSON.parse(await fs.readFile(dbFile(cid, store, generation), 'utf8'));
  const data = expandPartitions(raw, month);
  validateRecords(data, store);
  return data;
}
async function readCollection(cid, collection, provider, month) {
  const results = await Promise.allSettled(DB_STORES.map(async (store) => {
    const data = await dbRead(cid, store, provider.slots[store].generation, month);
    return Object.hasOwn(data.collections, collection) ? data.collections[collection] : [];
  }));
  const missing = DB_STORES.filter((_, i) => results[i].status === 'rejected');
  return { missing, docs: results.flatMap(r => r.status === 'fulfilled' ? r.value : []).sort((a,b) => a.id.localeCompare(b.id)) };
}
const versions = new Map();
async function invalidateContent(cid) {
  versions.set(cid, (versions.get(cid) ?? 0) + 1);
  await cacheDelete(cid, SITE_CACHE_KEY);
}
async function dbAddDoc(cid, collection, doc) {
  const stored = { ...doc, id: randomUUID(), created_at: doc.created_at ?? new Date().toISOString() };
  const store = routeStore(collection, stored.id);
  const n = storeNumber(store);
  await withLock(`slot:${store}`, async () => {
    const generation = (await readProvider()).slots[store].generation;
    if (isShardConfigured(n, cid)) {
      await insertShardRecord(n, cid, generation, collection, stored);
    } else {
      const data = await dbRead(cid, store, generation);
      const docs = Object.hasOwn(data.collections, collection) ? data.collections[collection] : [];
      Object.defineProperty(data.collections, collection, { value: [...docs, stored], writable: true, enumerable: true, configurable: true });
      await atomicJson(dbFile(cid, store, generation), partitionForDisk(data));
    }
    if (collection === SITE_COLLECTION) await invalidateContent(cid);
  });
  if (collection === SITE_COLLECTION) await queueSiteReplica(cid);
  return { stored, store };
}

// Optional read replica for the simulated site collection. On source commit,
// queue a complete immutable snapshot tagged with source version. Publication
// is delayed; newer versions never get overwritten by older ones. Reads from
// the primary and public site are unchanged. Replica memory is per tenant.
const REPLICA_LAG_MS = 500;
const replicas = new Map();
function publishDueReplica(cid) {
  const state = replicas.get(cid);
  if (state?.pending && state.pending.visibleAt <= Date.now()) {
    state.snapshot = state.pending;
    state.pending = null;
  }
  return state?.snapshot;
}
async function queueSiteReplica(cid) {
  const state = replicas.get(cid);
  if (!state) return;
  const sourceVersion = versions.get(cid) ?? 0;
  const data = await readCollection(cid, SITE_COLLECTION, await readProvider());
  if (data.missing.length || sourceVersion !== (versions.get(cid) ?? 0) || replicas.get(cid) !== state) return;
  publishDueReplica(cid);
  state.pending = { docs: data.docs, version: sourceVersion, visibleAt: Date.now() + REPLICA_LAG_MS };
}

// Local capacity control only: different modeled vCPU/RAM choices impose a
// work concurrency gate and aggregate-cache byte limit, not actual resources.
const CAPACITY = { base: { cpu: 1, ram: 1024 }, boosted: { cpu: 2, ram: 8192 } };
const capacityStates = new Map();
function capacityFor(cid) {
  if (!capacityStates.has(cid)) capacityStates.set(cid, { tier:'base', active:0, peak:0, waiting:[] });
  return capacityStates.get(cid);
}
function drainCapacity(cid) {
  const state = capacityFor(cid);
  while (state.active < CAPACITY[state.tier].cpu && state.waiting.length) {
    const { fn,resolve,reject } = state.waiting.shift();
    state.active++;
    state.peak=Math.max(state.peak,state.active);
    Promise.resolve().then(fn).then(resolve,reject).finally(()=>{state.active--; drainCapacity(cid);});
  }
}
function inCapacity(cid, fn) {
  return new Promise((resolve,reject)=>{capacityFor(cid).waiting.push({fn,resolve,reject});drainCapacity(cid);});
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
async function redisSafe(cid, fn, fallback) {
  if (!redisEnabled(cid)) return fallback();
  try { return await fn(await getRedis(cid)); }
  catch (err) { console.error('Redis unavailable, using local fallback:', err.message); return fallback(); }
}

async function cacheSet(cid, key, value, ttlMs = 60000) {
  return redisSafe(cid, async (r) => {
    await r.set(`lab:${cid}:cache:${key}`, JSON.stringify(value ?? null), { PX: ttlMs });
    return { key, ttl_ms: ttlMs };
  }, () => {
    cacheNs(cid).set(key, { value, expiresAt: Date.now() + ttlMs });
    return { key, ttl_ms: ttlMs };
  });
}

async function cacheGet(cid, key) {
  return redisSafe(cid, async (r) => {
    const v = await r.get(`lab:${cid}:cache:${key}`);
    if (v === null) return { hit: false };
    try { return { hit: true, value: JSON.parse(v) }; } catch { return { hit: true, value: v }; }
  }, () => {
    const ns = cacheNs(cid);
    const hit = ns.get(key);
    if (!hit) return { hit: false };
    if (hit.expiresAt < Date.now()) { ns.delete(key); return { hit: false, expired: true }; }
    return { hit: true, value: hit.value };
  });
}

async function cacheDelete(cid, key) {
  await redisSafe(cid, async (r) => { await r.del(`lab:${cid}:cache:${key}`); }, () => { cacheNs(cid).delete(key); });
}

// Coordination demo: increment a named counter inside a per-account mutex.
function withLock(cid, fn) {
  const prev = locks.get(cid) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(cid, next.catch(() => {}));
  return next;
}
async function cacheBump(cid, name) {
  return redisSafe(cid, async (r) => {
    const value = await r.incr(`lab:${cid}:counter:${name}`);
    return { name, value };
  }, () => withLock(cid, () => {
    if (!counters.has(cid)) counters.set(cid, new Map());
    const m = counters.get(cid);
    const n = (m.get(name) ?? 0) + 1;
    m.set(name, n);
    return { name, value: n };
  }));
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
const metrics = new Map(); // cid -> { requests, cache_hits, cache_misses, db_reads, routes, failures, last_source, last_ms }
function metricsNs(cid) {
  if (!metrics.has(cid)) {
    metrics.set(cid, { requests: 0, cache_hits: 0, cache_misses: 0, db_reads: 0, routes: {}, failures: {}, last_source: null, last_ms: null });
  }
  return metrics.get(cid);
}
// Bounded per-company samples. Keep cache classes apart so a high hit rate
// cannot hide the expensive or degraded path. These reset on process restart.
const performanceSamples = new Map();
const SAMPLE_MAX = 120;
function recordPerformance(cid,trace) {
  const bands = performanceSamples.get(cid) ?? Object.create(null);
  const mode = trace.status !== 200 || trace.distributor === 'degraded' ? 'degraded' : trace.cache;
  const band = bands[mode] ??= [];
  band.push({ms:trace.ms,queueMs:trace.queueMs});
  if (band.length > SAMPLE_MAX) band.shift();
  performanceSamples.set(cid,bands);
}
function performanceView(cid) {
  const bands = performanceSamples.get(cid) ?? {};
  const pct = (a,p) => a[Math.ceil(p*a.length)-1];
  return Object.fromEntries(Object.entries(bands).map(([mode,samples])=>{
    const durations = samples.map(x=>x.ms).sort((a,b)=>a-b);
    const queues = samples.map(x=>x.queueMs).sort((a,b)=>a-b);
    return [mode,{count:samples.length,p50Ms:pct(durations,0.5),p95Ms:pct(durations,0.95),queueP95Ms:pct(queues,0.95)}];
  }));
}
async function loadSiteContent(cid, bypass = false) {
  const m = metricsNs(cid);
  m.requests += 1;
  const t0 = performance.now();
  const v = versions.get(cid) ?? 0;
  const provider = await readProvider();
  const identity = DB_STORES.map(store => provider.slots[store].generation).join(':');
  const prior = bypass ? {hit:false} : await cacheGet(cid, SITE_CACHE_KEY);
  for (const store of DB_STORES) m.routes[store] = (m.routes[store] ?? 0) + 1;
  // Check every shard before serving a cached aggregate. Reads use a
  // single generation map so an in-flight switch never mixes generations.
  const health = bypass ? [] : await Promise.allSettled(DB_STORES.map(async (store) => {
    const generation = provider.slots[store].generation;
    const n = storeNumber(store);
    if (isShardConfigured(n, cid)) return await shardStamp(n, cid, generation);
    const st = await fs.stat(dbFile(cid, store, generation));
    return `${st.ino}:${st.mtimeMs}:${st.size}`;
  }));
  const stamps = health.length === DB_STORES.length && health.every(r => r.status === 'fulfilled') ? health.map(r => r.value).join(':') : null;
  let source, docs;
  if (stamps && prior.hit && prior.value.identity === identity && prior.value.stamps === stamps && v === (versions.get(cid) ?? 0)) {
    source = 'cache'; docs = prior.value.docs; m.cache_hits++;
  } else {
    if (bypass) m.cache_bypasses = (m.cache_bypasses ?? 0) + 1;
    else m.cache_misses++;
    m.db_reads += DB_STORES.length;
    const combined = await readCollection(cid, SITE_COLLECTION, provider);
    for (const store of combined.missing) m.failures[store] = (m.failures[store] ?? 0) + 1;
    source = combined.missing.length ? 'degraded' : 'db';
    docs = source === 'degraded' ? [] : combined.docs;
    if (source === 'db' && stamps && v === (versions.get(cid) ?? 0) && Buffer.byteLength(JSON.stringify(docs)) <= CAPACITY[capacityFor(cid).tier].ram) await cacheSet(cid, SITE_CACHE_KEY, { docs, identity, stamps }, SITE_CACHE_TTL);
  }
  m.last_source = source;
  m.last_ms = Math.round((performance.now() - t0) * 100) / 100;
  return { docs, source, ms: m.last_ms, store: 'المخازن الأربعة' };
}
async function injectSiteContent(shell, cid, bypass = false) {
  const queuedAt = performance.now();
  const data = await inCapacity(cid, () => {
    const queueMs = Math.round((performance.now() - queuedAt) * 100) / 100;
    return loadSiteContent(cid, bypass).then(result => ({ ...result, queueMs }));
  });
  return {
    data,
    html: shell.replace('<!--LAB_CONTENT-->', () => renderSiteContent(data)),
  };
}


async function fetchHybridShell(cid) {
  const base = (siteUrlForTenant(cid) || '').trim().replace(/\/+$/, '');
  if (!base || process.env.LAB_TEST_FIXTURES === '1' || process.env.NODE_ENV === 'test') return null;
  const urls = [`${base}/sites/${encodeURIComponent(cid)}`, `${base}/`];
  for (const u of urls) {
    try {
      const res = await fetch(u, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(5000) });
      if (!res.ok) continue;
      let htmlText = await res.text();
      if (Buffer.byteLength(htmlText, 'utf8') > 2 * 1024 * 1024) continue;
      if (!htmlText.includes('<!--LAB_CONTENT-->')) {
        if (/<\/body>/i.test(htmlText)) htmlText = htmlText.replace(/<\/body>/i, '<!--LAB_CONTENT--></body>');
        else htmlText += '<!--LAB_CONTENT-->';
      }
      return { shell: htmlText, origin: 'wispbyte' };
    } catch (err) { console.error('fetchHybridShell failed', u, err.message); }
  }
  return null;
}

async function routeSite(cid, bypass) {
  const t0 = performance.now();
  const trace = { routing: 'degraded', origin: null, cache: 'not_tested', distributor: 'not_tested', status: 503, queueMs: 0 };
  const finish = body => {
    const result = { ...trace, at: new Date().toISOString(), ms: Math.round((performance.now()-t0)*100)/100 };
    requests.set(cid,result);
    recordPerformance(cid,result);
    return { ...result, body };
  };
  const active = await currentOrigin(cid);
  let shell;
  const wisp = await fetchHybridShell(cid);
  if (wisp) { shell = wisp.shell; trace.origin = wisp.origin; trace.routing = 'ok'; }
  if (!shell)   for (const i of [active, 1-active]) {
    try {
      const candidate = await fs.readFile(siteFile(cid,i),'utf8');
      if (!candidate.includes('<!--LAB_CONTENT-->')) continue;
      shell = candidate;
      trace.origin = routingLabel(i);
      trace.routing = i === active ? 'ok' : 'failover';
      break;
    } catch { /* the other local origin may still be available */ }
  }
  if (!shell) return finish(null);
  if (!(await getServices(cid)).db) {
    trace.cache = 'disabled'; trace.distributor = 'not_configured'; trace.status = 200;
    return finish(shell);
  }
  const { data, html } = await injectSiteContent(shell, cid, bypass);
  trace.queueMs = data.queueMs;
  trace.cache = bypass ? 'bypass' : data.source === 'cache' ? 'hit' : 'miss';
  trace.distributor = data.source === 'cache' ? 'not_tested' : data.source === 'degraded' ? 'degraded' : 'ok';
  trace.status = 200; // Existing site contract: visible fallback without stale content on shard failure.
  return finish(html);
}

// ------------------------------------------------------------------ pipeline
// Simulated provisioning: validate -> allocate -> provision -> register ->
// verify. Produces local artifacts only; no external calls anywhere.
async function runPipeline(cid, kind) {
  const run = {
    id: `run-${randomUUID()}`,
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
    return `مساحة تشغيل: ${kind}_${cid}`;
  });
  await stage('التوفير', async () => {
    if (kind === 'db') {
      await Promise.all(DB_STORES.map(store => withLock(`slot:${store}`, async () => {
        const g = (await readProvider()).slots[store].generation;
        const n = storeNumber(store);
        if (isShardConfigured(n, cid)) await saveShardData(n, cid, g, { collections: {} });
        else await atomicJson(dbFile(cid, store, g), { collections: {} });
      })));
      await dbAddDoc(cid, 'ملاحظات', { نص: 'سجل تجريبي أنشأه خط الأنابيب' });
      await dbAddDoc(cid, SITE_COLLECTION, {
        عنوان: `إعلان ${COMPANIES[cid].siteTitle} التجريبي`,
        نص: 'محتوى وهمي أنشأه خط الأنابيب؛ يُقرأ من المخازن عبر الموزّع والذاكرة المؤقتة.',
      });
      return 'أنشأ أربعة مخازن JSON محلية مع سجل تجريبي ومحتوى موقع وهمي';
    }
    
    if (kind === 'hybrid') {
      await Promise.all(DB_STORES.map(store => withLock(`slot:${store}`, async () => {
        const g = (await readProvider()).slots[store].generation;
        const n = storeNumber(store);
        if (isShardConfigured(n, cid)) await saveShardData(n, cid, g, { collections: {} });
        else await atomicJson(dbFile(cid, store, g), { collections: {} });
      })));
      await dbAddDoc(cid, 'ملاحظات', { نص: 'سجل تجريبي لشركة هجينة (SillyDev + Wispbyte)' });
      await dbAddDoc(cid, SITE_COLLECTION, {
        عنوان: `إعلان ${COMPANIES[cid].siteTitle} الهجين`,
        نص: 'البيانات على SillyDev والواجهة على Wispbyte.',
      });
      const wisp = await fetchHybridShell(cid);
      if (process.env.WISP_SITE_URL && !wisp) throw new Error('تعذّر جلب قشرة Wispbyte');
      cacheNs(cid);
      return wisp ? 'تم تجهيز بيانات SillyDev وربط قشرة Wispbyte' : 'تم تجهيز بيانات SillyDev مع احتياط محلي للواجهة';
    }
    cacheNs(cid); // create the in-memory namespace
    return 'أنشئت مساحة الذاكرة المؤقتة داخل العملية';
  });
  let record;
  await stage('التسجيل', async () => {
    record = { kind, status: 'يعمل', created_at: new Date().toISOString(), note: SERVICE_KINDS[kind].note };
    if (kind === 'hybrid') {
      const now = new Date().toISOString();
      const svc = await getServices(cid);
      if (!svc.db) await withLock('registry', async () => { const reg = await readRegistry(); reg.accounts[cid].services.db = { kind:'db', status:'يعمل', created_at: now, note: SERVICE_KINDS.db.note }; await writeRegistry(reg); });
      if (!svc.cache) await withLock('registry', async () => { const reg = await readRegistry(); reg.accounts[cid].services.cache = { kind:'cache', status:'يعمل', created_at: now, note: SERVICE_KINDS.cache.note }; await writeRegistry(reg); });
    }
    return 'جُهّز تسجيل الخدمة؛ تصبح متاحة بعد الفحص';
  });
  await stage('الفحص', async () => {
    if (kind === 'db') {
      const provider = await readProvider();
      await Promise.all(DB_STORES.map(s => dbRead(cid, s, provider.slots[s].generation)));
      return 'فُحصت المخازن الأربعة';
    }
    if (kind === 'hybrid') {
      const provider = await readProvider();
      await Promise.all(DB_STORES.map(s => dbRead(cid, s, provider.slots[s].generation)));
      await cacheSet(cid, '__health__', 'ok', 5000);
      const got = await cacheGet(cid, '__health__');
      if (!got.hit || got.value !== 'ok') throw new Error('فشل فحص Redis');
      const wisp = await fetchHybridShell(cid);
      if (process.env.WISP_SITE_URL && !wisp) throw new Error('قشرة Wispbyte غير متاحة أثناء الفحص');
      return 'فُحصت قواعد SillyDev و Redis وقشرة Wispbyte';
    }
    await cacheSet(cid, '__health__', 'ok', 5000);
    const got = await cacheGet(cid, '__health__');
    if (!got.hit || got.value !== 'ok') throw new Error('فشل فحص الذاكرة المؤقتة');
    return 'ضبط وقراءة الذاكرة المؤقتة سليمان';
  });

  run.finished_at = new Date().toISOString();
  await withLock('registry', async () => {
    const reg = await readRegistry();
    reg.accounts[cid].services[kind] = record;
    reg.pipelines = [run, ...reg.pipelines].slice(0,20);
    await writeRegistry(reg);
  });
  return run;
}

// ----------------------------------------------- checkpoints and replacement
// Each checkpoint stores only the selected shard, separately by tenant.
async function checkpointSlot(slot) {
  const p = await readProvider();
  const s = p.slots[slot];
  const id = `cp-${randomUUID().slice(0,12)}`;
  const tenants = Object.create(null);
  const reg = await readRegistry();
  for (const cid of Object.keys(COMPANIES)) {
    if (reg.accounts[cid]?.services.db) tenants[cid] = await dbRead(cid, slot, s.generation);
  }
  if (!Object.keys(tenants).length) throw error(409, 'شغّل مخازن شركة تجريبية أولاً');
  const snap = { checkpoint_id: id, slot, created_at: new Date().toISOString(), tenants };
  await atomicJson(path.join(checkpointsDir(slot), `${id}.json`), snap);
  await withLock('provider', async () => {
    const current = await readProvider();
    const st = current.slots[slot];
    st.checkpoints = [...st.checkpoints, { id, created_at: snap.created_at }].slice(-10);
    await writeProvider(current);
  });
  return { checkpoint_id: id };
}

// A binding address is the operator-editable, non-secret mapping label for a
// slot. Only sim:// lab values are accepted: no keys, passwords, or real URLs.
const BINDING_PATTERN = /^sim:\/\/[a-z0-9][a-z0-9.-]{0,62}\/[a-z0-9][a-z0-9-]{2,38}$/;
function validateBindingAddress(input, current) {
  const address = String(input ?? '').trim();
  if (!BINDING_PATTERN.test(address)) throw error(400, 'عنوان الربط يجب أن يكون تجريبياً بالشكل sim://مضيف/اسم');
  if (address === current) throw error(400, 'العنوان الجديد يطابق الحالي');
  return address;
}

async function replaceSlot(slot, useFixture, newAddress) {
  const p = await readProvider();
  const s = p.slots[slot];
  // Reject a bad replacement address before anything is staged, so a failed
  // edit can never disturb the live mapping.
  if (newAddress != null) newAddress = validateBindingAddress(newAddress, s.binding?.address);
  const meta = s.checkpoints.at(-1);
  if (!meta && !useFixture) throw error(409, 'لا توجد نقطة حفظ لهذا المخزن');
  const file = useFixture ? path.join(ROOT, 'fixtures', 'checkpoints', `${slot}.json`) : path.join(checkpointsDir(slot), `${meta.id}.json`);
  const snap = JSON.parse(await fs.readFile(file, 'utf8'));
  if (snap.slot !== slot || snap.checkpoint_id !== (useFixture ? `fixture-v1-${slot}` : meta.id)) throw error(409, 'نقطة الحفظ غير صالحة');
  const active = Object.entries((await readRegistry()).accounts).filter(([cid, a]) => COMPANIES[cid] && a.services.db).map(([cid]) => cid).sort();
  if (!active.length || !isDeepStrictEqual(Object.keys(snap.tenants).sort(), active)) throw error(409, 'الشركات المسجلة لا تطابق نقطة الحفظ');
  for (const cid of active) validateRecords(snap.tenants[cid], slot);
  const next = s.generation + 1;
  // This opaque local marker stands in for a new binding. No provider key is
  // accepted, recorded, returned to clients, or included in checkpoints.
  const replacementBinding = `sim-${randomUUID()}`;
  // Stage and verify the replacement before atomically moving the pointer.
  // Old files are retained; neither an incomplete copy nor a bad checkpoint
  // changes the live shard. This is a restore, not a replay of later writes.
  const slotN = storeNumber(slot);
  for (const cid of active) {
    if (isShardConfigured(slotN)) await saveShardData(slotN, cid, next, snap.tenants[cid]);
    else await atomicJson(dbFile(cid, slot, next), snap.tenants[cid]);
    if (!isDeepStrictEqual(await dbRead(cid, slot, next), snap.tenants[cid])) throw error(409, 'تعذر التحقق من البيانات');
  }
  const run = { slot, generation: next, checkpoint_id: snap.checkpoint_id, source: useFixture ? 'versioned-fixture' : 'local', ...(newAddress ? { binding_address: newAddress } : {}), finished_at: new Date().toISOString() };
  await withLock('provider', async () => {
    const current = await readProvider();
    Object.assign(current.slots[slot], { generation: next, fixture_binding: replacementBinding, binding: { address: newAddress ?? current.slots[slot].binding?.address, updated_at: newAddress ? run.finished_at : current.slots[slot].binding?.updated_at ?? null }, replaced_at: run.finished_at, resumed_from: snap.checkpoint_id, started_at: run.finished_at, usage: { ram: 12, disk: 8 } });
    current.swaps = [run, ...current.swaps].slice(0,20);
    await writeProvider(current);
  });
  for (const cid of active) { await invalidateContent(cid); replicas.delete(cid); }
  return run;
}

// Switch which of our site-hosting accounts serves a tenant site. The site's
// lab address stays the same; only the origin account behind it changes.
async function switchSiteOrigin(cid) {
  const p = await readProvider();
  const current = p.site_origins[cid] ?? SITE_ORIGINS[0];
  const next = SITE_ORIGINS[(SITE_ORIGINS.indexOf(current) + 1) % SITE_ORIGINS.length];
  await fs.access(siteFile(cid, SITE_ORIGINS.indexOf(next)));
  p.site_origins[cid] = next;
  await writeProvider(p);
  return { from: current, to: next, url: `/sites/${cid}/` };
}

// Replace the simulated web-host account binding. The four database slot
// mappings, generations, origins and the site's local address stay untouched.
async function replaceSiteHostBinding(input) {
  return withLock('provider', async () => {
    const current = await readProvider();
    const address = validateBindingAddress(input, current.site_host.binding?.address);
    // Verify every active tenant site is servable before the mapping moves.
    const reg = await readRegistry();
    for (const cid of Object.keys(reg.accounts).filter((id) => COMPANIES[id])) {
      await fs.access(siteFile(cid, currentOriginIndex(current, cid)));
    }
    const run = { slot: 'site-host', binding_address: address, finished_at: new Date().toISOString() };
    current.site_host.binding = { address, updated_at: run.finished_at };
    current.site_host.started_at = run.finished_at;
    current.site_host.usage = { ram: 9, disk: 5 };
    current.swaps = [run, ...current.swaps].slice(0, 20);
    await writeProvider(current);
    return run;
  });
}

async function currentOrigin(cid) {
  return currentOriginIndex(await readProvider(), cid);
}

const currentOriginIndex = (provider,cid) => Math.max(0, SITE_ORIGINS.indexOf(provider.site_origins[cid]));

// A single atomic archive contains the tenant profile, site shells, and the
// four verified shard partitions. Runtime bundles are never pushed by this app.
const withSlots = fn => DB_STORES.reduceRight((next, slot) => () => withLock(`slot:${slot}`, next), fn)();
// Capture a consistent byte snapshot while locks are held. Parsing and gzip
// run after lock release on a worker thread, off the HTTP event loop.
let encodingCheckpoint = false;
async function tenantArchive(cid) {
  if (encodingCheckpoint) throw error(429, 'عامل النسخ مشغول، حاول بعد انتهاء المهمة');
  encodingCheckpoint = true;
  try {
    const snapshot = await withLock('topology', () => withSlots(async () => {
      const reg = await readRegistry();
      const profile = reg.accounts[cid]?.profile;
      if (!profile || !reg.accounts[cid].services.db) throw error(409, 'شغّل المخازن الأربعة قبل الحفظ');
      const provider = await readProvider();
      const raw = await Promise.all(DB_STORES.map(async (slot) => {
        const generation = provider.slots[slot].generation;
        const n = storeNumber(slot);
        if (isShardConfigured(n, cid)) {
          const data = await loadShardData(n, cid, generation);
          return Buffer.from(JSON.stringify(data), 'utf8');
        }
        return fs.readFile(dbFile(cid, slot, generation));
      }));
      if (raw.reduce((n, buf) => n + buf.length, 0) > MAX_CHECKPOINT_BYTES) throw error(413, 'الحزمة أكبر من حد المختبر');
      return {
        header: { version: 1, checkpoint_id: randomUUID(), created_at: new Date().toISOString(), tenant: cid,
          destination: profile.checkpoint_target, profile, origin: currentOriginIndex(provider, cid) }, raw,
      };
    }));
    return await encodeCheckpoint(snapshot);
  } finally { encodingCheckpoint = false; }
}
async function restoreArchive(input, tenant, repo, branch) {
  if (!process.env.LAB_DATA_DIR || !safeTenant(tenant) || !safeRepo(repo) || !safeBranch(branch)) throw new Error('Provide isolated LAB_DATA_DIR and expected tenant/repository/branch.');
  const bundle = JSON.parse(gunzipSync(await fs.readFile(input), {maxOutputLength: MAX_CHECKPOINT_BYTES}));
  const target = { repo, branch };
  if (bundle.version !== 1 || bundle.tenant !== tenant || bundle.profile?.id !== tenant || !isDeepStrictEqual(bundle.destination,target) || !isDeepStrictEqual(bundle.profile.checkpoint_target,target) ||
      !isDeepStrictEqual(Object.keys(bundle.shards ?? {}).sort(),DB_STORES) || ![0,1].includes(bundle.origin)) throw new Error('Wrong tenant, destination, or incomplete checkpoint.');
  for (const slot of DB_STORES) validateRecords(bundle.shards[slot],slot);
  // Build in a sibling directory and publish by rename, so invalid or
  // incomplete input cannot leave a partial replacement host behind.
  const stage = `${DATA}.restore-${randomUUID()}`;
  await fs.mkdir(stage, { recursive:true });
  try {
    const reg = { accounts:{ [tenant]:{ profile:bundle.profile, services:{
      site:{kind:'site', status:'يعمل', note:SERVICE_KINDS.site.note}, db:{kind:'db',status:'يعمل',note:SERVICE_KINDS.db.note},
    } } }, pipelines:[] };
    const provider={slots:{},site_origins:{[tenant]:SITE_ORIGINS[bundle.origin]},swaps:[]};
    await atomicJson(path.join(stage,'registry.json'),reg);
    await atomicJson(path.join(stage,'provider.json'),provider);
    await Promise.all(DB_STORES.map(slot=>atomicJson(path.join(stage,'db',tenant,`${slot}.json`),bundle.shards[slot])));
    const dir=path.join(stage,'sites',tenant); await fs.mkdir(dir,{recursive:true});
    await Promise.all([1,2].map(i=>fs.writeFile(path.join(dir,`origin-${i}.html`),renderHostedSite(bundle.profile),'utf8')));
    // Read back staged files before making this restore visible.
    for (const slot of DB_STORES) {
      const file = path.join(stage,'db',tenant,`${slot}.json`);
      if (!isDeepStrictEqual(JSON.parse(await fs.readFile(file,'utf8')),bundle.shards[slot])) throw new Error('Restored shard does not match checkpoint.');
    }
    const expectedSite = renderHostedSite(bundle.profile);
    for (const i of [1,2]) if (await fs.readFile(path.join(dir,`origin-${i}.html`),'utf8') !== expectedSite) throw new Error('Restored site does not match checkpoint.');
    if (!isDeepStrictEqual(JSON.parse(await fs.readFile(path.join(stage,'registry.json'),'utf8')),reg) ||
        !isDeepStrictEqual(JSON.parse(await fs.readFile(path.join(stage,'provider.json'),'utf8')),provider)) throw new Error('Restored configuration does not match checkpoint.');
    try { await fs.access(DATA); throw new Error('Restore destination already exists.'); }
    catch (e) { if(e.code!=='ENOENT') throw e; }
    await fs.rename(stage, DATA);
    console.log(`restored ${tenant} from ${bundle.checkpoint_id}`);
  } finally { await fs.rm(stage,{recursive:true,force:true}); }
}

const recovery = createRecoveryJobs({
  root: path.join(DATA,'recovery-jobs'), write: atomicJson, archive: tenantArchive,
  drill: async ({ input, directory, tenant, destination }) => {
    await promisify(execFile)(process.execPath,[fileURLToPath(import.meta.url),'restore',input,tenant,destination.repo,destination.branch], {
      env: { ...process.env, LAB_DATA_DIR: directory }, timeout: 60_000,
    });
  },
});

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
  const services = await getServices(cid);
  const shell = await fs.readFile(siteFile(cid, await currentOrigin(cid)), 'utf8');
  const rendered = services.db ? (await injectSiteContent(shell, cid)).html : shell; // snapshot what the site serves now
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
  // REAL MODE: no demo companies, load only registered tenants
  try {
    const reg = await readRegistry();
    for (const [cid, acc] of Object.entries(reg.accounts ?? {})) {
      if (acc?.profile) COMPANIES[cid] = acc.profile;
    }
  } catch (e) {
    console.error('ensureSeed real load failed:', e.message);
  }
}

// ------------------------------------------------------------------ rendering
const esc = (s) => String(s).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

function meter(label, pct) {
  return `<div class="meter">
    <div class="meter-head"><span>${label}</span><span>${pct}%</span></div>
    <div class="meter-bar"><div class="meter-fill" style="width:${pct}%"></div></div>
  </div>`;
}

function renderSiteContent(dataPath) {
  const docs = dataPath?.docs ?? [];
  const badge = !dataPath ? '' : dataPath.source === 'degraded'
    ? `<span class="badge-src badge-warn">المخزن ${esc(dataPath.store)} متعذر — عرض المحتوى الاحتياطي</span>`
    : `<span class="badge-src">المصدر: ${dataPath.source === 'cache'
        ? `الذاكرة المؤقتة (إعادة استخدام — ${esc(dataPath.store)})`
        : `قاعدة البيانات (${esc(dataPath.store)} — قراءة جديدة)`} — الزمن المحلي: ${dataPath.ms} مللي ثانية</span>`;
  const docsHtml = docs.length
    ? `<div class="docs">${docs.map((d) => `<div class="doc"><h3>${esc(d.عنوان ?? '')}</h3><p>${esc(d.نص ?? '')}</p></div>`).join('')}</div>`
    : '';
  return `${docsHtml}<div>${badge}</div>`;
}

function renderHostedSite(c) {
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
<!--LAB_CONTENT-->
<span class="pill">مستضاف محلياً عبر مختبر الاستضافة — نسخة تجريبية</span>
</div></body></html>`;
}

const SOURCE_LABELS = { cache: 'الذاكرة المؤقتة', db: 'قاعدة البيانات', degraded: 'متعذر (احتياطي)' };

// This is the disconnected live-account view, not the separate simulated meters.
const infrastructureSlots = [ ['site-host', 'استضافة الموقع'], ...PROVIDER_SLOTS.map(s => [s.store,s.label]) ];
// Snapshot which real local files ought to be checked. The topology key
// protects a resumed scan from reusing results for a replaced local target.
async function monitorScope() {
  const [p, reg] = await Promise.all([readProvider(), readRegistry()]);
  const tenants = Object.entries(reg.accounts).filter(([cid, a]) => safeTenant(cid) && a.profile?.id === cid)
    .sort(([a], [b]) => a.localeCompare(b));
  const sites = tenants.filter(([, a]) => a.services.site).map(([cid]) => [cid, currentOriginIndex(p, cid)]);
  const databases = tenants.filter(([, a]) => a.services.db).map(([cid]) => cid);
  const generations = Object.fromEntries(DB_STORES.map(slot => [slot, p.slots[slot].generation]));
  const bindings = [p.site_host, ...DB_STORES.map(slot => p.slots[slot])].map(s => [s.binding?.address, s.replaced_at, s.binding?.updated_at]);
  const topology = createHash('sha256').update(JSON.stringify([sites, databases, generations, bindings])).digest('hex');
  return { topology, sites, databases, generations };
}
async function monitorProbe(slot, ctx) {
  const site = slot === 'site-host';
  const targets = site ? ctx.sites : ctx.databases;
  let failed = 0;
  for (const target of targets) {
    try {
      if (site) {
        const wisp = await fetchHybridShell(target[0]);
        if (wisp) { /* ok */ } else {
          const shell = await fs.readFile(siteFile(...target), 'utf8');
          if (!shell.includes('<!--LAB_CONTENT-->')) throw new Error('Invalid local site shell');
        }
      } else await dbRead(target, slot, ctx.generations[slot]);
    } catch { failed++; }
  }
  return { health: failed ? 'degraded' : targets.length ? 'ok' : 'not_configured',
    checked: targets.length, failed, generation: site ? null : ctx.generations[slot] };
}
const testFixtures = process.env.LAB_TEST_FIXTURES === '1';
const testMonitorDelay = testFixtures && Number(process.env.LAB_TEST_MONITOR_STEP_MS);
const controller = createController({ file: path.join(DATA, 'controller.json'), write: atomicJson,
  slots: infrastructureSlots.map(([slot]) => slot), scope: monitorScope, probe: monitorProbe,
  intervalMs: testFixtures && Number(process.env.LAB_TEST_MONITOR_INTERVAL_MS) || 5000,
  afterStep: testMonitorDelay > 0 ? () => new Promise(resolve => setTimeout(resolve, testMonitorDelay)) : undefined,
});
// Live watch of Botkeep's PUBLIC status document (no account, no credentials).
// Normal runs always use the fixed public URL built into provider-status.mjs;
// BOTKEEP_STATUS_URL is honored only when LAB_TEST_FIXTURES=1. Polling can be
// silenced independently in offline tests with LAB_DISABLE_PROVIDER_POLL=1.
const disableProviderPoll = testFixtures || process.env.LAB_DISABLE_PROVIDER_POLL === '1';
const providerStatus = createProviderStatus({
  file: path.join(DATA, 'provider-status.json'),
  url: testFixtures ? process.env.BOTKEEP_STATUS_URL || undefined : undefined,
  intervalMs: disableProviderPoll ? 0 : 120_000,
  minIntervalMs: testFixtures && process.env.LAB_TEST_PROVIDER_MIN_INTERVAL_MS ? Number(process.env.LAB_TEST_PROVIDER_MIN_INTERVAL_MS) : 30_000,
});
function controllerCard() {
  const { last_completed: last, current_scan: scan, last_matches_topology: matches, scan_error: scanError, storage_error: storageError } = controller.status();
  const labels = { ok: ['سليم محلياً','badge-ok'], degraded: ['تعذّر الفحص','badge-crit'], not_configured: ['لا توجد خدمة لفحصها','badge-off'] };
  const rows = infrastructureSlots.map(([slot, label], i) => {
    const r = last?.results[i];
    const [status, style] = r ? labels[r.health] : ['بانتظار الفحص','badge-off'];
    return `<tr><th scope="row">${esc(label)}</th><td><span class="badge ${style}">${status}</span></td><td>${r ? toArNum(r.checked) : '—'}</td></tr>`;
  }).join('');
  return `<section class="card full" id="controller-status"><h2>مراقب الخدمات المحلي</h2>
    <p class="sub">يفحص ملفات المواقع النشطة والمخازن الأربعة في المختبر فقط. لا اتصال بالمزوّد ولا استرجاع تلقائي.</p>
    <p class="note">${last ? `آخر جولة محفوظة: ${esc(new Date(last.finished_at).toLocaleString('ar'))}` : 'لم تكتمل الجولة الأولى بعد.'}${scan ? ` · تقدم الجولة الحالية: ${toArNum(scan.results.length)} من ٥` : ''}${scanError || storageError ? ' · تعذّر تحديث المراقبة.' : last && !matches ? ' · النتائج من إعداد سابق أو لم تُحدَّث بعد.' : ''}</p>
    <table><thead><tr><th>الخانة</th><th>حالة آخر جولة</th><th>عدد الفحوصات</th></tr></thead><tbody>${rows}</tbody></table>
    <p class="note">سلامة ملف الموقع لا تعني سلامة محتواه الديناميكي؛ حالة كل مخزن تظهر منفصلة أدناه في نفس الجدول.</p></section>`;
}
async function infrastructureStatus() {
  const p = await readProvider();
  return infrastructureSlots.map(([id,label]) => {
    const a = p.assignments?.[id];
    const value = typeof a?.expires_at === 'string' ? Date.parse(a.expires_at) : NaN;
    return { id, label, account: a?.display_name ?? null, link: a?.url ?? null,
      expiry: Number.isFinite(value) ? new Date(value).toISOString() : null,
      left: Number.isFinite(value) ? Math.max(0, Math.ceil((value-Date.now())/86400000)) : null,
      status: a?.status === 'connected' ? 'متصل' : 'غير متصل' };
  });
}
// Editable simulated connection map: one synthetic, non-secret address per
// slot. Database edits go through the verified restore flow before the new
// address activates; the web-host edit never touches database mappings.
function bindingMapCard(p) {
  const rows = infrastructureSlots.map(([id, label]) => {
    const s = id === 'site-host' ? p.site_host : p.slots[id];
    const b = s.binding ?? { address: '', updated_at: null };
    const e = slotExpiry(s);
    const action = id === 'site-host' ? '/provider/site-host/binding' : `/provider/slots/${id}/binding`;
    const state = e.expired
      ? '<span class="badge badge-crit">منتهي</span>'
      : '<span class="badge badge-ok">مهيأ</span>';
    return `<tr><td>${esc(label)}</td><td><code>${id}</code></td>
      <td><form method="post" action="${action}" class="binding-form"><input name="address" aria-label="عنوان الربط المحاكى: ${esc(label)}" dir="ltr" spellcheck="false" autocomplete="off" maxlength="100" value="${esc(b.address)}" required><button class="btn btn-alt btn-sm" type="submit">استبدال</button></form></td>
      <td>${state}${id === 'site-host' ? '' : ` <span class="badge">الجيل ${toArNum(s.generation)}</span>`}</td>
      <td>${b.updated_at ? esc(new Date(b.updated_at).toLocaleString('ar')) : 'لم يُستبدل'}</td></tr>`;
  }).join('');
  return `<section class="card full"><h2>خريطة الربط المحاكاة</h2>
    <div class="sub">عنوان تجريبي غير سرّي يربط كل خانة بحسابها المحاكى. استبدال قاعدة بيانات: تُسترجع آخر نقطة حفظ في جيل جديد ويُتحقق منها قبل تفعيل العنوان الجديد، والفشل يبقي العنوان السابق. استبدال استضافة الموقع لا يغيّر روابط قواعد البيانات الأربع ولا عنوان الموقع.</div>
    <div class="table-scroll"><table><thead><tr><th>الخانة</th><th>المعرّف الثابت</th><th>عنوان الربط (تجريبي)</th><th>الحالة</th><th>آخر استبدال</th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="note">لا تُقبل إلا قيم <code dir="ltr">sim://</code> الوهمية؛ لا مفاتيح ولا كلمات سر ولا اتصال بالمزوّد. GitHub يحفظ نقاط الحفظ المضغوطة لبيانات الشركات فقط، لا عناوين الربط ولا الرموز.</p></section>`;
}

function providerPlaceholdersCard(slots, details=false) {
  const rows = slots.map(s => `<tr><td>${esc(s.label)}</td><td><span class="badge badge-off">${esc(s.status)}</span></td><td>${esc(s.account ?? 'غير معيّن')}</td>${details ? `<td>${esc(s.link ?? 'لا يوجد')}</td><td>${s.expiry ? `${esc(s.expiry.slice(0,10))} · ${toArNum(s.left)} يوم` : 'غير معروف'}</td>` : ''}</tr>`).join('');
  return `<section class="card ${details ? 'full' : ''}"><div class="row-between"><h2>أماكن حسابات المزوّد (Botkeep)</h2>${details ? '' : '<a class="link-btn" href="/infrastructure">حالة الحسابات</a>'}</div>
    <div class="sub">حسابات البنية التحتية الخاصة بنا، منفصلة عن الشركات المستضافة. لا توجد بيانات دخول محفوظة ولا اتصال فعلي بالمزوّد.</div>
    <table><thead><tr><th>الخانة</th><th>الحالة</th><th>الحساب المعيّن</th>${details ? '<th>الرابط</th><th>الانتهاء والمتبقي</th>' : ''}</tr></thead><tbody>${rows}</tbody></table>
    <p class="note">${details ? 'تعيينات المزوّد للعرض فقط ولا اتصال بالخدمة. التنبيهات التجريبية منفصلة ولا تعني وجود اشتراك نشط.' : 'خمس خانات: واحدة لاستضافة المواقع وأربع لقواعد البيانات.'}</p></section>`;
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
    <div class="note">يوزّع الموزّع السجلات حسب المجموعة ومعرّف السجل. يجمع القارئ نتائج المخازن الأربعة في صفحة واحدة لكل شركة، ويخزّن النتيجة المجمّعة في الكاش. إذا تعذّر مخزن فلا تُعرض نتيجة ناقصة أو قديمة. الأرقام قياس محلي وليست حمولة مزوّد حقيقي.</div>
  </section>`;
}

function addCompanyCard() {
  return `<section class="card"><h2>الشركات المستضافة</h2><div class="sub">${Object.keys(COMPANIES).length ? 'أضف شركة تجريبية أخرى.' : 'لا توجد شركات مستضافة بعد.'} موقع واحد وأربعة مخازن مستقلة لكل شركة.</div>
  <form method="post" action="/tenants/add" class="row-between"><label>اسم الشركة التجريبية <input required maxlength="120" name="name"></label><label>ريبو البيانات (اختياري) <input name="repo" placeholder="owner/repo" dir="ltr"></label><label>الفرع (اختياري) <input name="branch" placeholder="data-checkpoints" dir="ltr"></label><button class="btn" type="submit">إضافة شركة</button></form></section>`;
}
function alertsCard(p) {
  const rows = computeAlerts(p).map(a => `<tr><td>${esc(a.slot_label)}</td><td><span class="badge ${a.level === 'تحذير' ? 'badge-warn' : 'badge-crit'}">${esc(a.level)}</span></td><td>${esc(a.text)}</td></tr>`).join('');
  return `<section class="card"><div class="row-between"><h2>تنبيهات البنية التحتية</h2><a class="link-btn" href="/alerts">صفحة التنبيهات</a></div><div class="sub">انتهاء الفترة المجانية وضغط الذاكرة والتخزين في المحاكاة فقط.</div><table><thead><tr><th>الحساب</th><th>المستوى</th><th>التنبيه</th></tr></thead><tbody>${rows || '<tr><td colspan="3">لا تنبيهات في المحاكاة.</td></tr>'}</tbody></table></section>`;
}
function continuityCard(active, p, ready) {
  const rows = PROVIDER_SLOTS.map(({ store, label }) => {
    const s = p.slots[store];
    return `<tr><td>${label}</td><td>${toArNum(s.generation)}</td><td>${esc(s.checkpoints.at(-1)?.id ?? 'لم تُحفظ')}</td><td>${esc(s.resumed_from ?? 'لا يوجد')}</td><td class="actions"><form method="post" action="/provider/slots/${store}/checkpoint?account=${active.id}"><button class="btn btn-alt btn-sm" ${ready ? '' : 'disabled'}>حفظ</button></form><form method="post" action="/provider/slots/${store}/replace?account=${active.id}"><button class="btn btn-sm" ${s.checkpoints.length ? '' : 'disabled'}>استرجاع</button></form></td></tr>`;
  }).join('');
  return `<section class="card full"><h2>استبدال مخزن من آخر نقطة حفظ</h2><div class="sub">الخانات تخص بنيتنا التحتية، لا حسابات الشركات المستضافة. الاسترجاع لا يعيد الكتابات التي حصلت بعد نقطة الحفظ.</div><div class="table-scroll"><table><thead><tr><th>الخانة</th><th>الجيل</th><th>آخر حفظ محلي</th><th>استُرجع من</th><th>إجراء محلي</th></tr></thead><tbody>${rows}</tbody></table></div><p class="note">بيانات التشغيل ونقاط الحفظ اليدوية محلية. GitHub يحتوي فقط على الكود وعينات الاسترجاع الوهمية للاختبار.</p>
  <div class="row-between"><span>مصدر الموقع المحلي: ${esc(p.site_origins[active.id] ?? SITE_ORIGINS[0])} · <a href="/sites/${active.id}/"><code>/sites/${active.id}/</code></a></span><form method="post" action="/provider/site-origin/switch?account=${active.id}"><button class="btn btn-alt">تبديل المصدر دون تغيير العنوان</button></form></div></section>`;
}

const frameHref = (id, c) => `${id === 'today' ? '/' : `/lab/${id}`}${c ? `?account=${encodeURIComponent(c)}` : ''}`;

async function renderLab(id, activeId, extra='') {
  const screen = screens.find(s => s.id === id);
  const p = await readProvider();
  const active = COMPANIES[activeId] ?? Object.values(COMPANIES)[0];
  const reg = await readRegistry();
  const services = active ? reg.accounts[active.id]?.services ?? {} : {};
  const lastRun = active ? reg.pipelines.find(r => r.account === active.id) : null;
  const backups = active ? await listBackups(active.id) : [];
  const monitor = controller.status();
  const m = active ? metricsNs(active.id) : null;
  const state = {
    tenant: active ? {id:active.id, name:active.name} : null,
    companies: Object.values(COMPANIES).map(({id,name})=>({id,name})),
    slots: infrastructureSlots.map(([id,label]) => {
      const slot=id==='site-host'?p.site_host:p.slots[id];
      return {id,label,...slotExpiry(slot),generation:slot.generation,resumed:Boolean(slot.resumed_from),ram:slot.usage.ram,disk:slot.usage.disk};
    }),
    alerts: computeAlerts(p),
    stages: lastRun?.stages ?? [],
    run: lastRun ? {kind:SERVICE_KINDS[lastRun.kind]?.label,status:lastRun.status,ok:lastRun.status==='ناجح'} : null,
    services: Object.values(services).map(service=>({label:SERVICE_KINDS[service.kind].label,status:service.status})),
    backups, capacity:active ? capacityFor(active.id).tier : null,
    metrics: m ? {...m,source:SOURCE_LABELS[m.last_source]} : null,
    health: {label: monitor.storage_error || monitor.scan_error ? 'تعذّر تحديث المراقبة' : monitor.last_completed && monitor.last_matches_topology ? 'آخر جولة فحص محلية محفوظة' : 'بانتظار جولة فحص للإعداد الحالي'},
  };
  const serviceRows = Object.values(services).map((s) => {
    const kind = SERVICE_KINDS[s.kind];
    return `<tr>
      <td><span class="badge">${esc(kind.label)}</span></td>
      <td><span class="badge badge-ok">${esc(s.status)}</span></td>
      <td><a class="link-btn" href="${kind.link(active.id)}" target="_blank" rel="noopener">فتح الرابط ↗</a></td>
      <td class="sub" style="margin:0">${esc(s.note)}</td>
    </tr>`;
  }).join('');

  const backupRows = backups.length
    ? backups.map((b) => `<tr>
        <td>${esc(new Date(b.created_at).toLocaleString('ar'))}</td>
        <td>${b.bytes} بايت</td>
        <td><span class="badge">${esc(b.kind)}</span></td>
      </tr>`).join('')
    : `<tr><td colspan="3" class="empty">لا توجد لقطات بعد — أنشئ أول نسخة تجريبية.</td></tr>`;

  const needs = text => `<section class="card"><h2>${text}</h2><p>أضف شركة تجريبية أولا لتظهر عناصر التحكم.</p><a class="button" href="/lab/new-job">إضافة شركة</a></section>`;
  const serviceLinks = active ? `<section class="card"><h2>خدمات الحساب</h2><div class="table-scroll"><table><thead><tr><th>الخدمة</th><th>الحالة</th><th>الرابط</th><th>ملاحظة</th></tr></thead><tbody>${serviceRows}</tbody></table></div></section>` : '';
  const pipeline = active ? `<section class="card"><h2>خط أنابيب التوفير</h2><p class="sub">تحقق ← تخصيص ← توفير ← تسجيل ← فحص</p><div class="row-between"><form method="post" action="/pipeline/run?account=${active.id}&amp;kind=db"><button class="btn btn-alt" ${services.db?'disabled':''}>إنشاء قاعدة بيانات</button></form><form method="post" action="/pipeline/run?account=${active.id}&amp;kind=cache"><button class="btn btn-alt" ${services.cache?'disabled':''}>إنشاء ذاكرة مؤقتة</button></form></div>${lastRun ? `<p class="sub">${esc(lastRun.status)}</p><ol class="stages">${lastRun.stages.map(step=>`<li>${step.ok?'✓':'✗'} ${esc(step.name)} · ${esc(step.detail??'')}</li>`).join('')}</ol>` : ''}</section>` : '';
  const scale = active ? `<section class="card"><h2>مراحل توسّع قواعد البيانات</h2><p class="sub">محاكاة محلية لكل شركة، وليست ترقية موارد فعلية.</p><ol class="stages">
    <li><span class="mark">١</span><span>ترقية عمودية: مسار واحد أو مساران للقراءة، مع حدّ مختلف للكاش.</span></li>
    <li><span class="mark">٢</span><span>نسخة قراءة اختيارية بتأخير؛ الكتابة تبقى في المصدر.</span></li>
    <li><span class="mark">٣</span><span>تقسيم السجلات حسب الشهر داخل كل مخزن.</span></li>
    <li><span class="mark">٤</span><span>توزيع السجلات على أربعة مخازن وجمعها في صفحة واحدة.</span></li></ol>
    <div class="actions"><form method="post" action="/scaling/${active.id}/capacity?tier=${capacityFor(active.id).tier==='base'?'boosted':'base'}"><button class="btn btn-alt btn-sm">تبديل السعة المحاكاة</button></form><form method="post" action="/scaling/${active.id}/replica"><button class="btn btn-sm" ${services.db ? '' : 'disabled'}>تشغيل نسخة القراءة</button></form></div></section>` : '';
  const archive = active ? `<section class="card"><h2>حفظ بيانات الشركة</h2><p class="sub">ربط اسمي فقط، لا اتصال بـ GitHub من اللوحة.</p><div class="kv"><span>الريبو</span><code>${esc(active.checkpoint_target.repo)}</code></div><div class="kv"><span>فرع البيانات</span><code>${esc(active.checkpoint_target.branch)}</code></div>${services.db ? `<a class="link-btn" href="/checkpoints/${active.id}.json.gz">تنزيل نقطة حفظ مضغوطة للمخازن الأربعة</a>` : '<p class="note">شغّل المخازن أولاً.</p>'}</section>` : '';
  const snapshot = active ? `<section class="card">
    <div class="row-between">
      <div><h2>النسخ الاحتياطية</h2><div class="sub">لقطات لملفات الموقع التجريبي على هذا الجهاز فقط</div></div>
      <form method="post" action="/backup?account=${active.id}"><button class="btn" type="submit">إنشاء نسخة</button></form>
    </div>
    <table>
      <thead><tr><th>الوقت</th><th>الحجم</th><th>النوع</th></tr></thead>
      <tbody>${backupRows}</tbody>
    </table>
  </section>` : '';
  const resources = active ? `<section class="card"><h2>السيرفر</h2><p class="sub">مؤشرات محاكاة وليست قراءات حقيقية.</p>${meter('المعالج', active.usage.cpu)}${meter('الذاكرة', active.usage.ram)}${meter('التخزين', active.usage.disk)}</section>` : '';
  const continuity = active ? continuityCard(active,p,services.db) : '';
  const providerCard = () => infrastructureStatus().then(slots=>providerPlaceholdersCard(slots,true));
  const expiryDetail = () => `<section class="card"><h2>الحسابات الخمسة للمختبر</h2><p>تواريخ ونسب وهمية. التنبيه قبل الانتهاء بـ٧ أيام أو عند بلوغ ٨٥٪.</p><div class="table-scroll"><table><thead><tr><th>الحساب</th><th>المتبقي</th><th>الانتهاء</th><th>RAM</th><th>التخزين</th></tr></thead><tbody>${state.slots.map(s=>`<tr><td>${esc(s.label)}</td><td>${s.expired?'انتهت':`${toArNum(s.days_left)} يوم`}</td><td>${esc(new Date(s.ends_at).toLocaleDateString('ar'))}</td><td>${toArNum(s.ram)}٪</td><td>${toArNum(s.disk)}٪</td></tr>`).join('')}</tbody></table></div></section>`;
  let embedded = '';
  switch (id) {
    case 'today': embedded = `<section class="card"><h2>مركز التشغيل</h2><p>حالة المسار والربط لكل شركة.</p><a class="button accent" href="/operations${active ? `?account=${active.id}` : ''}">فتح مركز التشغيل</a></section>` + controllerCard() + serviceLinks + (active ? dataPathCard(active,m) + pipeline + scale + resources + continuity + archive + snapshot : '') + await providerCard() + bindingMapCard(p) + addCompanyCard() + alertsCard(p); break;
    case 'settings': embedded = controllerCard() + bindingMapCard(p) + await providerCard() + scale; break;
    case 'schedule': case 'activity': case 'stock': embedded = expiryDetail() + (id==='activity'?controllerCard():''); break;
    case 'new-job': case 'onboarding': embedded = addCompanyCard() + (id==='onboarding'?pipeline:''); break;
    case 'booking': case 'jobs': case 'job-detail': case 'mobile-job': embedded = pipeline || needs('خط أنابيب التوفير'); break;
    case 'map': case 'reports': case 'route': case 'hours': embedded = active ? dataPathCard(active,m) : ''; break;
    case 'quote': case 'mobile-quote': embedded = scale || needs('السعة المحلية'); break;
    case 'plans': embedded = scale + continuity; break;
    case 'estimates': embedded = serviceLinks; break;
    case 'profile': embedded = serviceLinks + archive + snapshot; break;
    case 'invoices': embedded = snapshot + continuity; break;
    case 'payments': embedded = continuity; break;
    case 'pay': case 'invoice-editor': embedded = archive || needs('حزمة البيانات المحلية'); break;
    case 'team': embedded = controllerCard(); break;
  }
  return renderScreen({screen,state,assets:{css:'/lab-ui.css'},href:(k,c=active?.id)=>frameHref(k,c),embedded:embedded+extra});
}

async function renderDbPage(cid) {
  const c = COMPANIES[cid];
  const storeRows = [];
  let hasError = false;
  const provider = await readProvider();
  for (const s of DB_STORES) {
    let data, failed = false;
    try { data = await dbRead(cid, s, provider.slots[s].generation); }
    catch { failed = true; hasError = true; }
    if (failed) {
      storeRows.push(`<tr>
        <td><code>${STORE_LABELS[s]}</code></td>
        <td><span class="badge badge-crit">متعذّر القراءة</span></td>
        <td>—</td>
      </tr>`);
      continue;
    }
    const collections = Object.entries(data.collections);
    const names = collections.map(([n]) => n).join('، ');
    const last = collections.flatMap(([, docs]) => docs).pop();
    storeRows.push(`<tr>
        <td><code>${STORE_LABELS[s]}</code></td>
        <td>${collections.length ? esc(names) : '—'}</td>
        <td>${last ? `<code>${esc(JSON.stringify(last))}</code>` : '—'}</td>
      </tr>`);
  }
  const body = `
  <section class="card">
    <div class="row-between">
      <div><h2>مخازن بيانات ${esc(c.name)}</h2><div class="sub">أربعة ملفات JSON محلية على هذا الجهاز — محاكاة لأربع قواعد بيانات تجريبية</div></div>
      <span class="status">${hasError ? 'متدهور' : 'يعمل'}</span>
    </div>
    <table>
      <thead><tr><th>المخزن</th><th>المجموعات</th><th>آخر سجل</th></tr></thead>
      <tbody>${storeRows.join('')}</tbody>
    </table>
    <div class="note">كل سجل موجود في مخزن واحد فقط. القراءة تجمع أجزاء المجموعة عبر المخازن الأربعة. واجهة برمجية محلية للتجربة: <code>GET /services/${cid}/db/api/&lt;مجموعة&gt;</code> و <code>POST /services/${cid}/db/api/&lt;مجموعة&gt;</code>. لا توجد قاعدة بيانات حقيقية ولا اتصال خارجي.</div>
  </section>
`;
  return renderLab('price-book', cid, body);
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
  const body = `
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
`;
  return renderLab('estimates', cid, body);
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

function safeDecodeParam(raw) {
  if (raw === undefined) return undefined;
  try { return decodeURIComponent(raw); }
  catch { throw error(400, 'مسار الطلب غير صالح'); }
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

const bindingsFile = path.join(DATA,'tenant-bindings.json');
async function tenantBindings() {
  if (stateEnabled()) { const d = await stateLoad('tenant-bindings'); if (d) return d; }
  try { return JSON.parse(await fs.readFile(bindingsFile,'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
}
async function operationState(cid) {
  const [p, services, bindings] = await Promise.all([readProvider(),getServices(cid),tenantBindings()]);
  const scope = {
    sites: services.site ? [[cid,currentOriginIndex(p,cid)]] : [], databases: services.db ? [cid] : [],
    generations: Object.fromEntries(DB_STORES.map(slot=>[slot,p.slots[slot].generation])),
  };
  const standby = {...scope, sites:scope.sites.map(([id,i])=>[id,1-i])};
  const [origin,backup,...stores] = await Promise.all([monitorProbe('site-host',scope),monitorProbe('site-host',standby),...DB_STORES.map(slot=>monitorProbe(slot,scope))]);
  const status = controller.status();
  const sweepAt = status.last_completed?.finished_at;
  const fresh = status.last_matches_topology && sweepAt && Date.now() - Date.parse(sweepAt) < 3 * status.interval_ms;
  return { checks: {origin:origin.health,standby:backup.health,stores:stores.map(s=>s.health)}, last:requests.get(cid) ?? null, bindings:bindings[cid] ?? {}, provider: providerStatus.view(),
    monitor: status.storage_error || status.scan_error ? 'تعذّر تحديث سجل الفحص' : fresh ? `جولة محفوظة: ${sweepAt}` : 'بانتظار نتيجة حديثة للإعداد الحالي' };
}

const server = http.createServer(async (req, res) => {
  if (PUBLIC_MODE) {
    const patchCookieValue = (v) => {
      const arr = Array.isArray(v) ? v : [v];
      return arr.map(c => (typeof c === 'string' && !/;\s*Secure\b/i.test(c)) ? `${c}; Secure` : c);
    };
    const origSetHeader = res.setHeader.bind(res);
    res.setHeader = (name, value) => String(name).toLowerCase() === 'set-cookie'
      ? origSetHeader(name, patchCookieValue(value))
      : origSetHeader(name, value);
    const origWriteHead = res.writeHead.bind(res);
    res.writeHead = (statusCode, reasonOrHeaders, maybeHeaders) => {
      if (reasonOrHeaders && typeof reasonOrHeaders === 'object') {
        const h = reasonOrHeaders;
        if (h['set-cookie']) h['set-cookie'] = patchCookieValue(h['set-cookie']);
        if (h['Set-Cookie']) h['Set-Cookie'] = patchCookieValue(h['Set-Cookie']);
        return origWriteHead(statusCode, h);
      }
      if (maybeHeaders && typeof maybeHeaders === 'object') {
        const h = { ...maybeHeaders };
        if (h['set-cookie']) h['set-cookie'] = patchCookieValue(h['set-cookie']);
        if (h['Set-Cookie']) h['Set-Cookie'] = patchCookieValue(h['Set-Cookie']);
        return origWriteHead(statusCode, reasonOrHeaders, h);
      }
      return origWriteHead(statusCode, reasonOrHeaders, maybeHeaders);
    };
  }

  try {
    res.setHeader('cache-control','private, no-store');
    res.setHeader('x-content-type-options','nosniff');
    res.setHeader('referrer-policy','same-origin');
    res.setHeader('content-security-policy',"default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    if (req.headers.host !== allowedHost || !req.url?.startsWith('/') || req.url.startsWith('//')) return plain(res,400,'عنوان المختبر غير صالح');
    const url = new URL(req.url, `http://${allowedHost}`);
    const wantsJson = (req.headers.accept ?? '').includes('application/json');
    const redirect = (location) => { res.writeHead(303, { location }); res.end(); };
    if (req.method === 'GET' && ['/lab-ui.css','/operations.css'].includes(url.pathname)) {
      res.writeHead(200, {'content-type':'text/css; charset=utf-8'});
      return res.end(url.pathname === '/lab-ui.css' ? labCss : operationsCss);
    }
    // Probe targets for a future HTTPS load balancer / external uptime monitor.
    // Liveness says only that the process answers; readiness checks the real
    // local dependencies (access file + latest saved sweep) and fails closed.
    if (req.method === 'GET' && url.pathname === '/healthz') return json(res, 200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/readyz') {
      const s = controller.status();
      // Readiness requires a sweep that is current in BOTH senses: recorded
      // against the live topology, measured here (not the last started sweep,
      // so a reconfiguration immediately reads unready), and fresh (a persisted
      // journal from long ago proves nothing about now).
      const topologyMatch = await controller.matchesLiveTopology();
      const sweepFresh = !!s.last_completed &&
        Date.now() - Date.parse(s.last_completed.finished_at) < 3 * s.interval_ms;
      // A persisted journal alone is never enough: a sweep must have completed
      // in THIS process, against the live topology, and recently.
      const results = s.last_completed?.results ?? [];
      const configuredSlots = results.filter(r => r.health !== 'not_configured').length;
      const notConfiguredSlots = results.length - configuredSlots;
      const sweep = !s.storage_error && !s.scan_error && s.completed_this_process === true &&
        topologyMatch && sweepFresh && results.every(r => r.failed === 0);
      const ready = access.configured && sweep;
      return json(res, ready ? 200 : 503, { ready,
        checks: { access: access.configured, sweep, sweepFresh, topology: topologyMatch },
        configuredSlots, notConfiguredSlots,
        at: new Date().toISOString() });
    }
    if (!access.configured) return plain(res,503,'اضبط ملف حسابات المختبر المحلي أولاً');
    if (req.method === 'POST' && (req.headers.origin !== undefined || req.headers.authorization === undefined) &&
        req.headers.origin !== publicOrigin) return plain(res,403,'مصدر الطلب غير مصرح');
    if (url.pathname === '/session/login' && req.method === 'GET') return html(res,200,loginPage());
    if (url.pathname === '/session/login' && req.method === 'POST') {
      if (!(req.headers['content-type'] ?? '').startsWith('application/x-www-form-urlencoded')) return plain(res,415,'صيغة غير صالحة');
      const key = new URLSearchParams(await readBody(req)).get('key');
      if (!access.login(req,res,key)) return html(res,401,loginPage('مفتاح الدخول غير صالح.'));
      return redirect('/operations');
    }
    const principal = access.principal(req);
    if (!principal) return req.method === 'GET' && url.pathname === '/' && !wantsJson ? redirect('/session/login') : plain(res,401,'يلزم تسجيل الدخول');
    const owner = principal.role === 'owner';
    if (owner && url.pathname === '/diag/db' && req.method === 'GET') {
      const out = { checkedAt: new Date().toISOString() };
      try {
        const fsp = await import('node:fs/promises');
        const poolsPath = process.env.LAB_POOLS_FILE || 'pools.json';
        let raw = '';
        try { raw = await fsp.readFile(poolsPath, 'utf8'); }
        catch (e) { out.pools = { path: poolsPath, error: 'read_failed: ' + (e.code || e.message) }; }
        if (raw) {
          let parsed = null, parseErr = null;
          try { parsed = JSON.parse(raw); } catch (e) { parseErr = e.message; }
          out.pools = { path: poolsPath, bytes: Buffer.byteLength(raw), parseOk: !parseErr, parseError: parseErr };
          const lab = parsed?.pools?.lab;
          if (lab) {
            out.shards = {};
            const pgMod = await import('pg');
            const pg = pgMod.default ?? pgMod;
            for (const [n, sconf] of Object.entries(lab.stores || {})) {
              const t0 = Date.now();
              const sslPref = String(sconf.ssl ?? 'auto').toLowerCase();
              const ssl = (sslPref === '1' || sslPref === 'true') ? { rejectUnauthorized: false } : false;
              const pool = new pg.Pool({ host: sconf.host, port: Number(sconf.port), user: sconf.user, password: sconf.password, database: sconf.db || 'postgres', ssl, max: 1, connectionTimeoutMillis: 4000 });
              try { await pool.query('SELECT 1'); out.shards['store-'+n] = { ok: true, ms: Date.now()-t0 }; }
              catch (e) { out.shards['store-'+n] = { ok: false, ms: Date.now()-t0, code: e.code || null, error: String(e.message||e).slice(0,200) }; }
              finally { await pool.end().catch(()=>{}); }
            }
            if (lab.redis_url) {
              const t0 = Date.now();
              try {
                const redisMod = await import('redis');
                const client = redisMod.createClient({ url: lab.redis_url, socket: { connectTimeout: 3000, reconnectStrategy: () => false } });
                client.on('error', () => {});
                await client.connect();
                const pong = await client.ping();
                out.redis = { ok: pong === 'PONG', ms: Date.now()-t0 };
                await client.quit();
              } catch (e) { out.redis = { ok: false, ms: Date.now()-t0, error: String(e.message||e).slice(0,200) }; }
            }
            if (lab.site_url) {
              const t0 = Date.now();
              try {
                const r = await fetch(lab.site_url, { signal: AbortSignal.timeout(5000) });
                const txt = await r.text();
                out.shell = { ok: r.ok, status: r.status, ms: Date.now()-t0, bytes: txt.length, marker: txt.includes('<!--LAB_CONTENT-->') };
              } catch (e) { out.shell = { ok: false, ms: Date.now()-t0, error: String(e.cause?.code || e.message || e).slice(0,200) }; }
            }
          }
        }
      } catch (e) { out.fatal = String(e.message||e).slice(0,200); }
      return json(res, 200, out);
    }

    if (url.pathname === '/session/logout' && req.method === 'POST') { access.logout(req,res); return redirect('/session/login'); }
    const requested = url.searchParams.get('account');
    const account = owner ? (requested || Object.keys(COMPANIES)[0]) : principal.tenant;
    if (!owner && (!COMPANIES[account] || (requested !== null && requested !== account) ||
        !tenantRoute(req.method,url.pathname,account) || url.searchParams.has('cache'))) return plain(res,404,'غير موجود');
    if (req.method === 'GET' && (url.pathname === '/operations' || !owner && url.pathname === '/')) {
      if (requested && !COMPANIES[account]) return plain(res,404,'حساب غير معروف');
      const company = COMPANIES[account];
      const state = company ? await operationState(account) : null;
      if (state && owner) {
        state.recovery = {...recovery.view(account),available:Boolean((await getServices(account)).db)};
        state.performance = performanceView(account);
        state.adapters = adapters.summary();
      }
      if (wantsJson) {
        const {monitor,...scoped} = state ?? {};
        return json(res,200,{ tenant: company ? {id:account,name:company.name} : null, ...scoped, ...(owner ? {monitor:monitor ?? null}: {}) });
      }
      return html(res,200,operationsPage({ company, owner, state, companies:owner ? Object.values(COMPANIES):[] }));
    }
    if (url.pathname === '/adapters/status') {
      if (!owner) return plain(res,404,'غير موجود');
      if (req.method !== 'GET') return plain(res,405,'للقراءة فقط');
      return json(res,200,adapters.summary());
    }
    if (url.pathname === '/adapters/probe') {
      if (!owner) return plain(res,404,'غير موجود');
      if (req.method !== 'POST') return plain(res,405,'طريقة غير مدعومة');
      return json(res,200,await adapters.probeAll());
    }
    if (url.pathname === '/operations/provider-status/refresh' && req.method === 'POST') {
      if (!owner) return plain(res,404,'غير موجود');
      const view = await providerStatus.checkNow();
      return wantsJson ? json(res,200,{ state: view.state, fresh: view.fresh, generatedAt: view.generatedAt }) : redirect(`/operations${account ? `?account=${account}` : ''}`);
    }
    const bind = url.pathname.match(/^\/operations\/bindings\/([a-z][a-z0-9-]*)\/([a-z0-9-]+)$/);
    if (bind && req.method === 'POST') {
      const [,cid,slot] = bind;
      if (!owner || !COMPANIES[cid] || !Object.hasOwn(components,slot)) return plain(res,404,'غير موجود');
      const raw = await readBody(req);
      let data;
      try {
        data = (req.headers['content-type'] ?? '').includes('application/json')
          ? JSON.parse(raw || '{}')
          : Object.fromEntries(new URLSearchParams(raw));
      } catch { throw error(400, 'الطلب غير صالح'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw error(400, 'الطلب غير صالح');
      const reference = typeof data.reference === 'string' ? data.reference : null;
      if (reference === null || reference !== '' && !/^sim:\/\/fixture\/[a-z0-9][a-z0-9-]{0,39}$/.test(reference)) return plain(res,400,'تُقبل مراجع sim://fixture/ الوهمية فقط');
      await withLock('tenant-binding-map',async () => {
        const all = await tenantBindings();
        all[cid] ??= {};
        if (reference) all[cid][slot] = reference;
        else delete all[cid][slot];
        await atomicJson(bindingsFile,all);
      });
      return wantsJson ? json(res,200,{slot,reference:reference || null}) : redirect(`/operations?account=${cid}`);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/lab/')) {
      const screen = screens.find(s => s.id === url.pathname.slice(5));
      if (!screen) return plain(res,404,'الشاشة غير موجودة');
      return html(res,200,await renderLab(screen.id,account));
    }
    if (url.pathname === '/tenants/add' && req.method === 'POST') {
      const raw = await readBody(req);
      let data;
      try { data = (req.headers['content-type'] ?? '').includes('application/json') ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw)); }
      catch { throw error(400, 'الطلب غير صالح'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw error(400, 'الطلب غير صالح');
      const tenant = await withLock('registry', () => addTenant(data));
      return wantsJson ? json(res, 201, tenant) : redirect(`/?account=${tenant.id}`);
    }
    const scale = url.pathname.match(/^\/scaling\/([a-z][a-z0-9-]*)\/(capacity|replica)$/);
    if (scale) {
      const [,cid,kind] = scale;
      if (!COMPANIES[cid]) throw error(404,'شركة غير معروفة');
      if (kind==='capacity') {
        const state=capacityFor(cid);
        if (req.method==='GET') return json(res,200,{tier:state.tier,peak:state.peak,...CAPACITY[state.tier]});
        if (req.method==='POST') {
          const tier=url.searchParams.get('tier');
          if (!Object.hasOwn(CAPACITY,tier)) throw error(400,'السعة غير صالحة');
          state.tier=tier; state.peak=state.active; invalidateContent(cid); drainCapacity(cid);
          return wantsJson ? json(res,200,{tier,...CAPACITY[tier]}) : redirect(`/?account=${cid}`);
        }
      } else {
        if (!(await getServices(cid)).db) throw error(409,'شغّل المخازن أولاً');
        if (req.method==='POST') {
          replicas.set(cid,{snapshot:null,pending:null}); await queueSiteReplica(cid);
          return wantsJson ? json(res,202,{lag_ms:REPLICA_LAG_MS}) : redirect(`/?account=${cid}`);
        }
        if (req.method==='GET') {
          const snapshot=publishDueReplica(cid);
          if (!snapshot) return json(res,503,{status:replicas.has(cid)?'pending':'disabled'});
          return json(res,200,{source_version:snapshot.version, primary_version:versions.get(cid)??0, docs:snapshot.docs});
        }
      }
      return plain(res,405,'طريقة غير مدعومة');
    }
    const archive = url.pathname.match(/^\/checkpoints\/([a-z][a-z0-9-]*)\.json\.gz$/);
    if (archive && req.method === 'GET') {
      if (!COMPANIES[archive[1]]) throw error(404, 'حساب غير معروف');
      if (recovery.busy()) throw error(429,'عامل الاستعادة مشغول');
      const { bytes: data } = await tenantArchive(archive[1]);
      res.writeHead(200, {'content-type':'application/gzip','content-disposition':`attachment; filename=${archive[1]}.json.gz`, 'cache-control':'no-store'});
      return res.end(data);
    }
    const recoveryRoute = url.pathname.match(/^\/recovery\/([a-z][a-z0-9-]*)(?:\/(latest\.json\.gz))?$/);
    if (recoveryRoute && owner) {
      const [,cid,download] = recoveryRoute;
      if (!COMPANIES[cid]) return plain(res,404,'حساب غير معروف');
      if (req.method === 'GET' && !download) return json(res,200,recovery.view(cid));
      if (req.method === 'POST' && !download) {
        if (!(await getServices(cid)).db) throw error(409,'شغّل المخازن الأربعة قبل الحفظ');
        if (encodingCheckpoint && !recovery.busy()) throw error(429,'عامل النسخ مشغول');
        const job = await recovery.enqueue(cid);
        return wantsJson ? json(res,202,job) : redirect(`/operations?account=${cid}`);
      }
      if (req.method === 'GET' && download) {
        const data = await recovery.download(cid);
        res.writeHead(200, {'content-type':'application/gzip','content-disposition':`attachment; filename=${cid}-verified.json.gz`});
        return res.end(data);
      }
      return plain(res,405,'طريقة غير مدعومة');
    }
    if (url.pathname === '/controller/status') {
      if (req.method !== 'GET') return plain(res, 405, 'للقراءة فقط');
      res.setHeader('cache-control', 'no-store');
      return json(res, 200, controller.status());
    }
    if (url.pathname === '/infrastructure') {
      if (req.method !== 'GET') return plain(res,405,'صفحة للقراءة فقط');
      const slots = await infrastructureStatus();
      return wantsJson ? json(res, 200, slots) : html(res,200,await renderLab('settings',account));
    }
    if (url.pathname === '/alerts' && req.method === 'GET') {
      return wantsJson ? json(res, 200, computeAlerts(await readProvider())) : html(res, 200, await renderLab('activity',account));
    }
    if (url.pathname === '/provider/site-origin/switch' && req.method === 'POST') {
      if (!COMPANIES[account]) throw error(404, 'حساب غير معروف');
      const origin = await withLock('provider', () => switchSiteOrigin(account));
      return wantsJson ? json(res, 200, origin) : redirect(`/?account=${account}`);
    }
    const slotAction = url.pathname.match(/^\/provider\/slots\/(store-[1-5])\/(checkpoint|replace)$/);
    if (slotAction && req.method === 'POST') {
      const [,slot, op] = slotAction;
      // Explicit test-only fixture mode, never enabled by default.
      const fixture = url.searchParams.get('fixture') === '1';
      if (fixture && process.env.LAB_TEST_FIXTURES !== '1') throw error(404, 'غير موجود');
      const result = await withLock('topology', () => withLock(`slot:${slot}`, () => op === 'replace' ? replaceSlot(slot, fixture) : checkpointSlot(slot)));
      return wantsJson ? json(res, 200, result) : redirect(COMPANIES[account] ? `/?account=${account}` : '/');
    }

    const bindingAction = url.pathname.match(/^\/provider\/slots\/(store-[1-5])\/binding$/);
    if (bindingAction && req.method === 'POST') {
      const [, slot] = bindingAction;
      const raw = await readBody(req);
      let data;
      try { data = (req.headers['content-type'] ?? '').includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw)); }
      catch { throw error(400, 'الطلب غير صالح'); }
      const result = await withLock('topology', () => withLock(`slot:${slot}`, () => replaceSlot(slot, false, data.address)));
      return wantsJson ? json(res, 200, result) : redirect('/infrastructure');
    }
    if (url.pathname === '/provider/site-host/binding' && req.method === 'POST') {
      const raw = await readBody(req);
      let data;
      try { data = (req.headers['content-type'] ?? '').includes('application/json') ? JSON.parse(raw || '{}') : Object.fromEntries(new URLSearchParams(raw)); }
      catch { throw error(400, 'الطلب غير صالح'); }
      const result = await replaceSiteHostBinding(data.address);
      return wantsJson ? json(res, 200, result) : redirect('/infrastructure');
    }

    if (url.pathname === '/' && req.method === 'GET') {
      html(res, 200, await renderLab('today', account));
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
        const run = await withLock(`pipeline:${account}`, () => kind === 'db' ? withLock('topology', () => runPipeline(account, kind)) : runPipeline(account, kind));
        if (wantsJson) return json(res, 200, run);
      } catch (run) {
        return plain(res, run.httpStatus ?? 500, run.error ?? 'فشل خط الأنابيب');
      }
      res.writeHead(303, { location: `/?account=${account}` });
      res.end();
      return;
    }

    const siteMatch = url.pathname.match(/^\/sites\/([a-z][a-z0-9-]*)\/?$/);
    if (siteMatch && req.method === 'GET') {
      const c = COMPANIES[siteMatch[1]];
      if (!c) return plain(res, 404, 'موقع غير معروف');
      const result = await routeSite(c.id, owner && url.searchParams.get('cache') === 'bypass');
      if (!result.body) return plain(res,503,'تعذّر المصدر المحلي الأساسي والاحتياطي');
      res.setHeader('x-lab-origin',result.origin);
      res.setHeader('x-lab-cache',result.cache);
      return html(res,200,result.body);
    }

    // Local measurements for the data path (synthetic services only).
    const metricsMatch = url.pathname.match(/^\/services\/([a-z][a-z0-9-]*)\/metrics\/?$/);
    if (metricsMatch && req.method === 'GET') {
      const cid = metricsMatch[1];
      if (!COMPANIES[cid]) return plain(res, 404, 'حساب غير معروف');
      return json(res, 200, metricsNs(cid));
    }

    // Simulated database service: HTML viewer + JSON API.
    const dbMatch = url.pathname.match(/^\/services\/([a-z][a-z0-9-]*)\/db(?:\/api\/([^/]+))?\/?$/);
    if (dbMatch) {
      const [, cid, rawCollection] = dbMatch;
      const collection = safeDecodeParam(rawCollection);
      if (!COMPANIES[cid]) return plain(res, 404, 'حساب غير معروف');
      const services = await getServices(cid);
      if (!services.db) return plain(res, 404, 'خدمة قاعدة البيانات غير موجودة — شغّل خط الأنابيب أولاً');
      if (!collection && req.method === 'GET') return html(res, 200, await renderDbPage(cid));
      if (collection && req.method === 'GET') {
        const month=url.searchParams.get('month');
        if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw error(400,'الشهر غير صالح');
        const { docs, missing } = await readCollection(cid, collection, await readProvider(), month);
        return missing.length ? json(res, 503, { collection, missing }) : json(res, 200, { collection, shards: DB_STORES, docs });
      }
      if (collection && req.method === 'POST') {
        let doc = {};
        const raw = await readBody(req);
        if (raw) {
          try { doc = JSON.parse(raw); } catch { return json(res, 400, { error: 'JSON غير صالح' }); }
        }
        if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) return json(res, 400, { error: 'السجل يجب أن يكون كائناً' });
        if (doc.created_at !== undefined && (typeof doc.created_at !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])-\d{2}T/.test(doc.created_at) || !Number.isFinite(Date.parse(doc.created_at)))) throw error(400,'تاريخ السجل غير صالح');
        const { stored, store } = await dbAddDoc(cid, collection, doc);
        if (collection === SITE_COLLECTION) await cacheBump(cid, 'تحديثات_الموقع');
        return json(res, 201, { ...stored, store, store_label: STORE_LABELS[store] });
      }
      return plain(res, 405, 'طريقة غير مدعومة');
    }

    // Simulated cache/coordination service: HTML viewer + JSON API.
    const cacheMatch = url.pathname.match(/^\/services\/([a-z][a-z0-9-]*)\/cache(?:\/api\/(set|get|counter)(?:\/([^/]+))?)?\/?$/);
    if (cacheMatch) {
      const [, cid, op, rawKey] = cacheMatch;
      const key = safeDecodeParam(rawKey);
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
        if (!body || typeof body.key !== 'string' || !body.key || body.key === SITE_CACHE_KEY) return json(res, 400, { error: 'المفتاح مطلوب' });
        return json(res, 200, await cacheSet(cid, body.key, body.value ?? null, Number(body.ttl_ms) || 60000));
      }
      if (op === 'get' && key && req.method === 'GET') return json(res, 200, await cacheGet(cid, key));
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
    plain(res, err.status ?? 500, err.status ? err.message : 'خطأ داخلي');
  }
});

if (process.argv[2] === 'restore') {
  await restoreArchive(...process.argv.slice(3));
} else {
await ensureSeed();
await recovery.start(Object.keys(COMPANIES));
await controller.start();
await providerStatus.start();
const bindHost = PUBLIC_MODE ? (process.env.LAB_BIND_HOST || '0.0.0.0') : '127.0.0.1';
server.listen(PORT, bindHost, () => {
  console.log(PUBLIC_MODE ? `hosting-lab listening on ${publicOrigin}/` : `hosting-lab listening on http://127.0.0.1:${PORT}/`);
});
}
