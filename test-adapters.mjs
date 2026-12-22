// Tests for the credential-free adapter layer (adapters.mjs) and its
// owner-only /adapters/status + /adapters/probe endpoints on server.mjs.
// All remote endpoints are faked on loopback (127.0.0.1); no real credentials
// or external networks are used.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadAdaptersFromEnv, validateEndpointUrl } from './adapters.mjs';
import { operationsPage } from './operations.mjs';
import { DB_STORES, routeStore } from './shard-format.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const freePort = async () => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1'); await once(s, 'listening');
  const { port } = s.address(); await new Promise(r => s.close(r));
  return port;
};

// ---------- module: validation & redaction ----------

test('default mode uses local-json and local-files with no secrets', async () => {
  const adapters = loadAdaptersFromEnv({});
  const summary = adapters.summary();
  assert.equal(summary.dbMode, 'local-json');
  assert.equal(summary.hostMode, 'local-files');
  assert.equal(summary.slots.length, 5);
  assert.ok(summary.slots.every(s => s.configured && s.originHost === null && s.authConfigured === false));
  const probed = await adapters.probeAll();
  assert.equal(probed.ok, true);
  assert.equal(probed.results.length, 5);
});

test('endpoint validation fails closed without echoing credentials', () => {
  const fakeSecret = 'super-secret-inline-password-12345';
  assert.throws(() => validateEndpointUrl(`https://user:${fakeSecret}@db.example.com`, 'LAB_STORE_1_URL'), err => {
    assert.ok(!err.message.includes(fakeSecret), 'error leaked credential');
    assert.match(err.message, /must not embed credentials/);
    return true;
  });
  assert.throws(() => validateEndpointUrl('http://remote.example.com', 'LAB_STORE_1_URL'), /https:\/\//);
  assert.throws(() => validateEndpointUrl(`https://db.example.com/?token=${fakeSecret}`, 'LAB_STORE_1_URL'), err => {
    assert.ok(!err.message.includes(fakeSecret));
    assert.match(err.message, /query string/);
    return true;
  });
  assert.throws(() => validateEndpointUrl('not-a-url', 'LAB_STORE_1_URL'), /valid URL/);
  assert.equal(validateEndpointUrl('https://db-1.example.com/api/', 'LAB_STORE_1_URL').baseUrl, 'https://db-1.example.com/api');
  assert.equal(validateEndpointUrl('http://127.0.0.1:9001/', 'LAB_STORE_1_URL').host, '127.0.0.1:9001');
  assert.throws(() => loadAdaptersFromEnv({ LAB_DB_ADAPTER: 'env-http' }), /LAB_STORE_1_URL/);
  assert.throws(() => loadAdaptersFromEnv({ LAB_DB_ADAPTER: 'unknown' }), /LAB_DB_ADAPTER/);
  assert.throws(() => loadAdaptersFromEnv({ LAB_HOST_ADAPTER: 'unknown' }), /LAB_HOST_ADAPTER/);
  assert.throws(() => loadAdaptersFromEnv({
    LAB_HOST_ADAPTER: 'env-http',
    LAB_SITE_HOST_URL: 'https://host.example.com',
    LAB_SITE_HOST_TOKEN: 'bad token with spaces',
  }), /LAB_SITE_HOST_TOKEN/);
});

// ---------- module: 4 mock DB servers + 1 mock host server ----------

const mockServers = [];
const mockUrls = {};
const tokens = {
  'store-1': 'tok-mock-store-1-aaaaaaaa',
  'store-2': 'tok-mock-store-2-bbbbbbbb',
  'store-3': 'tok-mock-store-3-cccccccc',
  'store-4': 'tok-mock-store-4-dddddddd',
  'site-host': 'tok-mock-site-host-eeeeee',
};
let failStore2 = false;
let wrongShardOnStore1 = false;
let missingMarkerOnHost = false;

before(async () => {
  for (const slot of DB_STORES) {
    const storeData = new Map();
    const srv = http.createServer((req, res) => {
      if (req.headers.authorization !== `Bearer ${tokens[slot]}`) {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: 'unauthorized' }));
      }
      if (req.url === '/healthz') {
        if (slot === 'store-2' && failStore2) {
          res.writeHead(503, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ ok: false }));
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, slot }));
      }
      const match = req.url.match(/^\/shards\/([^/]+)\/([^/?]+)/);
      if (match && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          const doc = JSON.parse(body);
          const key = `${decodeURIComponent(match[1])}:${decodeURIComponent(match[2])}`;
          const list = storeData.get(key) ?? [];
          list.push(doc);
          storeData.set(key, list);
          res.writeHead(201, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ stored: true, id: doc.id, slot }));
        });
        return;
      }
      if (match && req.method === 'GET') {
        const key = `${decodeURIComponent(match[1])}:${decodeURIComponent(match[2])}`;
        let docs = storeData.get(key) ?? [];
        if (slot === 'store-1' && wrongShardOnStore1) {
          // Return an ID guaranteed not to belong to store-1.
          let badId = 'bad-0';
          for (let i = 0; i < 100; i++) {
            if (routeStore(decodeURIComponent(match[2]), `bad-${i}`) !== 'store-1') { badId = `bad-${i}`; break; }
          }
          docs = [{ id: badId }];
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ docs }));
      }
      res.writeHead(404); res.end();
    });
    const port = await freePort();
    srv.listen(port, '127.0.0.1'); await once(srv, 'listening');
    mockServers.push(srv);
    mockUrls[slot] = `http://127.0.0.1:${port}`;
  }

  const hostSrv = http.createServer((req, res) => {
    if (req.headers.authorization !== `Bearer ${tokens['site-host']}`) {
      res.writeHead(401); return res.end('unauthorized');
    }
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true }));
    }
    if (req.url.startsWith('/sites/')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(missingMarkerOnHost ? '<html>no marker</html>' : '<html><!--LAB_CONTENT--></html>');
    }
    res.writeHead(404); res.end();
  });
  const hostPort = await freePort();
  hostSrv.listen(hostPort, '127.0.0.1'); await once(hostSrv, 'listening');
  mockServers.push(hostSrv);
  mockUrls['site-host'] = `http://127.0.0.1:${hostPort}`;
});

