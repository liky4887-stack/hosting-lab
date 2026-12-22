import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateStatelessRuntime } from './stateless-runtime.mjs';

const tenant = 'demo-company';
const accountKey = 'test-owner-key-not-for-deployment';
const ref = 'BINDING_TEST_FIXTURE';
const manifest = { version: 1, tenants: [{ id: tenant, secretRef: ref, exportRepos: ['example/demo-exports'] }] };
const store = { host: 'db.invalid', port: 5432, user: 'test', password: 'fixtureOnly', ssl: true };
const bundle = { tenant, stores: Object.fromEntries([1, 2, 3, 4, 5].map(i => [i, store])),
  maria: { alpha: { ...store, database: 'demo', port: 3306 } }, redisUrl: 'rediss://redis.invalid', siteUrl: null,
  erp: { site_url: 'https://erp.invalid', api_key: 'fixture_key', api_secret: 'fixture_secret' },
  access: [{ role: 'owner', sha256: createHash('sha256').update(accountKey).digest('hex') }] };
const load = (m, b, additional = {}) => validateStatelessRuntime(m, { tenant, bridgeTenant: tenant, secret: () => JSON.stringify(b), ...additional });

test('only selected company maps to configured tenant storage and approved destination names', () => {
  const one = load(manifest, bundle);
  assert.deepEqual(Object.keys(one.registry.companies), [tenant]);
  assert.deepEqual(Object.keys(one.pools.tenant_pools), [tenant]);
  assert.equal(one.pools.pools.lab, one.pools.pools[`company-${tenant}`]);
  assert.deepEqual(one.exports, ['example/demo-exports']);
});

test('rejects missing and ambiguous bindings, cross-company access, and insecure transports', () => {
  const bad = [
    [manifest, { ...bundle, tenant: 'other' }],
    [manifest, { ...bundle, redisUrl: 'redis://redis.invalid' }],
    [manifest, { ...bundle, erp: { ...bundle.erp, site_url: 'http://erp.invalid' } }],
    [manifest, { ...bundle, erp: { ...bundle.erp, site_url: 'https://erp.invalid/path' } }],
    [manifest, { ...bundle, stores: { ...bundle.stores, 4: { ...store, ssl: false } } }],
    [manifest, { ...bundle, access: [...bundle.access, { role: 'tenant', tenant: 'other', sha256: '0'.repeat(64) }] }],
    [{ ...manifest, tenants: [...manifest.tenants, { ...manifest.tenants[0], id: 'other' }] }, bundle],
    [{ ...manifest, tenants: [{ ...manifest.tenants[0], password: 'forbidden' }] }, bundle],
  ];
  for (const [m, b] of bad) assert.throws(() => load(m, b), /^Error: Stateless runtime/);
  assert.throws(() => load(manifest, bundle, { bridgeTenant: 'other' }), /^Error: Stateless runtime/);
  assert.throws(() => load(manifest, bundle, { secret: () => undefined }), /^Error: Stateless runtime/);
});

async function listenPort() {
  const s = net.createServer();
  s.listen(0, '127.0.0.1'); await once(s, 'listening');
  const port = s.address().port;
  await new Promise((resolve, reject) => s.close(e => e ? reject(e) : resolve()));
  return port;
}

const entry = fileURLToPath(new URL('./server.mjs', import.meta.url));
async function fixture(t, valid) {
  const tmp = await mkdtemp(path.join(tmpdir(), 'stateless-fixture-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const mf = path.join(tmp, 'manifest.json');
  await writeFile(mf, JSON.stringify(manifest));
  await writeFile(path.join(tmp, '.env'), 'LAB_STATE_IN_DB=0\nLAB_TENANT_ID=wrong\n');
  const port = await listenPort();
  const env = { PATH: process.env.PATH, HOME: tmp, LAB_STATELESS_MODE: '1', SERVER_PORT: String(port),
    LAB_TENANT_MANIFEST_FILE: mf, LAB_TENANT_ID: tenant, BRIDGE_TENANT: tenant, GITHUB_EXPORT_TOKEN: 'fictional-test-token',
    LAB_ACCESS_BOOTSTRAP_KEY: 'fixture-must-not-be-written', LAB_ACCESS_FILE: path.join(tmp, 'access.json'),
    LAB_POOLS_BOOTSTRAP_B64: Buffer.from('{}').toString('base64'), LAB_POOLS_FILE: path.join(tmp, 'pools.json'),
    BRIDGE_BOT_DISABLE: '1', SYNC_BOT_DISABLE: '1', ...(valid ? { [ref]: JSON.stringify(bundle) } : {}) };
  const p = spawn(process.execPath, [entry], { cwd: tmp, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(p, 'exit');
  let log = '';
  p.stdout.on('data', d => { log += d; });
  p.stderr.on('data', d => { log += d; });
  return { p, exited, tmp, log: () => log, origin: `http://127.0.0.1:${port}` };
}

test('incomplete configuration exits before serving and writes no local state', { timeout: 25000 }, async t => {
  const { p, exited, log, tmp } = await fixture(t, false);
  t.after(() => p.kill());
  const [exit] = await exited;
  assert.notEqual(exit, 0);
  assert.match(log(), /no local fallback/);
  assert.doesNotMatch(log(), /fixture-must-not-be-written/);
  assert.deepEqual((await readdir(tmp)).sort(), ['.env', 'manifest.json']);
});

test('cold boot uses manifest only, rejects other tenants and protects collection/proxy boundaries', { timeout: 25000 }, async t => {
  const { p, exited, log, tmp, origin } = await fixture(t, true);
  try {
    let status = 0;
    for (let i = 0; i < 280 && status !== 200 && p.exitCode === null; i++) {
      await new Promise(r => setTimeout(r, 50));
      status = await fetch(origin + '/healthz').then(r => r.status).catch(() => 0);
    }
    assert.equal(status, 200, log());
    const go = (suffix, opts = {}) => fetch(origin + suffix, { redirect: 'manual', ...opts });
    assert.equal((await go('/sites/other')).status, 404);
    assert.equal((await go('/api/bridge/collections')).status, 401);
    const login = await go('/session/login', { method: 'POST', body: new URLSearchParams({ key: accountKey }) });
    assert.equal(login.status, 303);
    const headers = { cookie: login.headers.get('set-cookie').split(';')[0] };
    assert.equal((await go('/api/bridge/collection/erp_link', { headers })).status, 404);
    assert.equal((await go('/api/bridge/rig/status?tenant=other', { headers })).status, 404);
    assert.equal((await go('/api/resource/Rig', { headers })).status, 404);
    for (const p of ['/api/bridge/unified/put','/api/bridge/unified/delete','/api/bridge/mariadb/ingest'])
      assert.equal((await go(p, { headers, method:'POST' })).status, 409);
    assert.equal((await go('/companies/' + tenant + '/erp/link', { headers, method: 'POST' })).status, 409);
    assert.equal((await go('/api/bridge/company/storage', { headers, method: 'POST' })).status, 409);
  } finally { p.kill(); await exited; }
  assert.deepEqual((await readdir(tmp)).sort(), ['.env', 'manifest.json']);
});
