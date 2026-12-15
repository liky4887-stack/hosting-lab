// Tests for the live public Botkeep status monitor and the probe endpoints.
// All network is faked: a local fixture server stands in for
// status.botkeep.cloud, and module tests inject their own fetch. The real
// endpoint is exercised manually, never in CI.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseStatusDocument, createProviderStatus } from './provider-status.mjs';

const fixture = await fs.readFile(new URL('./fixtures/provider-status.json', import.meta.url), 'utf8');
const GEN_MS = 1797329949 * 1000;

// ---------- module: validation ----------

test('parser reads a live-shaped document and retires nothing into the score', () => {
  const doc = parseStatusDocument(fixture);
  assert.equal(doc.overall, 'degraded'); // node-2 is degraded
  assert.equal(doc.components.length, 9);
  assert.equal(doc.maxAgeSeconds, 180);
  assert.equal(doc.publicationFresh, true);
  assert.equal(doc.incidents.length, 1);
  assert.equal(doc.incidents[0].title, 'Elevated errors on Node 2');
  const allOk = JSON.parse(fixture);
  allOk.components.forEach(c => { if (c.status === 'degraded') c.status = 'operational'; });
  assert.equal(parseStatusDocument(JSON.stringify(allOk)).overall, 'operational');
});

test('parser clamps unrecognized component states to unknown, never to healthy', () => {
  const doc = JSON.parse(fixture);
  doc.components[0].status = 'everything-is-great';
  assert.equal(parseStatusDocument(JSON.stringify(doc)).components[0].status, 'unknown');
});

test('parser rejects structurally invalid documents', () => {
  for (const bad of ['not json', '{}', '{"generatedAt":-3,"components":[]}',
    '{"generatedAt":1797329949,"components":"yes"}', '[]', 'null']) {
    assert.throws(() => parseStatusDocument(bad), undefined, bad);
  }
  assert.throws(() => parseStatusDocument('1'.repeat(1024 * 1024 + 1)));
});

// ---------- module: monitor behavior ----------

async function tmpdir() { return fs.mkdtemp(path.join(os.tmpdir(), 'hosting-lab-status-')); }

test('monitor: no data, fetch success, fetch failure, staleness, restart', async () => {
  const dir = await tmpdir();
  let now = GEN_MS + 1000; // one second after the fixture was generated
  let fail = false;
  const fetchImpl = async () => { if (fail) throw new Error('network down'); return fixture; };
  const mon = createProviderStatus({ file: path.join(dir, 'provider-status.json'), fetchImpl, intervalMs: 0, now: () => now });
  await mon.start();
  assert.equal(mon.view().state, 'no_data');
  assert.equal(mon.view().components.length, 0);

  const first = await mon.checkNow();
  assert.equal(first.state, 'degraded');
  assert.equal(first.fresh, true);
  assert.equal(first.lastFetchOk, true);
  assert.equal(first.generatedAt, new Date(1797329949 * 1000).toISOString());

  // A failed refresh keeps the last good document and says so.
  fail = true;
  const afterFail = await mon.checkNow();
  assert.equal(afterFail.lastFetchOk, false);
  assert.equal(afterFail.state, 'degraded'); // last good data, still fresh
  assert.equal(afterFail.components.length, 9);

  // Past maxAgeSeconds the same document becomes stale, never healthy.
  now = GEN_MS + 181_000;
  const stale = mon.view();
  assert.equal(stale.state, 'stale');
  assert.equal(stale.fresh, false);

  // A new process restores the saved snapshot, revalidated, with its real age.
  now = GEN_MS + 5000;
  const restored = createProviderStatus({ file: path.join(dir, 'provider-status.json'), fetchImpl: async () => { throw new Error('no fetch'); }, intervalMs: 0, now: () => now });
  await restored.start();
  assert.equal(restored.view().state, 'degraded');
  assert.equal(restored.view().lastFetchOk, null);
  now = GEN_MS + 400_000;
  assert.equal(restored.view().state, 'stale');
  await fs.rm(dir, { recursive: true, force: true });
});

test('monitor: malformed fetch and corrupt saved file never show as status', async () => {
  const dir = await tmpdir();
  const file = path.join(dir, 'provider-status.json');
  const mon = createProviderStatus({ file, fetchImpl: async () => '{"generatedAt":1,"components":"corrupt"}', intervalMs: 0 });
  await mon.start();
  const v = await mon.checkNow();
  assert.equal(v.state, 'no_data');
  assert.equal(v.lastFetchOk, false);
  await fs.writeFile(file, '{"version":1,"snapshot":{"components":42}}');
  const reopened = createProviderStatus({ file, fetchImpl: async () => fixture, intervalMs: 0 });
  await reopened.start();
  assert.equal(reopened.view().state, 'no_data');
  await fs.rm(dir, { recursive: true, force: true });
});

// ---------- endpoints over the real server ----------

const data = await fs.mkdtemp(path.join(os.tmpdir(), 'hosting-lab-provider-e2e-'));
const keys = { owner: 'P'.repeat(43), north: 'Q'.repeat(43) }; // fictional test accounts only
const hash = value => createHash('sha256').update(value).digest('hex');
const accounts = path.join(data, 'test-access.json');
await fs.writeFile(accounts, JSON.stringify([
  { role: 'owner', sha256: hash(keys.owner) },
  { role: 'tenant', tenant: 'north', sha256: hash(keys.north) },
]), { mode: 0o600 });

const freePort = async () => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1'); await once(s, 'listening');
  const { port } = s.address(); await new Promise(r => s.close(r));
  return port;
};

