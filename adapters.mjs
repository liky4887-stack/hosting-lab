// Credential-free adapter layer for the five Hosting Lab slots:
//   - 4 database slots: store-1, store-2, store-3, store-4
//   - 1 site-hosting slot: site-host
//
// Default mode uses local synthetic JSON files and local HTML files.
// Operators can opt into external HTTP adapters strictly through environment
// variables on their own host (never committed to Git, never accepted from the
// web UI, and never written to provider.json, tenant-bindings.json, logs, or
// checkpoints). Tokens and full URLs are never exposed by summary() or errors.
import { DB_STORES, routeStore } from './shard-format.mjs';

const DB_MODE_ENV = 'LAB_DB_ADAPTER';
const HOST_MODE_ENV = 'LAB_HOST_ADAPTER';
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_BODY_BYTES = 16 * 1024 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const SAFE_TOKEN = /^[^\s\x00-\x1f\x7f]{8,512}$/;

export const SLOT_ENV_MAP = Object.freeze({
  'store-1': Object.freeze({ url: 'LAB_STORE_1_URL', token: 'LAB_STORE_1_TOKEN' }),
  'store-2': Object.freeze({ url: 'LAB_STORE_2_URL', token: 'LAB_STORE_2_TOKEN' }),
  'store-3': Object.freeze({ url: 'LAB_STORE_3_URL', token: 'LAB_STORE_3_TOKEN' }),
  'store-4': Object.freeze({ url: 'LAB_STORE_4_URL', token: 'LAB_STORE_4_TOKEN' }),
  'store-5': Object.freeze({ url: 'LAB_STORE_5_URL', token: 'LAB_STORE_5_TOKEN' }),
  'site-host': Object.freeze({ url: 'LAB_SITE_HOST_URL', token: 'LAB_SITE_HOST_TOKEN' }),
});

// Validate an adapter endpoint URL without echoing the raw value on failure.
// Only https:// is allowed for remote hosts; http:// is restricted to loopback
// so local mocks and tests can run without TLS.
export function validateEndpointUrl(raw, envName) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error(`${envName} is required when env-http adapter mode is enabled`);
  }
  let parsed;
  try { parsed = new URL(raw.trim()); }
  catch { throw new Error(`${envName} must be a valid URL`); }
  if (parsed.username || parsed.password) {
    throw new Error(`${envName} must not embed credentials in the URL; use the matching *_TOKEN variable`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`${envName} must not include a query string or fragment`);
  }
  const isHttps = parsed.protocol === 'https:';
  const isLoopbackHttp = parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname);
  if (!isHttps && !isLoopbackHttp) {
    throw new Error(`${envName} must use https:// (http:// is allowed only for loopback hosts)`);
  }
  const basePath = parsed.pathname.replace(/\/+$/, '');
  return { origin: `${parsed.protocol}//${parsed.host}`, baseUrl: `${parsed.protocol}//${parsed.host}${basePath}`, host: parsed.host };
}

function validateToken(raw, envName) {
  if (raw === undefined || raw === '') return null;
  if (typeof raw !== 'string' || !SAFE_TOKEN.test(raw)) {
    throw new Error(`${envName} must be 8–512 printable non-whitespace characters`);
  }
  return raw;
}

function authHeaders(token, extra = {}) {
  return token ? { authorization: `Bearer ${token}`, ...extra } : { ...extra };
}

async function readLimitedText(res, maxBytes = MAX_BODY_BYTES) {
  const len = Number(res.headers.get('content-length'));
  if (Number.isFinite(len) && len > maxBytes) throw new Error('adapter response exceeded size limit');
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('adapter response exceeded size limit');
  return text;
}

export function redactAdapter(adapter) {
  return {
    slot: adapter.slot,
    kind: adapter.kind,
    mode: adapter.mode,
    configured: adapter.configured,
    originHost: adapter.originHost ?? null,
    authConfigured: Boolean(adapter.authConfigured),
  };
}

export function createLocalJsonStoreAdapter({ slot, probeFn } = {}) {
  if (!DB_STORES.includes(slot)) throw new Error(`Unknown store slot: ${slot}`);
  return {
    slot,
    kind: 'db',
    mode: 'local-json',
    configured: true,
    originHost: null,
    authConfigured: false,
    async probe() {
      const t0 = performance.now();
      try {
        if (probeFn) await probeFn(slot);
        return { slot, kind: 'db', mode: 'local-json', ok: true, latencyMs: Math.round(performance.now() - t0), error: null };
      } catch {
        return { slot, kind: 'db', mode: 'local-json', ok: false, latencyMs: Math.round(performance.now() - t0), error: 'probe_failed' };
      }
    },
  };
}

export function createLocalFileHostAdapter({ probeFn } = {}) {
  return {
    slot: 'site-host',
    kind: 'site-host',
    mode: 'local-files',
    configured: true,
    originHost: null,
    authConfigured: false,
    async probe() {
      const t0 = performance.now();
      try {
        if (probeFn) await probeFn();
        return { slot: 'site-host', kind: 'site-host', mode: 'local-files', ok: true, latencyMs: Math.round(performance.now() - t0), error: null };
      } catch {
        return { slot: 'site-host', kind: 'site-host', mode: 'local-files', ok: false, latencyMs: Math.round(performance.now() - t0), error: 'probe_failed' };
      }
    },
  };
}

