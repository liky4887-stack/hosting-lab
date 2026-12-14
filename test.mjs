// Local checks for the hosting-lab prototype. Run with the server stopped:
//   node test.mjs
// It wipes the local data dir, starts its own copy on a test port, checks
// routes, the simulated pipeline, the distributor/cache data path and
// per-account isolation, writes run-results.json, and exits.

import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = 7391;
const base = `http://127.0.0.1:${PORT}`;

// Clean slate so pipeline checks see only what this run created.
await fs.rm(path.join(ROOT, 'data'), { recursive: true, force: true });

const child = spawn(process.execPath, ['server.mjs'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore',
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const names = [];

async function check(name, fn) {
  names.push(name);
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

try {
  await wait(900);

  await check('dashboard loads with demo banner', async () => {
    const r = await fetch(`${base}/`);
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('نموذج محلي تجريبي'), 'missing local-demo banner');
    expect(t.includes('شركة النور للتجارة'), 'missing synthetic company');
  });

  await check('provider placeholders are visible and disconnected', async () => {
    const r = await fetch(`${base}/`);
    const t = await r.text();
    expect(t.includes('أماكن حسابات المزوّد'), 'placeholder card missing');
    const count = t.split('غير متصل').length - 1;
    expect(count === 5, `expected 5 disconnected placeholders, found ${count}`);
  });

  await check('hosted site serves the static page before db exists', async () => {
    const r = await fetch(`${base}/sites/nour/`);
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('النور للتجارة'), 'missing site title');
    expect(!t.includes('المصدر:'), 'data-path badge shown before db exists');
  });

  await check('backup creation registers a snapshot', async () => {
    const r = await fetch(`${base}/backup?account=nour`, { method: 'POST', redirect: 'follow' });
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('لقطة محلية'), 'snapshot not listed after creation');
  });

  await check('initially only the site service is listed', async () => {
    const r = await fetch(`${base}/?account=nour`);
    const t = await r.text();
    expect(t.includes('>موقع ثابت<'), 'missing site service');
    expect(!t.includes('>مخازن بيانات (٤)<'), 'db service listed before pipeline');
  });

  await check('db pipeline provisions four named stores', async () => {
    const r = await fetch(`${base}/pipeline/run?account=nour&kind=db`, { method: 'POST', redirect: 'follow' });
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('مخازن بيانات (٤)'), 'db service not listed after pipeline');
    expect(t.includes('/services/nour/db'), 'db link missing from portal');
    expect(t.includes('الفحص'), 'pipeline stages not shown');
    const v = await fetch(`${base}/services/nour/db`);
    const vt = await v.text();
    for (const label of ['مخزن-١', 'مخزن-٢', 'مخزن-٣', 'مخزن-٤']) {
      expect(vt.includes(label), `viewer missing ${label}`);
    }
  });

  await check('db round-trip routes through the distributor deterministically', async () => {
    const w = await fetch(`${base}/services/nour/db/api/طلبات`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ صنف: 'قهوة', عدد: 3 }),
    });
    expect(w.status === 201, `write status ${w.status}`);
    const stored = await w.json();
    expect(/^store-[1-4]$/.test(stored.store), `unexpected store ${stored.store}`);
    const w2 = await fetch(`${base}/services/nour/db/api/طلبات`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ صنف: 'شاي', عدد: 1 }),
    });
    const stored2 = await w2.json();
    expect(stored2.store === stored.store, 'same collection routed to a different store');
    const r = await fetch(`${base}/services/nour/db/api/طلبات`);
    const data = await r.json();
    expect(r.status === 200, `read status ${r.status}`);
    expect(data.store === stored.store, 'read routed to a different store');
    expect(data.docs.some((d) => d.صنف === 'قهوة' && d.عدد === 3), 'stored doc not found');
  });

  await check('cache pipeline provisions and registers the service', async () => {
    const r = await fetch(`${base}/pipeline/run?account=nour&kind=cache`, { method: 'POST', redirect: 'follow' });
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('ذاكرة مؤقتة وتنسيق'), 'cache service not listed after pipeline');
    expect(t.includes('/services/nour/cache'), 'cache link missing from portal');
  });

  await check('cache set/get and coordination counter work', async () => {
    const s = await fetch(`${base}/services/nour/cache/api/set`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'جلسة', value: { مستخدم: 'تجريبي' }, ttl_ms: 60000 }),
    });
    expect(s.status === 200, `set status ${s.status}`);
    const g = await fetch(`${base}/services/nour/cache/api/get/جلسة`);
    const got = await g.json();
    expect(got.hit === true && got.value.مستخدم === 'تجريبي', 'cache value mismatch');
    const c = await fetch(`${base}/services/nour/cache/api/counter/طلبات`, {
      method: 'POST',
      headers: { accept: 'application/json' },
    });
    const counter = await c.json();
    expect(counter.value === 1, `counter value ${counter.value}`);
  });

  let siteStore;
  await check('site reads content via distributor (miss) then cache (hit)', async () => {
    const first = await fetch(`${base}/sites/nour/`);
    const t1 = await first.text();
    expect(t1.includes('إعلان النور للتجارة التجريبي'), 'seeded site content missing');
    expect(t1.includes('المصدر: قاعدة البيانات'), 'first load not served from db');
    const second = await fetch(`${base}/sites/nour/`);
    const t2 = await second.text();
    expect(t2.includes('المصدر: الذاكرة المؤقتة'), 'second load not served from cache');
    const m = await (await fetch(`${base}/services/nour/metrics`)).json();
    expect(m.requests === 2 && m.cache_misses === 1 && m.cache_hits === 1 && m.db_reads === 1,
      `unexpected metrics ${JSON.stringify(m)}`);
    expect(Object.values(m.routes).reduce((a, b) => a + b, 0) === 2, 'routes not recorded');
  });

  await check('writing site content invalidates cache and bumps the coordination counter', async () => {
    const w = await fetch(`${base}/services/nour/db/api/محتوى_الموقع`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ عنوان: 'تحديث تجريبي', نص: 'سجل وهمي أضافه الاختبار' }),
    });
    expect(w.status === 201, `write status ${w.status}`);
    siteStore = (await w.json()).store;
    const r = await fetch(`${base}/sites/nour/`);
    const t = await r.text();
    expect(t.includes('تحديث تجريبي'), 'new content missing from site');
    expect(t.includes('المصدر: قاعدة البيانات'), 'post-write load not served from db');
    const cachePage = await (await fetch(`${base}/services/nour/cache`)).text();
    expect(cachePage.includes('تحديثات_الموقع</code></td><td>1'), 'update counter not bumped');
  });

  await check('store failure degrades the site safely without touching other stores', async () => {
    await fs.writeFile(path.join(ROOT, 'data', 'db', 'nour', `${siteStore}.json`), 'not json', 'utf8');
    const r = await fetch(`${base}/sites/nour/`);
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('متعذر'), 'degraded notice missing');
    expect(t.includes('المحتوى الاحتياطي'), 'fallback notice missing');
    expect(!t.includes('تحديث تجريبي'), 'stale cache served despite store failure');
    const m = await (await fetch(`${base}/services/nour/metrics`)).json();
    expect((m.failures[siteStore] ?? 0) >= 1, 'failure not recorded in metrics');
    let healthy = null;
    for (const coll of ['طلبات', 'ملاحظات', 'فواتير']) {
      const res = await (await fetch(`${base}/services/nour/db/api/${encodeURIComponent(coll)}`)).json();
      if (res.store !== siteStore) { healthy = res; break; }
    }
    expect(healthy && Array.isArray(healthy.docs), 'no healthy store kept serving reads');
  });

  await check('stores, cache and metrics are isolated per account', async () => {
    const before = await fetch(`${base}/sites/madar/`);
    const bt = await before.text();
    expect(!bt.includes('تحديث تجريبي'), 'madar static site shows nour content');
    expect(!bt.includes('المصدر:'), 'madar wired before its pipeline ran');
    await fetch(`${base}/pipeline/run?account=madar&kind=db`, { method: 'POST' });
    await fetch(`${base}/pipeline/run?account=madar&kind=cache`, { method: 'POST' });
    await fetch(`${base}/services/madar/db/api/محتوى_الموقع`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ عنوان: 'محتوى المدار التجريبي', نص: 'سجل وهمي لحساب المدار' }),
    });
    const r = await fetch(`${base}/sites/madar/`);
    const t = await r.text();
    expect(t.includes('محتوى المدار التجريبي'), 'madar content missing');
    expect(!t.includes('تحديث تجريبي'), 'madar site shows nour content');
    const orders = await (await fetch(`${base}/services/madar/db/api/طلبات`)).json();
    expect(orders.docs.length === 0, 'madar sees nour collection docs');
    const nourM = await (await fetch(`${base}/services/nour/metrics`)).json();
    const madarM = await (await fetch(`${base}/services/madar/metrics`)).json();
    expect(nourM.requests === 4, `nour requests ${nourM.requests}`);
    expect(madarM.requests === 1, `madar requests ${madarM.requests}`);
  });

  await check('re-running the same pipeline is rejected as a conflict', async () => {
    const r = await fetch(`${base}/pipeline/run?account=nour&kind=db`, { method: 'POST' });
    expect(r.status === 409, `status ${r.status}`);
  });

  await check('pipeline rejects unknown kind and unknown account', async () => {
    const bad = await fetch(`${base}/pipeline/run?account=nour&kind=rocket`, { method: 'POST' });
    expect(bad.status === 400, `kind status ${bad.status}`);
    const ghost = await fetch(`${base}/pipeline/run?account=ghost&kind=db`, { method: 'POST' });
    expect(ghost.status === 404, `account status ${ghost.status}`);
  });

  await check('unknown account and unknown site are rejected', async () => {
    const a = await fetch(`${base}/backup?account=ghost`, { method: 'POST' });
    expect(a.status === 404, `status ${a.status}`);
    const s = await fetch(`${base}/sites/ghost/`);
    expect(s.status === 404, `status ${s.status}`);
  });

  await check('cache entries expire after their TTL', async () => {
    await fetch(`${base}/services/nour/cache/api/set`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'مؤقت', value: 1, ttl_ms: 40 }),
    });
    await wait(80);
    const got = await (await fetch(`${base}/services/nour/cache/api/get/مؤقت`)).json();
    expect(got.hit === false && got.expired === true, `expected expired miss, got ${JSON.stringify(got)}`);
  });

  await check('dashboard shows the data-path card with routing state', async () => {
    const r = await fetch(`${base}/?account=nour`);
    const t = await r.text();
    expect(t.includes('مسار بيانات الموقع'), 'data-path card missing');
    expect(t.includes('التوجيهات'), 'routing table missing');
    expect(t.includes('من الذاكرة المؤقتة'), 'cache-hit counter missing');
  });
} finally {
  child.kill();
}

await fs.writeFile(path.join(ROOT, 'run-results.json'), JSON.stringify({
  node: process.version,
  processes: 1,
  accounts: ['nour', 'madar'],
  serviceKinds: ['site', 'db', 'cache'],
  storesPerAccount: 4,
  checks: names,
  passed,
  failed,
  note: 'All local and synthetic: no external provisioning, no provider accounts, no real data. Pipeline stages are simulated; stores are local JSON files, cache is in-process and volatile; data-path numbers are local measurements on this machine only.',
}, null, 2) + '\n', 'utf8');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