after(async () => {
  for (const srv of mockServers) srv.close();
});

function buildEnv() {
  return {
    LAB_DB_ADAPTER: 'env-http',
    LAB_HOST_ADAPTER: 'env-http',
    LAB_STORE_1_URL: mockUrls['store-1'], LAB_STORE_1_TOKEN: tokens['store-1'],
    LAB_STORE_2_URL: mockUrls['store-2'], LAB_STORE_2_TOKEN: tokens['store-2'],
    LAB_STORE_3_URL: mockUrls['store-3'], LAB_STORE_3_TOKEN: tokens['store-3'],
    LAB_STORE_4_URL: mockUrls['store-4'], LAB_STORE_4_TOKEN: tokens['store-4'],
    LAB_SITE_HOST_URL: mockUrls['site-host'], LAB_SITE_HOST_TOKEN: tokens['site-host'],
  };
}

test('env-http adapters probe, read, write, validate shard routing, and never leak tokens', async () => {
  const adapters = loadAdaptersFromEnv(buildEnv(), { timeoutMs: 2000 });
  const summaryText = JSON.stringify(adapters.summary());
  for (const t of Object.values(tokens)) assert.ok(!summaryText.includes(t), 'summary leaked token');
  for (const u of Object.values(mockUrls)) assert.ok(!summaryText.includes(u), 'summary leaked full URL');

  const okProbe = await adapters.probeAll();
  assert.equal(okProbe.ok, true);
  assert.equal(okProbe.results.length, 5);
  assert.ok(okProbe.results.every(r => r.ok && r.status === 200 && r.mode === 'env-http'));

  // Pick a document ID that hashes to store-1.
  let docId = 'doc-0';
  for (let i = 0; i < 200; i++) {
    if (routeStore('orders', `doc-${i}`) === 'store-1') { docId = `doc-${i}`; break; }
  }
  await assert.rejects(() => adapters.db['store-2'].writeDoc('north', 'orders', { id: docId }), /does not route/);
  await adapters.db['store-1'].writeDoc('north', 'orders', { id: docId, item: 'coffee' });
  const docs = await adapters.db['store-1'].readCollection('north', 'orders');
  assert.equal(docs.length, 1);
  assert.equal(docs[0].item, 'coffee');

  // Shard mismatch from remote store is rejected.
  wrongShardOnStore1 = true;
  try { await assert.rejects(() => adapters.db['store-1'].readCollection('north', 'orders'), /another shard/); }
  finally { wrongShardOnStore1 = false; }

  // Host shell requires marker.
  assert.match(await adapters.host.fetchShell('north'), /<!--LAB_CONTENT-->/);
  missingMarkerOnHost = true;
  try { await assert.rejects(() => adapters.host.fetchShell('north'), /<!--LAB_CONTENT-->/); }
  finally { missingMarkerOnHost = false; }

  // A degraded backend reports ok:false without throwing.
  failStore2 = true;
  try {
    const degraded = await adapters.probeAll();
    assert.equal(degraded.ok, false);
    const s2 = degraded.results.find(r => r.slot === 'store-2');
    assert.equal(s2.ok, false);
    assert.equal(s2.error, 'http_503');
  } finally { failStore2 = false; }

  // Timeout surfaces as error='timeout'.
  const slowAdapters = loadAdaptersFromEnv(buildEnv(), {
    timeoutMs: 30,
    fetchImpl: (_url, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('timed out'), { name: 'TimeoutError' })));
    }),
  });
  const timedOut = await slowAdapters.probeAll();
  assert.equal(timedOut.ok, false);
  assert.ok(timedOut.results.every(r => r.error === 'timeout'));
});