async function httpProbe({ slot, kind, baseUrl, token, fetchImpl, timeoutMs }) {
  const t0 = performance.now();
  try {
    const res = await fetchImpl(`${baseUrl}/healthz`, {
      method: 'GET',
      headers: authHeaders(token, { accept: 'application/json' }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const ok = res.ok;
    // Drain body lightly without retaining or exposing remote text.
    await res.arrayBuffer().catch(() => {});
    return {
      slot,
      kind,
      mode: 'env-http',
      ok,
      status: res.status,
      latencyMs: Math.round(performance.now() - t0),
      error: ok ? null : `http_${res.status}`,
    };
  } catch (err) {
    return {
      slot,
      kind,
      mode: 'env-http',
      ok: false,
      status: null,
      latencyMs: Math.round(performance.now() - t0),
      error: err?.name === 'TimeoutError' ? 'timeout' : 'network_error',
    };
  }
}

export function createHttpStoreAdapter({ slot, url, token = null, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!DB_STORES.includes(slot)) throw new Error(`Unknown store slot: ${slot}`);
  const envNames = SLOT_ENV_MAP[slot];
  const { baseUrl, host } = validateEndpointUrl(url, envNames.url);
  const validToken = validateToken(token, envNames.token);
  return {
    slot,
    kind: 'db',
    mode: 'env-http',
    configured: true,
    originHost: host,
    authConfigured: Boolean(validToken),
    probe: () => httpProbe({ slot, kind: 'db', baseUrl, token: validToken, fetchImpl, timeoutMs }),
    async readCollection(tenant, collection, month) {
      const qs = month ? `?month=${encodeURIComponent(month)}` : '';
      const target = `${baseUrl}/shards/${encodeURIComponent(tenant)}/${encodeURIComponent(collection)}${qs}`;
      const res = await fetchImpl(target, {
        method: 'GET',
        headers: authHeaders(validToken, { accept: 'application/json' }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Store adapter ${slot} read failed with HTTP ${res.status}`);
      const payload = JSON.parse(await readLimitedText(res));
      if (!payload || !Array.isArray(payload.docs)) {
        throw new Error(`Store adapter ${slot} returned invalid payload`);
      }
      for (const doc of payload.docs) {
        if (!doc || typeof doc.id !== 'string' || routeStore(collection, doc.id) !== slot) {
          throw new Error(`Store adapter ${slot} returned a record routed to another shard`);
        }
      }
      return payload.docs;
    },
    async writeDoc(tenant, collection, doc) {
      if (!doc || typeof doc.id !== 'string' || routeStore(collection, doc.id) !== slot) {
        throw new Error(`Document does not route to ${slot}`);
      }
      const target = `${baseUrl}/shards/${encodeURIComponent(tenant)}/${encodeURIComponent(collection)}`;
      const res = await fetchImpl(target, {
        method: 'POST',
        headers: authHeaders(validToken, { accept: 'application/json', 'content-type': 'application/json' }),
        body: JSON.stringify(doc),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Store adapter ${slot} write failed with HTTP ${res.status}`);
      return JSON.parse(await readLimitedText(res));
    },
  };
}

export function createHttpHostAdapter({ url, token = null, fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const envNames = SLOT_ENV_MAP['site-host'];
  const { baseUrl, host } = validateEndpointUrl(url, envNames.url);
  const validToken = validateToken(token, envNames.token);
  return {
    slot: 'site-host',
    kind: 'site-host',
    mode: 'env-http',
    configured: true,
    originHost: host,
    authConfigured: Boolean(validToken),
    probe: () => httpProbe({ slot: 'site-host', kind: 'site-host', baseUrl, token: validToken, fetchImpl, timeoutMs }),
    async fetchShell(tenant) {
      const target = `${baseUrl}/sites/${encodeURIComponent(tenant)}`;
      const res = await fetchImpl(target, {
        method: 'GET',
        headers: authHeaders(validToken, { accept: 'text/html' }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Host adapter site-host fetch failed with HTTP ${res.status}`);
      const html = await readLimitedText(res, 2 * 1024 * 1024);
      if (!html.includes('<!--LAB_CONTENT-->')) {
        throw new Error('Host adapter site-host response missing <!--LAB_CONTENT--> marker');
      }
      return html;
    },
  };
}

export function loadAdaptersFromEnv(env = process.env, { fetchImpl = globalThis.fetch, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const dbMode = (env[DB_MODE_ENV] ?? 'local-json').trim() || 'local-json';
  const hostMode = (env[HOST_MODE_ENV] ?? 'local-files').trim() || 'local-files';
  if (!['local-json', 'env-http'].includes(dbMode)) {
    throw new Error(`${DB_MODE_ENV} must be "local-json" or "env-http"`);
  }
  if (!['local-files', 'env-http'].includes(hostMode)) {
    throw new Error(`${HOST_MODE_ENV} must be "local-files" or "env-http"`);
  }
  const db = Object.create(null);
  for (const slot of DB_STORES) {
    if (dbMode === 'local-json') {
      db[slot] = createLocalJsonStoreAdapter({ slot });
    } else {
      const names = SLOT_ENV_MAP[slot];
      db[slot] = createHttpStoreAdapter({ slot, url: env[names.url], token: env[names.token], fetchImpl, timeoutMs });
    }
  }
  const hostNames = SLOT_ENV_MAP['site-host'];
  const host = hostMode === 'local-files'
    ? createLocalFileHostAdapter()
    : createHttpHostAdapter({ url: env[hostNames.url], token: env[hostNames.token], fetchImpl, timeoutMs });

  const all = [host, ...DB_STORES.map(slot => db[slot])];
  return {
    dbMode,
    hostMode,
    db,
    host,
    summary() {
      return {
        dbMode,
        hostMode,
        slots: all.map(redactAdapter),
      };
    },
    async probeAll() {
      const results = await Promise.all(all.map(adapter => adapter.probe()));
      return {
        ok: results.every(r => r.ok),
        checkedAt: new Date().toISOString(),
        results,
      };
    },
  };
}
