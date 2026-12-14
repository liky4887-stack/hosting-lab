// Hosting Lab — local prototype of a multi-account hosting panel.
// Everything here is local and synthetic: fictional companies, simulated
// server meters, a simulated provisioning pipeline, and databases/caches/
// backups that never leave this machine.
// Run with Node 22:  node server.mjs   then open http://127.0.0.1:7300/

import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createController } from './controller.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(process.env.LAB_DATA_DIR || path.join(ROOT, 'data'));
const PORT = Number(process.env.PORT) || 7300;
const MAX_BODY = 64 * 1024;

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
    tag: 'حساب وهمي',
    plan: 'خطة تجريبية',
    siteTitle: siteTitle || name,
    siteText: siteText || 'موقع تجريبي مستضاف محلياً داخل مختبر الاستضافة.',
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
  db: { label: 'مخازن بيانات (٤)', link: (cid) => `/services/${cid}/db`, note: 'أربعة ملفات JSON محلية — محاكاة' },
  cache: { label: 'ذاكرة مؤقتة وتنسيق', link: (cid) => `/services/${cid}/cache`, note: 'داخل العملية — تُصفَّر عند إعادة التشغيل' },
};
const PIPELINE_KINDS = ['db', 'cache'];
const STAGES = ['التحقق', 'تخصيص الموارد', 'التوفير', 'التسجيل', 'الفحص'];

const backupsDir = (cid) => path.join(DATA, 'backups', cid);
const siteFile = (cid, origin = 0) => path.join(DATA, 'sites', cid, `origin-${origin + 1}.html`);
// Four named data stores per account, standing in for the four database
// slots of the trial layout. Each store is one local JSON file.
const DB_STORES = ['store-1', 'store-2', 'store-3', 'store-4'];
const STORE_LABELS = { 'store-1': 'مخزن-١', 'store-2': 'مخزن-٢', 'store-3': 'مخزن-٣', 'store-4': 'مخزن-٤' };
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
const PROVIDER_SLOTS = DB_STORES.map((store, i) => ({ store, label: `قاعدة بيانات ${['١', '٢', '٣', '٤'][i]}` }));
const TRIAL_DAYS = 30;
// Synthetic seed: one slot near expiry (store-1, 3 days left), one under
// simulated memory pressure (store-2, 88% RAM) so alert states are visible.
const SLOT_SEED = {
  'store-1': { days_ago: 27, ram: 41, disk: 33 },
  'store-2': { days_ago: 10, ram: 88, disk: 47 },
  'store-3': { days_ago: 2, ram: 55, disk: 21 },
  'store-4': { days_ago: 15, ram: 23, disk: 62 },
};
// Synthetic site-hosting accounts of our own company. The site's address in
// the lab stays the same whichever origin account serves it.
const SITE_ORIGINS = ['حساب استضافة-١', 'حساب استضافة-٢'];
const providerFile = () => path.join(DATA, 'provider.json');
const checkpointsDir = (slot) => path.join(DATA, 'checkpoints', slot);
const toArNum = (n) => String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);

