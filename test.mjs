// Local checks for the hosting-lab prototype. Run with the server stopped:
//   node test.mjs
// It wipes the local data dir, starts its own copy on a test port,
// checks routes and the simulated pipeline, and exits.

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

async function check(name, fn) {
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

  await check('hosted site link serves the synthetic page', async () => {
    const r = await fetch(`${base}/sites/nour/`);
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('النور للتجارة'), 'missing site title');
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
    expect(t.includes('موقع ثابت'), 'missing site service');
    expect(!t.includes('>قاعدة بيانات<'), 'db service listed before pipeline');
  });

  await check('db pipeline provisions and registers the service', async () => {
    const r = await fetch(`${base}/pipeline/run?account=nour&kind=db`, { method: 'POST', redirect: 'follow' });
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('قاعدة بيانات'), 'db service not listed after pipeline');
    expect(t.includes('/services/nour/db'), 'db link missing from portal');
    expect(t.includes('الفحص'), 'pipeline stages not shown');
  });

  await check('db round-trip via local API works', async () => {
    const w = await fetch(`${base}/services/nour/db/api/طلبات`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ صنف: 'قهوة', عدد: 3 }),
    });
    expect(w.status === 201, `write status ${w.status}`);
    const r = await fetch(`${base}/services/nour/db/api/طلبات`);
    const data = await r.json();
    expect(r.status === 200, `read status ${r.status}`);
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

  await check('services are isolated per account', async () => {
    const r = await fetch(`${base}/services/madar/db`);
    expect(r.status === 404, `madar db status ${r.status}`);
    const g = await fetch(`${base}/services/nour/cache/api/get/جلسة`);
    expect((await g.json()).hit === true, 'nour cache lost');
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
} finally {
  child.kill();
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
