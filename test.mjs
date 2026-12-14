// Local checks for the hosting-lab prototype. Run with the server stopped:
//   node test.mjs
// It starts its own copy on a test port, checks routes, and exits.

import { spawn } from 'node:child_process';

const PORT = 7391;
const base = `http://127.0.0.1:${PORT}`;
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

  await check('second account dashboard loads', async () => {
    const r = await fetch(`${base}/?account=madar`);
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('شركة المدار التقنية'), 'wrong account content');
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

  await check('unknown account is rejected', async () => {
    const r = await fetch(`${base}/backup?account=ghost`, { method: 'POST' });
    expect(r.status === 404, `status ${r.status}`);
  });

  await check('unknown site is rejected', async () => {
    const r = await fetch(`${base}/sites/ghost/`);
    expect(r.status === 404, `status ${r.status}`);
  });
} finally {
  child.kill();
}

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