async function readProvider() {
  try {
    return JSON.parse(await fs.readFile(providerFile(), 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { slots: {}, site_origins: {}, swaps: [] };
  }
}
async function writeProvider(p) {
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
  try {
    return JSON.parse(await fs.readFile(registryFile(), 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return { accounts: {}, pipelines: [] };
  }
}
async function writeRegistry(reg) {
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
  const data = expandPartitions(JSON.parse(await fs.readFile(dbFile(cid, store, generation), 'utf8')), month);
  validateRecords(data, store);
  return data;
}
function validateRecords(data, store) {
  if (!data?.collections || Object.getPrototypeOf(data.collections) !== Object.prototype) throw new Error('invalid shard');
  for (const [name, docs] of Object.entries(data.collections)) {
    if (!Array.isArray(docs) || docs.some(d => !d || typeof d.id !== 'string' || routeStore(name, d.id) !== store) ||
      new Set(docs.map(d => d.id)).size !== docs.length) throw new Error('invalid shard records');
  }
}
function routeStore(collection, id) {
  let h = 0;
  for (const ch of `${collection}:${id}`) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return DB_STORES[h % DB_STORES.length];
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
function invalidateContent(cid) {
  versions.set(cid, (versions.get(cid) ?? 0) + 1);
  cacheNs(cid).delete(SITE_CACHE_KEY);
}
async function dbAddDoc(cid, collection, doc) {
  const stored = { ...doc, id: randomUUID(), created_at: doc.created_at ?? new Date().toISOString() };
  const store = routeStore(collection, stored.id);
  await withLock(`slot:${store}`, async () => {
    const generation = (await readProvider()).slots[store].generation;
    const data = await dbRead(cid, store, generation);
    const docs = Object.hasOwn(data.collections, collection) ? data.collections[collection] : [];
    Object.defineProperty(data.collections, collection, { value: [...docs, stored], writable: true, enumerable: true, configurable: true });
    await atomicJson(dbFile(cid, store, generation), partitionForDisk(data));
    if (collection === SITE_COLLECTION) invalidateContent(cid);
  });
  if (collection === SITE_COLLECTION) await queueSiteReplica(cid);
  return { stored, store };
}

const monthOf = d => /^\d{4}-(0[1-9]|1[0-2])/.test(d.created_at ?? '') ? d.created_at.slice(0,7) : 'legacy';
function partitionForDisk(data) {
  const partitions = Object.create(null);
  for (const [name, records] of Object.entries(data.collections)) {
    for (const d of records) {
      const month = monthOf(d);
      partitions[month] ??= Object.create(null);
      (partitions[month][name] ??= []).push(d);
    }
  }
  return { format: 2, partitions };
}
function expandPartitions(raw, month) {
  // Legacy files and checked-in synthetic fixtures use the portable format.
  if (raw.format !== 2) {
    if (!month) return raw;
    return { collections: Object.fromEntries(Object.entries(raw.collections).map(([n, docs]) => [n, docs.filter(d=>monthOf(d)===month)])) };
  }
  if (!raw.partitions || Object.getPrototypeOf(raw.partitions) !== Object.prototype) throw new Error('invalid shard partitions');
  const collections = Object.create(null);
  for (const [key,bucket] of Object.entries(raw.partitions)) {
    if (month && key !== month) continue;
    if (!bucket || Object.getPrototypeOf(bucket) !== Object.prototype) throw new Error('invalid partition bucket');
    for (const [name, records] of Object.entries(bucket)) {
      if (!Array.isArray(records) || records.some(d=>monthOf(d)!==key)) throw new Error('record in wrong month');
      (collections[name] ??= []).push(...records);
    }
  }
  return { collections: { ...collections } };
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
const metrics = new Map(); // cid -> { requests, cache_hits, cache_misses, db_reads, routes, failures, last_source, last_ms }
function metricsNs(cid) {
  if (!metrics.has(cid)) {
    metrics.set(cid, { requests: 0, cache_hits: 0, cache_misses: 0, db_reads: 0, routes: {}, failures: {}, last_source: null, last_ms: null });
  }
  return metrics.get(cid);
}
async function loadSiteContent(cid) {
  const m = metricsNs(cid);
  m.requests += 1;
  const t0 = performance.now();
  const v = versions.get(cid) ?? 0;
  const provider = await readProvider();
  const identity = DB_STORES.map(store => provider.slots[store].generation).join(':');
  const prior = cacheGet(cid, SITE_CACHE_KEY);
  for (const store of DB_STORES) m.routes[store] = (m.routes[store] ?? 0) + 1;
  // Check every shard before serving a cached aggregate. Reads use a
  // single generation map so an in-flight switch never mixes generations.
  const health = await Promise.allSettled(DB_STORES.map(store => fs.stat(dbFile(cid, store, provider.slots[store].generation))));
  const stamps = health.every(r => r.status === 'fulfilled') ? health.map(r => `${r.value.ino}:${r.value.mtimeMs}:${r.value.size}`).join(':') : null;
  let source, docs;
  if (stamps && prior.hit && prior.value.identity === identity && prior.value.stamps === stamps && v === (versions.get(cid) ?? 0)) {
    source = 'cache'; docs = prior.value.docs; m.cache_hits++;
  } else {
    m.cache_misses++;
    m.db_reads += DB_STORES.length;
    const combined = await readCollection(cid, SITE_COLLECTION, provider);
    for (const store of combined.missing) m.failures[store] = (m.failures[store] ?? 0) + 1;
    source = combined.missing.length ? 'degraded' : 'db';
    docs = source === 'degraded' ? [] : combined.docs;
    if (source === 'db' && stamps && v === (versions.get(cid) ?? 0) && Buffer.byteLength(JSON.stringify(docs)) <= CAPACITY[capacityFor(cid).tier].ram) cacheSet(cid, SITE_CACHE_KEY, { docs, identity, stamps }, SITE_CACHE_TTL);
  }
  m.last_source = source;
  m.last_ms = Math.round((performance.now() - t0) * 100) / 100;
  return { docs, source, store: 'المخازن الأربعة' };
}
async function serveSite(cid, originIndex = 0) {
  const services = await getServices(cid);
  const shell = await fs.readFile(siteFile(cid, originIndex), 'utf8');
  if (services.db) {
    const data = await inCapacity(cid, () => loadSiteContent(cid));
    return shell.replace('<!--LAB_CONTENT-->', () => renderSiteContent({ ...data, ms: metricsNs(cid).last_ms }));
  }
  return shell;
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
    return `مساحة اسم محاكاة: ${kind}_${cid} (حصص وهمية ضمن الخطة التجريبية)`;
  });
  await stage('التوفير', async () => {
    if (kind === 'db') {
      await Promise.all(DB_STORES.map(store => withLock(`slot:${store}`, async () => {
        const g = (await readProvider()).slots[store].generation;
        await atomicJson(dbFile(cid, store, g), { collections: {} });
      })));
      await dbAddDoc(cid, 'ملاحظات', { نص: 'سجل تجريبي أنشأه خط الأنابيب' });
      await dbAddDoc(cid, SITE_COLLECTION, {
        عنوان: `إعلان ${COMPANIES[cid].siteTitle} التجريبي`,
        نص: 'محتوى وهمي أنشأه خط الأنابيب؛ يُقرأ من المخازن عبر الموزّع والذاكرة المؤقتة.',
      });
      return 'أنشأ أربعة مخازن JSON محلية مع سجل تجريبي ومحتوى موقع وهمي';
    }
    cacheNs(cid); // create the in-memory namespace
    return 'أنشئت مساحة الذاكرة المؤقتة داخل العملية';
  });
  let record;
  await stage('التسجيل', async () => {
    record = { kind, status: 'يعمل', created_at: new Date().toISOString(), note: SERVICE_KINDS[kind].note };
    return 'جُهّز تسجيل الخدمة؛ تصبح متاحة بعد الفحص';
  });
  await stage('الفحص', async () => {
    if (kind === 'db') {
      const provider = await readProvider();
      await Promise.all(DB_STORES.map(s => dbRead(cid, s, provider.slots[s].generation)));
      return 'فُحصت المخازن الأربعة';
    }
    cacheSet(cid, '__health__', 'ok', 5000);
    const got = cacheGet(cid, '__health__');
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
  for (const cid of active) {
    await atomicJson(dbFile(cid, slot, next), snap.tenants[cid]);
    if (!isDeepStrictEqual(await dbRead(cid, slot, next), snap.tenants[cid])) throw error(409, 'تعذر التحقق من البيانات');
  }
  const run = { slot, generation: next, checkpoint_id: snap.checkpoint_id, source: useFixture ? 'versioned-fixture' : 'local', ...(newAddress ? { binding_address: newAddress } : {}), finished_at: new Date().toISOString() };
  await withLock('provider', async () => {
    const current = await readProvider();
    Object.assign(current.slots[slot], { generation: next, fixture_binding: replacementBinding, binding: { address: newAddress ?? current.slots[slot].binding?.address, updated_at: newAddress ? run.finished_at : current.slots[slot].binding?.updated_at ?? null }, replaced_at: run.finished_at, resumed_from: snap.checkpoint_id, started_at: run.finished_at, usage: { ram: 12, disk: 8 } });
    current.swaps = [run, ...current.swaps].slice(0,20);
    await writeProvider(current);
  });
  for (const cid of active) { invalidateContent(cid); replicas.delete(cid); }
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
  const p = await readProvider();
  const address = validateBindingAddress(input, p.site_host.binding?.address);
  // Verify every active tenant site is servable before the mapping moves.
  const reg = await readRegistry();
  for (const cid of Object.keys(reg.accounts).filter((id) => COMPANIES[id])) await fs.access(siteFile(cid, currentOriginIndex(p, cid)));
  const run = { slot: 'site-host', binding_address: address, finished_at: new Date().toISOString() };
  await withLock('provider', async () => {
    const current = await readProvider();
    current.site_host.binding = { address, updated_at: run.finished_at };
    current.site_host.started_at = run.finished_at;
    current.site_host.usage = { ram: 9, disk: 5 };
    current.swaps = [run, ...current.swaps].slice(0, 20);
    await writeProvider(current);
  });
  return run;
}

async function currentOrigin(cid) {
  return currentOriginIndex(await readProvider(), cid);
}

const currentOriginIndex = (provider,cid) => Math.max(0, SITE_ORIGINS.indexOf(provider.site_origins[cid]));

// A single atomic archive contains the tenant profile, site shells, and the
// four verified shard partitions. Runtime bundles are never pushed by this app.
const withSlots = fn => DB_STORES.reduceRight((next, slot) => () => withLock(`slot:${slot}`, next), fn)();
async function tenantArchive(cid) {
  return withLock('topology', () => withSlots(async () => {
    const reg = await readRegistry();
    const profile = reg.accounts[cid]?.profile;
    if (!profile || !reg.accounts[cid].services.db) throw error(409, 'شغّل المخازن الأربعة قبل الحفظ');
    const provider = await readProvider();
    const shards = Object.fromEntries(await Promise.all(DB_STORES.map(async slot => [slot, await dbRead(cid,slot,provider.slots[slot].generation)])));
    const origin = currentOriginIndex(provider, cid);
    return gzipSync(JSON.stringify({ version: 1, checkpoint_id: randomUUID(), created_at: new Date().toISOString(), tenant: cid,
      destination: profile.checkpoint_target, profile, origin, shards }), {level: 9});
  }));
}
async function restoreArchive(input, tenant, repo, branch) {
  if (!process.env.LAB_DATA_DIR || !safeTenant(tenant) || !safeRepo(repo) || !safeBranch(branch)) throw new Error('Provide isolated LAB_DATA_DIR and expected tenant/repository/branch.');
  const bundle = JSON.parse(gunzipSync(await fs.readFile(input), {maxOutputLength: 64*1024*1024}));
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
    try { await fs.access(DATA); throw new Error('Restore destination already exists.'); }
    catch (e) { if(e.code!=='ENOENT') throw e; }
    await fs.rename(stage, DATA);
    console.log(`restored ${tenant} from ${bundle.checkpoint_id}`);
  } finally { await fs.rm(stage,{recursive:true,force:true}); }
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
  const rendered = await serveSite(cid, await currentOrigin(cid)); // snapshot what the site serves now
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
  // No tenant seeding: the default dashboard is a clean, empty view. Only
  // local directories and the provider-slot file are prepared.
  await fs.mkdir(DATA, { recursive: true });
  await loadTenants();
  await ensureProvider();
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
  .badge-warn{color:#f2c879;background:#3a2b12;border:1px solid #54411f;border-radius:999px;padding:3px 10px;font-size:11.5px;white-space:nowrap}
  .badge-crit{color:#f59a9a;background:#3a1618;border:1px solid #5c2225;border-radius:999px;padding:3px 10px;font-size:11.5px;white-space:nowrap}
  .btn-sm{padding:6px 10px;font-size:12px}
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
  .overview{max-width:1180px;margin:auto;grid-template-columns:1.15fr 1fr}.overview .card:first-child{grid-row:span 2}
  .full{grid-column:1/-1}.table-scroll{overflow:auto}.actions form{display:inline-block;margin:3px} .card{min-width:0}.sub,.note{line-height:1.65}.note{color:#9aa5b8}
  input{padding:8px 10px;background:#0b0e13;color:#eef1f6;border:1px solid #3b465c;border-radius:8px;font:inherit;max-width:100%} label{color:#c6cdda;line-height:2}
  .binding-form{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.binding-form input{min-width:230px;flex:1;font-family:ui-monospace,Consolas,monospace;font-size:12px;direction:ltr;text-align:left}
  @media (max-width:720px){header,main,.tabs{padding-right:12px;padding-left:12px}main,.overview{grid-template-columns:minmax(0,1fr)}.card{padding:14px}.overview .card:first-child{grid-row:auto} .table-scroll table{min-width:550px} th,td{overflow-wrap:anywhere}.badge{white-space:nowrap;padding-inline:6px}}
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
  const tenants = Object.values(COMPANIES);
  if (!tenants.length) return '';
  return `<div class="tabs">${tenants.map((c) =>
    `<a class="tab ${c.id === activeId ? 'tab-active' : ''}" href="/?account=${c.id}">
      <span class="dot" style="background:${c.accent}"></span>${esc(c.name)}</a>`).join('')}</div>`;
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
        const shell = await fs.readFile(siteFile(...target), 'utf8');
        if (!shell.includes('<!--LAB_CONTENT-->')) throw new Error('Invalid local site shell');
      } else await dbRead(target, slot, ctx.generations[slot]);
    } catch { failed++; }
  }
  return { health: failed ? 'degraded' : targets.length ? 'ok' : 'not_configured',
    checked: targets.length, failed, generation: site ? null : ctx.generations[slot] };
}
const testController = process.env.LAB_TEST_FIXTURES === '1';
const testMonitorDelay = testController && Number(process.env.LAB_TEST_MONITOR_STEP_MS);
const controller = createController({ file: path.join(DATA, 'controller.json'), write: atomicJson,
  slots: infrastructureSlots.map(([slot]) => slot), scope: monitorScope, probe: monitorProbe,
  intervalMs: testController && Number(process.env.LAB_TEST_MONITOR_INTERVAL_MS) || 5000,
  afterStep: testMonitorDelay > 0 ? () => new Promise(resolve => setTimeout(resolve, testMonitorDelay)) : undefined,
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
async function renderInfrastructure() {
  const provider = await readProvider();
  const rows = infrastructureSlots.map(([id,label]) => `<tr><td>${esc(label)}</td><td><code>${id}</code></td><td>${id === 'site-host' ? 'عنوان الموقع المحلي ← مصدر العرض' : `الموزّع ← جزء واحد لكل سجل · الجيل ${toArNum(provider.slots[id].generation)} · ${provider.slots[id].resumed_from ? 'استُبدل الربط المحاكى' : 'ربط محلي محاكى'}`}</td></tr>`).join('');
  return pageShell('حالة البنية التحتية', `${headerHtml()}<main>${controllerCard()}${bindingMapCard(provider)}${providerPlaceholdersCard(await infrastructureStatus(),true)}
    <section class="card full"><h2>كيف ترتبط الخانات داخل التطبيق؟</h2>
      <p class="sub">عنوان الموقع ← قارئ التطبيق والموزّع ← أربع حصص بيانات. القارئ يجمع النتائج ويستخدم كاش الشركة. قواعد البيانات لا تتصل ببعضها مباشرة.</p>
      <table><thead><tr><th>الخانة</th><th>معرّف ثابت (غير سرّي)</th><th>الربط في المحاكاة</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="note">عند الاستبدال يبقى معرّف الخانة نفسه: استرجاع نقطة الحفظ ← التحقق من البيانات في الجيل الجديد ← تفعيل مرجع الربط الجديد لهذه الخانة فقط، دون إعادة استخدام المرجع السابق. إذا فشل التحقق يبقى الربط السابق. لا توجد روابط حقيقية أو بيانات دخول.</p>
    </section></main>`);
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
      <td><form method="post" action="${action}" class="binding-form"><input name="address" dir="ltr" spellcheck="false" autocomplete="off" maxlength="100" value="${esc(b.address)}" required><button class="btn btn-alt btn-sm" type="submit">استبدال</button></form></td>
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
    <p class="note">${details ? 'تعيينات المزوّد للعرض فقط وتبقى غير متصلة. التنبيهات التجريبية منفصلة ولا تعني وجود اشتراك نشط.' : 'خمس خانات: واحدة لاستضافة المواقع وأربع لقواعد البيانات.'}</p></section>`;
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
async function renderAlertsPage() {
  const p = await readProvider();
  const slots = [...PROVIDER_SLOTS.map(s => [s.label, p.slots[s.store]]), ['استضافة المواقع', p.site_host]];
  const rows = slots.map(([label, s]) => {
    const e = slotExpiry(s);
    return `<tr><td>${label}</td><td>${e.expired ? 'انتهت' : `${toArNum(e.days_left)} يوم`}</td><td>${new Date(e.ends_at).toLocaleDateString('ar')}</td><td>${toArNum(s.usage.ram)}٪</td><td>${toArNum(s.usage.disk)}٪</td></tr>`;
  }).join('');
  return pageShell('التنبيهات', `${headerHtml()}<main>${alertsCard(p)}<section class="card wide"><h2>الحسابات الخمسة للمختبر</h2><p class="sub">تواريخ ونسب وهمية، لا توجد مراقبة لحسابات فعلية. يظهر تنبيه قبل الانتهاء بـ٧ أيام أو عند وصول الاستخدام إلى ٨٥٪.</p><table><thead><tr><th>الحساب</th><th>المتبقي</th><th>الانتهاء</th><th>RAM</th><th>التخزين</th></tr></thead><tbody>${rows}</tbody></table></section></main>`);
}
function continuityCard(active, p, ready) {
  const rows = PROVIDER_SLOTS.map(({ store, label }) => {
    const s = p.slots[store];
    return `<tr><td>${label}</td><td>${toArNum(s.generation)}</td><td>${esc(s.checkpoints.at(-1)?.id ?? 'لم تُحفظ')}</td><td>${esc(s.resumed_from ?? 'لا يوجد')}</td><td class="actions"><form method="post" action="/provider/slots/${store}/checkpoint?account=${active.id}"><button class="btn btn-alt btn-sm" ${ready ? '' : 'disabled'}>حفظ</button></form><form method="post" action="/provider/slots/${store}/replace?account=${active.id}"><button class="btn btn-sm" ${s.checkpoints.length ? '' : 'disabled'}>استرجاع</button></form></td></tr>`;
  }).join('');
  return `<section class="card full"><h2>استبدال مخزن من آخر نقطة حفظ</h2><div class="sub">الخانات تخص بنيتنا التحتية، لا حسابات الشركات المستضافة. الاسترجاع لا يعيد الكتابات التي حصلت بعد نقطة الحفظ.</div><div class="table-scroll"><table><thead><tr><th>الخانة</th><th>الجيل</th><th>آخر حفظ محلي</th><th>استُرجع من</th><th>إجراء محلي</th></tr></thead><tbody>${rows}</tbody></table></div><p class="note">بيانات التشغيل ونقاط الحفظ اليدوية محلية. GitHub يحتوي فقط على الكود وعينات الاسترجاع الوهمية للاختبار.</p>
  <div class="row-between"><span>مصدر الموقع المحلي: ${esc(p.site_origins[active.id] ?? SITE_ORIGINS[0])} · <a href="/sites/${active.id}/"><code>/sites/${active.id}/</code></a></span><form method="post" action="/provider/site-origin/switch?account=${active.id}"><button class="btn btn-alt">تبديل المصدر دون تغيير العنوان</button></form></div></section>`;
}

async function renderDashboard(activeId) {
  const p = await readProvider();
  const slots = await infrastructureStatus();
  const active = COMPANIES[activeId] ?? Object.values(COMPANIES)[0];
  if (!active) return pageShell('مختبر الاستضافة', `${headerHtml()}<main class="overview">${providerPlaceholdersCard(slots)}${bindingMapCard(p)}${controllerCard()}${addCompanyCard()}${alertsCard(p)}</main>`);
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
  <section class="card"><h2>مراحل توسّع قواعد البيانات</h2><p class="sub">محاكاة محلية لكل شركة، وليست ترقية موارد فعلية.</p><ol class="stages">
    <li><span class="mark">١</span><span>ترقية عمودية: مسار واحد أو مساران للقراءة، مع حدّ مختلف للكاش.</span></li>
    <li><span class="mark">٢</span><span>نسخة قراءة اختيارية بتأخير؛ الكتابة تبقى في المصدر.</span></li>
    <li><span class="mark">٣</span><span>تقسيم السجلات حسب الشهر داخل كل مخزن.</span></li>
    <li><span class="mark">٤</span><span>توزيع السجلات على أربعة مخازن وجمعها في صفحة واحدة.</span></li></ol>
    <div class="actions"><form method="post" action="/scaling/${active.id}/capacity?tier=${capacityFor(active.id).tier==='base'?'boosted':'base'}"><button class="btn btn-alt btn-sm">تبديل السعة المحاكاة</button></form><form method="post" action="/scaling/${active.id}/replica"><button class="btn btn-sm" ${services.db ? '' : 'disabled'}>تشغيل نسخة القراءة</button></form></div></section>
  ${providerPlaceholdersCard(slots)}
  ${bindingMapCard(p)}
  ${controllerCard()}
  ${addCompanyCard()}
  ${alertsCard(p)}
  ${continuityCard(active, p, services.db)}
  <section class="card"><h2>حفظ بيانات الشركة</h2><p class="sub">ربط اسمي فقط، لا اتصال بـ GitHub من اللوحة.</p><div class="kv"><span>الريبو</span><code>${esc(active.checkpoint_target.repo)}</code></div><div class="kv"><span>فرع البيانات</span><code>${esc(active.checkpoint_target.branch)}</code></div>${services.db ? `<a class="link-btn" href="/checkpoints/${active.id}.json.gz">تنزيل نقطة حفظ مضغوطة للمخازن الأربعة</a>` : '<p class="note">شغّل المخازن أولاً.</p>'}</section>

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
  const provider = await readProvider();
  for (const s of DB_STORES) {
    const data = await dbRead(cid, s, provider.slots[s].generation).catch(() => ({ collections: {} }));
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
    <div class="note">كل سجل موجود في مخزن واحد فقط. القراءة تجمع أجزاء المجموعة عبر المخازن الأربعة. واجهة برمجية محلية للتجربة: <code>GET /services/${cid}/db/api/&lt;مجموعة&gt;</code> و <code>POST /services/${cid}/db/api/&lt;مجموعة&gt;</code>. لا توجد قاعدة بيانات حقيقية ولا اتصال خارجي.</div>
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
    const account = url.searchParams.get('account') || Object.keys(COMPANIES)[0];
    const wantsJson = (req.headers.accept ?? '').includes('application/json');
    const redirect = (location) => { res.writeHead(303, { location }); res.end(); };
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
      const data = await tenantArchive(archive[1]);
      res.writeHead(200, {'content-type':'application/gzip','content-disposition':`attachment; filename=${archive[1]}.json.gz`, 'cache-control':'no-store'});
      return res.end(data);
    }
    if (url.pathname === '/controller/status') {
      if (req.method !== 'GET') return plain(res, 405, 'للقراءة فقط');
      res.setHeader('cache-control', 'no-store');
      return json(res, 200, controller.status());
    }
    if (url.pathname === '/infrastructure') {
      if (req.method !== 'GET') return plain(res,405,'صفحة للقراءة فقط');
      const slots = await infrastructureStatus();
      return wantsJson ? json(res, 200, slots) : html(res,200,await renderInfrastructure());
    }
    if (url.pathname === '/alerts' && req.method === 'GET') {
      return wantsJson ? json(res, 200, computeAlerts(await readProvider())) : html(res, 200, await renderAlertsPage());
    }
    if (url.pathname === '/provider/site-origin/switch' && req.method === 'POST') {
      if (!COMPANIES[account]) throw error(404, 'حساب غير معروف');
      const origin = await withLock('provider', () => switchSiteOrigin(account));
      return wantsJson ? json(res, 200, origin) : redirect(`/?account=${account}`);
    }
    const slotAction = url.pathname.match(/^\/provider\/slots\/(store-[1-4])\/(checkpoint|replace)$/);
    if (slotAction && req.method === 'POST') {
      const [,slot, op] = slotAction;
      // Explicit test-only fixture mode, never enabled by default.
      const fixture = url.searchParams.get('fixture') === '1';
      if (fixture && process.env.LAB_TEST_FIXTURES !== '1') throw error(404, 'غير موجود');
      const result = await withLock('topology', () => withLock(`slot:${slot}`, () => op === 'replace' ? replaceSlot(slot, fixture) : checkpointSlot(slot)));
      return wantsJson ? json(res, 200, result) : redirect(COMPANIES[account] ? `/?account=${account}` : '/');
    }

    const bindingAction = url.pathname.match(/^\/provider\/slots\/(store-[1-4])\/binding$/);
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
      const i = await currentOrigin(c.id);
      res.setHeader('x-lab-origin', `origin-${i+1}`);
      html(res, 200, await serveSite(c.id, i));
      return;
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
      const collection = rawCollection ? decodeURIComponent(rawCollection) : undefined;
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
        if (!body || typeof body.key !== 'string' || !body.key || body.key === SITE_CACHE_KEY) return json(res, 400, { error: 'المفتاح مطلوب' });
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
    plain(res, err.status ?? 500, err.status ? err.message : 'خطأ داخلي');
  }
});

if (process.argv[2] === 'restore') {
  await restoreArchive(...process.argv.slice(3));
} else {
await ensureSeed();
await controller.start();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`hosting-lab listening on http://127.0.0.1:${PORT}/`);
});
}