test('operationsPage displays provider storageError when persistence fails', () => {
  const html = operationsPage({
    company: { id: 'north', name: 'North' },
    companies: [{ id: 'north', name: 'North' }],
    owner: true,
    state: {
      checks: { origin: 'ok', standby: 'ok', stores: ['ok', 'ok', 'ok', 'ok'] },
      last: null,
      bindings: {},
      monitor: 'ok',
      recovery: { job: null, lastVerified: null, busy: false, journalError: false, available: true },
      performance: {},
      adapters: loadAdaptersFromEnv({}).summary(),
      provider: {
        state: 'operational',
        generatedAt: new Date().toISOString(),
        snapshotAgeMs: 5000,
        lastFetchOk: true,
        publicationFresh: true,
        unverified: 0,
        incidents: [],
        components: [],
        storageError: true,
      },
    },
  });
  assert.match(html, /provider-status\.json/);
  assert.match(html, /محوّلات الاتصال/);
});

// ---------- real server integration ----------

test('server fails closed on incomplete env-http config and exposes redacted owner-only adapter routes', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hosting-lab-adapters-e2e-'));
  const ownerKey = 'R'.repeat(43);
  const tenantKey = 'T'.repeat(43);
  const accessFile = path.join(tmp, 'access.json');
  const sha = v => createHash('sha256').update(v).digest('hex');
  await fs.writeFile(accessFile, JSON.stringify([
    { role: 'owner', sha256: sha(ownerKey) },
    { role: 'tenant', tenant: 'north', sha256: sha(tenantKey) },
  ]), { mode: 0o600 });

  // Bound this check so a runtime that ignores the old adapter mode fails clearly instead of hanging CI.
  const badPort = await freePort();
  const badBoot = spawnSync(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, HOME: tmp, NODE_ENV: 'test', SERVER_PORT: String(badPort), PORT: String(badPort), LAB_ACCESS_FILE: accessFile, LAB_DATA_DIR: tmp, LAB_POOLS_FILE:path.join(tmp,'pools.json'), LAB_DB_ADAPTER: 'env-http', LAB_DISABLE_PROVIDER_POLL: '1', SYNC_BOT_DISABLE:'1', BRIDGE_BOT_DISABLE:'1' },
    encoding: 'utf8', timeout: 8000, killSignal:'SIGKILL',
  });
  assert.ifError(badBoot.error);
  assert.equal(badBoot.signal, null);
  assert.notEqual(badBoot.status, 0);
  assert.match(badBoot.stderr, /LAB_STORE_1_URL/);

  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const proc = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      LAB_ACCESS_FILE: accessFile,
      LAB_DATA_DIR: tmp,
      LAB_DISABLE_PROVIDER_POLL: '1',
      LAB_TEST_FIXTURES: '0',
      ...buildEnv(),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await Promise.race([once(proc.stdout, 'data'), once(proc, 'exit').then(() => { throw new Error('server exited early'); })]);
    const call = (route, key, opts = {}) => fetch(base + route, {
      ...opts,
      headers: { accept: 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}), ...opts.headers },
    });
    assert.equal((await call('/tenants/add', ownerKey, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'north', name: 'North' }),
    })).status, 201);

    // Unauthenticated & tenant denied.
    assert.equal((await call('/adapters/status')).status, 401);
    assert.equal((await call('/adapters/status', tenantKey)).status, 404);
    assert.equal((await call('/adapters/probe', tenantKey, { method: 'POST' })).status, 404);
    assert.equal((await call('/provider/slots/store-1/replace?fixture=1', ownerKey, { method: 'POST' })).status, 404);
    const tenantOps = await (await call('/operations', tenantKey)).json();
    assert.equal(tenantOps.adapters, undefined);

    // Owner sees redacted metadata and probe results without tokens.
    const statusRes = await call('/adapters/status', ownerKey);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.equal(statusBody.dbMode, 'env-http');
    assert.equal(statusBody.hostMode, 'env-http');
    assert.equal(statusBody.slots.length, 5);
    assert.ok(statusBody.slots.every(s => s.authConfigured === true && s.originHost?.startsWith('127.0.0.1:')));
    for (const t of Object.values(tokens)) assert.ok(!JSON.stringify(statusBody).includes(t));

    assert.equal((await call('/adapters/probe', ownerKey)).status, 405);
    const probeRes = await call('/adapters/probe', ownerKey, { method: 'POST' });
    assert.equal(probeRes.status, 200);
    const probeBody = await probeRes.json();
    assert.equal(probeBody.ok, true);
    for (const t of Object.values(tokens)) assert.ok(!JSON.stringify(probeBody).includes(t));
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc, 'exit'); proc.kill(); await exited;
    }
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