let statusServer, statusPort, serveFixture = true;
let lab, labPort, base;
// The fake status endpoint regenerates the document per request so freshness
// assertions do not depend on wall-clock time.
const liveDocument = () => {
  const doc = JSON.parse(fixture);
  const nowS = Date.now() / 1000;
  doc.generatedAt = nowS;
  doc.components.forEach(c => { if (c.checkedAt !== null) c.checkedAt = nowS; });
  return JSON.stringify(doc);
};

const req = (route, user, options = {}) => fetch(base + route, {
  ...options, redirect: 'manual',
  headers: { accept: 'application/json', ...(user ? { authorization: `Bearer ${keys[user]}` } : {}), ...options.headers },
});

before(async () => {
  statusServer = http.createServer((rq, rs) => {
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(serveFixture ? liveDocument() : '{"generatedAt":1,"components":"corrupt"}');
  });
  statusPort = await freePort();
  statusServer.listen(statusPort, '127.0.0.1'); await once(statusServer, 'listening');
  labPort = await freePort();
  base = `http://127.0.0.1:${labPort}`;
  lab = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, PORT: String(labPort), LAB_DATA_DIR: data, LAB_ACCESS_FILE: accounts,
      LAB_TEST_FIXTURES: '', BOTKEEP_STATUS_URL: `http://127.0.0.1:${statusPort}/status.json` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const timer = setTimeout(() => lab.kill(), 5000);
  try { await Promise.race([once(lab.stdout, 'data'), once(lab, 'exit').then(() => { throw new Error('Lab exited before listening'); })]); }
  finally { clearTimeout(timer); }
  const added = await req('/tenants/add', 'owner', { method: 'POST', body: new URLSearchParams({ id: 'north', name: 'North Fictional Company', siteTitle: 'North' }) });
  assert.equal(added.status, 201);
});

after(async () => {
  if (lab?.exitCode === null && lab.signalCode === null) { const exited = once(lab, 'exit'); lab.kill(); await exited; }
  statusServer?.close();
  await fs.rm(data, { recursive: true, force: true });
});

test('owner can refresh public provider status; page and JSON show the live public document', async () => {
  const refresh = await req('/operations/provider-status/refresh', 'owner', { method: 'POST' });
  assert.equal(refresh.status, 200);
  const result = await refresh.json();
  assert.equal(result.state, 'degraded');
  assert.equal(result.fresh, true);

  const state = await (await req('/operations?account=north', 'owner')).json();
  assert.equal(state.provider.state, 'degraded');
  assert.equal(state.provider.source.kind, 'public-status');
  assert.ok(state.provider.components.some(c => c.name === 'Platform API'));
  assert.ok(!JSON.stringify(state.provider).match(/password|secret|token/i));

  const page = await (await req('/operations?account=north', 'owner', { headers: { accept: 'text/html' } })).text();
  assert.match(page, /status\.botkeep\.cloud/);
  assert.match(page, /Platform API/);
  assert.match(page, /تحديث الحالة الآن/); // owner refresh control
});

test('tenant reads the public provider status but cannot refresh it or see owner controls', async () => {
  const state = await (await req('/operations', 'north')).json();
  assert.equal(state.tenant.id, 'north');
  assert.equal(state.monitor, undefined);
  assert.equal(state.provider.state, 'degraded');
  const denied = await req('/operations/provider-status/refresh', 'north', { method: 'POST' });
  assert.equal(denied.status, 404);
  const page = await (await req('/operations', 'north', { headers: { accept: 'text/html' } })).text();
  assert.match(page, /status\.botkeep\.cloud/);
  assert.doesNotMatch(page, /تحديث الحالة الآن/);
});

test('a failing provider endpoint degrades to last-good data, never to healthy or empty', async () => {
  serveFixture = false;
  const refresh = await req('/operations/provider-status/refresh', 'owner', { method: 'POST' });
  assert.equal(refresh.status, 200);
  const result = await refresh.json();
  assert.equal(result.state, 'degraded'); // last good document, not no_data
  const state = await (await req('/operations?account=north', 'owner')).json();
  assert.equal(state.provider.lastFetchOk, false);
  assert.equal(state.provider.components.length, 9);
  serveFixture = true;
});

test('probe endpoints answer without a session and readiness checks real dependencies', async () => {
  const health = await req('/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  // Readiness becomes true once the first saved sweep completes cleanly.
  let ready;
  for (let i = 0; i < 50; i++) {
    const res = await req('/readyz');
    ready = await res.json();
    if (res.status === 200) break;
    assert.equal(res.status, 503);
    await new Promise(r => setTimeout(r, 200));
  }
  assert.equal(ready.ready, true);
  assert.equal(ready.checks.access, true);
  assert.equal(ready.checks.sweep, true);
});

test('provider status snapshot survives a lab restart with its age', async () => {
  if (lab?.exitCode === null && lab.signalCode === null) { const exited = once(lab, 'exit'); lab.kill(); await exited; }
  lab = spawn(process.execPath, ['server.mjs'], {
    env: { ...process.env, PORT: String(labPort), LAB_DATA_DIR: data, LAB_ACCESS_FILE: accounts,
      LAB_TEST_FIXTURES: '', BOTKEEP_STATUS_URL: `http://127.0.0.1:${statusPort}/status.json` },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const timer = setTimeout(() => lab.kill(), 5000);
  try { await Promise.race([once(lab.stdout, 'data'), once(lab, 'exit').then(() => { throw new Error('Lab exited before listening'); })]); }
  finally { clearTimeout(timer); }
  const state = await (await req('/operations?account=north', 'owner')).json();
  assert.equal(state.provider.state, 'degraded'); // restored snapshot, still within its max age
  assert.equal(state.provider.lastFetchOk, null); // no fetch yet in this process
  assert.equal(state.provider.components.length, 9);
});
