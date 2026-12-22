import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createClient } from 'redis';
import './env.mjs';
import { parseJsonSafe } from './safe-json.mjs';
import { statelessMode, statelessRuntime } from './stateless-runtime.mjs';

const POOLS_FILE = process.env.LAB_POOLS_FILE || 'pools.json';
const snapshots = new WeakMap();

if (!statelessMode() && !fs.existsSync(POOLS_FILE)) {
  if (process.env.LAB_POOLS_BOOTSTRAP_B64) {
    try {
      const decoded = Buffer.from(process.env.LAB_POOLS_BOOTSTRAP_B64.trim(), 'base64').toString('utf8');
      const parsed = JSON.parse(decoded);
      if (parsed && parsed.pools) {
        fs.writeFileSync(POOLS_FILE, JSON.stringify(parsed), { mode: 0o600 });
        console.log('Bootstrapped pools.json from LAB_POOLS_BOOTSTRAP_B64');
      }
    } catch (e) { console.error('Failed to bootstrap pools.json from B64:', e.message); }
  } else if (process.env.LAB_POOLS_BOOTSTRAP_JSON) {
    const raw = process.env.LAB_POOLS_BOOTSTRAP_JSON;
    const parsed = parseJsonSafe(raw);
    if (parsed && parsed.pools) {
      try {
        fs.writeFileSync(POOLS_FILE, JSON.stringify(parsed), { mode: 0o600 });
        console.log('Bootstrapped pools.json from LAB_POOLS_BOOTSTRAP_JSON');
      } catch (e) { console.error('Failed to write pools.json:', e.message); }
    } else {
      console.error('LAB_POOLS_BOOTSTRAP_JSON is not valid JSON. Length:', raw.length, 'Start:', JSON.stringify(raw.slice(0, 40)));
    }
  }
}

function defaultPools() { return { pools: {}, tenant_pools: {} }; }

function diskPoolSnapshot(strict = false) {
  let raw;
  try { raw = fs.readFileSync(POOLS_FILE, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  let cfg = defaultPools();
  if (raw !== undefined) {
    try {
      cfg = JSON.parse(raw);
      if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) throw new Error('Invalid pool configuration.');
      if (!strict) { cfg.pools ??= {}; cfg.tenant_pools ??= {}; }
      if (![cfg.pools, cfg.tenant_pools].every(value => value && typeof value === 'object' && !Array.isArray(value))) throw new Error('Invalid pool configuration.');
    } catch (error) {
      if (strict) throw error;
      console.error('Failed to read pools.json:', error.message);
      return defaultPools();
    }
  }
  snapshots.set(cfg, raw);
  return cfg;
}
export function readPoolsConfig() {
  return statelessMode() ? statelessRuntime().pools : diskPoolSnapshot();
}
function loadPools() { return readPoolsConfig(); }

export function writePoolsConfig(cfg) {
  if (statelessMode()) throw new Error('Stateless pool configuration is read-only.');
  const latest = diskPoolSnapshot(true);
  if (!snapshots.has(cfg) || snapshots.get(cfg) !== snapshots.get(latest)) throw new Error('Pool configuration changed; reload it before retrying.');
  const json = JSON.stringify(cfg, null, 2);
  const tmp = `${POOLS_FILE}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, json, { mode: 0o600, flag: 'wx' });
    if (snapshots.get(latest) !== undefined) {
      try { fs.copyFileSync(POOLS_FILE, POOLS_FILE + '.bak'); } catch {}
    }
    fs.renameSync(tmp, POOLS_FILE);
  } finally { try { fs.unlinkSync(tmp); } catch {} }
  snapshots.set(cfg, json);
}

const pgPools = new Map();
const redisClients = new Map();

export async function closeAllConnections() {
  for (const p of pgPools.values()) await p.end().catch(() => {});
  pgPools.clear();
  for (const c of redisClients.values()) {
    try { await c.quit(); } catch { try { await c.disconnect(); } catch {} }
  }
  redisClients.clear();
}

export async function reloadPools() {
  const oldPg = Array.from(pgPools.values());
  const oldRedis = Array.from(redisClients.values());
  pgPools.clear();
  redisClients.clear();
  const drain = async () => {
    for (const p of oldPg) { try { await p.end(); } catch {} }
    for (const c of oldRedis) { try { await c.quit(); } catch { try { await c.disconnect(); } catch {} } }
  };
  const t = setTimeout(() => { drain().catch(() => {}); }, 8000);
  if (t && t.unref) t.unref();
}

export function poolNameForTenant(cid) {
  if (cid === '__state__' || cid === '__diag__') return 'lab';
  if (statelessMode() && cid !== statelessRuntime().tenant) return null;
  const cfg = loadPools();
  return cfg.tenant_pools?.[cid] || null;
}

export function ensureCompanyPool(cid) {
  if (statelessMode()) throw new Error('Stateless pool configuration is read-only.');
  if (!cid || cid === '__state__' || cid === '__diag__') return null;
  const cfg = loadPools();
  const poolName = 'company-' + cid;
  if (!cfg.pools[poolName]) {
    cfg.pools[poolName] = { shards: 5, stores: {}, redis_url: null, site_url: null };
  }
  cfg.tenant_pools[cid] = poolName;
  writePoolsConfig(cfg);
  return poolName;
}

// Compatibility control-plane registration only. Never overwrite a pre-existing
// binding or adopt a pool used by another company.
export function stageRegistrationPool(cid) {
  if (statelessMode()) throw new Error('Stateless pool configuration is read-only.');
  const cfg = diskPoolSnapshot(true);
  const name = Object.hasOwn(cfg.tenant_pools, cid) ? cfg.tenant_pools[cid] : `company-${cid}`;
  if (typeof name !== 'string' || !name || name === 'lab' || Object.entries(cfg.tenant_pools).some(([id, pool]) => id !== cid && pool === name)) {
    throw new Error('Company pool binding is not isolated.');
  }
  if (Object.hasOwn(cfg.tenant_pools, cid)) {
    if (!Object.hasOwn(cfg.pools, name) || !cfg.pools[name]) throw new Error('Company pool binding has no pool.');
    return () => {};
  }
  if (Object.hasOwn(cfg.pools, name)) throw new Error('Unassigned company pool already exists.');
  const emptyPool = { shards: 5, stores: {}, redis_url: null, site_url: null };
  cfg.pools[name] = emptyPool;
  cfg.tenant_pools[cid] = name;
  writePoolsConfig(cfg);
  return () => {
    const latest = diskPoolSnapshot(true);
    if (latest.tenant_pools[cid] !== name || JSON.stringify(latest.pools[name]) !== JSON.stringify(emptyPool) ||
      Object.entries(latest.tenant_pools).some(([id, pool]) => id !== cid && pool === name)) {
      throw new Error('Staged binding changed; preserving it for reconciliation.');
    }
    delete latest.tenant_pools[cid];
    delete latest.pools[name];
    writePoolsConfig(latest);
  };
}

export function poolForTenant(cid) {
  const pn = poolNameForTenant(cid);
  if (!pn) return null;
  const cfg = loadPools();
  return cfg.pools?.[pn] || null;
}

export function siteUrlForTenant(cid) {
  return poolForTenant(cid)?.site_url || (!statelessMode() && process.env.WISP_SITE_URL) || null;
}

export function getStoreConfig(poolName, n) {
  const cfg = loadPools();
  return cfg.pools?.[poolName]?.stores?.[String(n)] || null;
}
function shardCfg(cid, n) {
  return poolForTenant(cid)?.stores?.[String(n)] || null;
}
export function isShardConfigured(n, cid) {
  if (process.env.LAB_TEST_FIXTURES === '1' || process.env.NODE_ENV === 'test') return false;
  if (cid) {
    const s = shardCfg(cid, n);
    return Boolean(s?.host && s?.port && s?.user && s?.password);
  }
  for (const pool of Object.values(loadPools().pools || {})) {
    const s = pool.stores?.[String(n)];
    if (s?.host && s?.port && s?.user && s?.password) return true;
  }
  return false;
}

export function buildPgConfig(storeCfg, max = 5) {
  const sslPref = String(storeCfg.ssl ?? 'auto').toLowerCase();
  const ssl = statelessMode() ? { rejectUnauthorized: true } : (sslPref === '1' || sslPref === 'true') ? { rejectUnauthorized: false } : false;
  return {
    host: storeCfg.host,
    port: Number(storeCfg.port),
    user: storeCfg.user,
    password: storeCfg.password,
    database: storeCfg.db || 'postgres',
    ssl,
    max,
    connectionTimeoutMillis: 8000
  };
}

function pgPool(cid, n) {
  const cfg = shardCfg(cid, n);
  if (!cfg) throw new Error('store-' + n + ' not configured for ' + cid);
  const key = poolNameForTenant(cid) + ':' + n;
  if (!pgPools.has(key)) pgPools.set(key, new pg.Pool(buildPgConfig(cfg, 5)));
  return pgPools.get(key);
}

async function ensure(cid, n) {
  const pool = pgPool(cid, n);
  await pool.query('CREATE SCHEMA IF NOT EXISTS store_' + n + '; CREATE TABLE IF NOT EXISTS store_' + n + '.records (tenant text NOT NULL, generation integer NOT NULL, collection text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant, generation, collection, id));');
}

export async function loadShardData(n, cid, generation) {
  const pool = pgPool(cid, n);
  await ensure(cid, n);
  const { rows } = await pool.query('SELECT collection, id, data FROM store_' + n + '.records WHERE tenant=$1 AND generation=$2 ORDER BY collection,id', [cid, generation]);
  const collections = Object.create(null);
  for (const r of rows) (collections[r.collection] ??= []).push({ ...r.data, id: r.id });
  return { collections: { ...collections } };
}

export async function saveShardData(n, cid, generation, data) {
  const pool = pgPool(cid, n);
  await ensure(cid, n);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM store_' + n + '.records WHERE tenant=$1 AND generation=$2', [cid, generation]);
    for (const [col, docs] of Object.entries(data.collections || {})) {
      for (const doc of docs) {
        const { id, ...rest } = doc;
        await client.query('INSERT INTO store_' + n + '.records (tenant, generation, collection, id, data) VALUES ($1,$2,$3,$4,$5::jsonb) ON CONFLICT (tenant, generation, collection, id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()', [cid, generation, col, id, JSON.stringify(rest)]);
      }
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export async function insertShardRecord(n, cid, generation, collection, doc, { verify = false } = {}) {
  const pool = pgPool(cid, n);
  await ensure(cid, n);
  const { id, ...rest } = doc;
  const payload = JSON.stringify(rest);
  await pool.query('INSERT INTO store_' + n + '.records (tenant, generation, collection, id, data) VALUES ($1,$2,$3,$4,$5::jsonb) ON CONFLICT (tenant, generation, collection, id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()', [cid, generation, collection, id, payload]);
  if (verify) {
    const { rows } = await pool.query('SELECT (data = $5::jsonb) AS matches FROM store_' + n + '.records WHERE tenant=$1 AND generation=$2 AND collection=$3 AND id=$4', [cid, generation, collection, id, payload]);
    if (rows.length !== 1 || rows[0].matches !== true) throw new Error('Destination readback does not match the staged row.');
  }
}

export async function shardStamp(n, cid, generation) {
  const pool = pgPool(cid, n);
  await ensure(cid, n);
  const { rows } = await pool.query('SELECT count(*)::text AS c, coalesce(max(updated_at)::text,\'\') AS m FROM store_' + n + '.records WHERE tenant=$1 AND generation=$2', [cid, generation]);
  return rows[0].c + ':' + rows[0].m;
}

export async function getRedis(cid) {
  const pool = poolForTenant(cid);
  const url = pool?.redis_url || (!statelessMode() && process.env.REDIS_URL);
  if (!url) throw new Error('No REDIS_URL for tenant ' + cid);
  const key = poolNameForTenant(cid);
  if (!redisClients.has(key)) {
    const c = createClient({ url, socket: { connectTimeout: 3000, reconnectStrategy: r => r > 3 ? false : Math.min(r * 500, 2000) } });
    c.on('error', e => console.error('Redis error:', e.message));
    await c.connect();
    redisClients.set(key, c);
  }
  return redisClients.get(key);
}

export async function testStoreConfig(storeCfg) {
  if (!storeCfg || !storeCfg.host || !storeCfg.user || !storeCfg.password || !Number(storeCfg.port)) return { ok: false, error: 'incomplete' };
  const t0 = Date.now();
  let pool;
  try {
    pool = new pg.Pool(buildPgConfig(storeCfg, 1));
    await pool.query('SELECT 1');
    return { ok: true, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, code: e.code || null, error: String(e.message || e).slice(0, 160) };
  } finally {
    if (pool) await pool.end().catch(() => {});
  }
}

export async function testRedisUrl(url) {
  if (!url) return { ok: false, error: 'missing' };
  const t0 = Date.now();
  const client = createClient({ url, socket: { connectTimeout: 3000, reconnectStrategy: () => false } });
  client.on('error', () => {});
  try {
    await client.connect();
    const pong = await client.ping();
    await client.quit().catch(() => {});
    return { ok: pong === 'PONG', ms: Date.now() - t0 };
  } catch (e) {
    try { await client.disconnect(); } catch {}
    return { ok: false, ms: Date.now() - t0, error: String(e.message || e).slice(0, 160) };
  }
}

export async function storeUsage(storeCfg, n) {
  const t0 = Date.now();
  const pool = new pg.Pool(buildPgConfig(storeCfg, 1));
  try {
    const sz = await pool.query('SELECT pg_database_size(current_database())::bigint AS b, pg_size_pretty(pg_database_size(current_database())) AS p');
    let rows = 0, tablePretty = null;
    const reg = await pool.query('SELECT to_regclass($1) AS reg', ['store_' + n + '.records']);
    if (reg.rows[0]?.reg) {
      const c = await pool.query('SELECT count(*)::int AS c FROM store_' + n + '.records');
      rows = c.rows[0].c;
      const ts = await pool.query('SELECT pg_size_pretty(pg_total_relation_size(\'store_' + n + '.records\')) AS p');
      tablePretty = ts.rows[0].p;
    }
    return { ok: true, bytes: Number(sz.rows[0].b), pretty: sz.rows[0].p, rows, tablePretty, ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, code: e.code || null, error: String(e.message || e).slice(0, 160) };
  } finally {
    await pool.end().catch(() => {});
  }
}

export async function migrateShard(poolName, n, newCfg) {
  const cfg = readPoolsConfig();
  const oldCfg = cfg.pools?.[poolName]?.stores?.[String(n)];
  if (!oldCfg) throw new Error('store_not_configured');
  if (!newCfg || !newCfg.host || !newCfg.user || !newCfg.password || !Number(newCfg.port)) throw new Error('incomplete_new_config');
  if (String(oldCfg.host) === String(newCfg.host) && Number(oldCfg.port) === Number(newCfg.port) && String(oldCfg.db || 'postgres') === String(newCfg.db || 'postgres') && String(oldCfg.user) === String(newCfg.user)) throw new Error('new_config_identical_use_save');
  const oldPool = new pg.Pool(buildPgConfig(oldCfg, 2));
  const newPool = new pg.Pool(buildPgConfig(newCfg, 2));
  const t0 = Date.now();
  try {
    await newPool.query('CREATE SCHEMA IF NOT EXISTS store_' + n + '; CREATE TABLE IF NOT EXISTS store_' + n + '.records (tenant text NOT NULL, generation integer NOT NULL, collection text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant, generation, collection, id));');
    await newPool.query('CREATE SCHEMA IF NOT EXISTS lab_state; CREATE TABLE IF NOT EXISTS lab_state.docs (id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());');

    let oldRows = [];
    const regOld = await oldPool.query('SELECT to_regclass($1) AS reg', ['store_' + n + '.records']);
    if (regOld.rows[0]?.reg) {
      const r = await oldPool.query('SELECT tenant, generation, collection, id, data, updated_at FROM store_' + n + '.records ORDER BY tenant, generation, collection, id');
      oldRows = r.rows;
    }
    let oldStateRows = [];
    const regState = await oldPool.query('SELECT to_regclass(\'lab_state.docs\') AS reg');
    if (regState.rows[0]?.reg) {
      const r = await oldPool.query('SELECT id, data, updated_at FROM lab_state.docs ORDER BY id');
      oldStateRows = r.rows;
    }

    const client = await newPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM store_' + n + '.records');
      const B = 100;
      for (let i = 0; i < oldRows.length; i += B) {
        const batch = oldRows.slice(i, i + B);
        const vals = []; const params = []; let p = 1;
        for (const row of batch) {
          vals.push('($' + (p++) + ', $' + (p++) + ', $' + (p++) + ', $' + (p++) + ', $' + (p++) + '::jsonb, $' + (p++) + ')');
          params.push(row.tenant, row.generation, row.collection, row.id, JSON.stringify(row.data), row.updated_at);
        }
        await client.query('INSERT INTO store_' + n + '.records (tenant, generation, collection, id, data, updated_at) VALUES ' + vals.join(',') + ' ON CONFLICT (tenant, generation, collection, id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at', params);
      }
      await client.query('DELETE FROM lab_state.docs');
      for (const row of oldStateRows) {
        await client.query('INSERT INTO lab_state.docs (id, data, updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at', [row.id, JSON.stringify(row.data), row.updated_at]);
      }
      const c1 = await client.query('SELECT count(*)::int AS c FROM store_' + n + '.records');
      const c2 = await client.query('SELECT count(*)::int AS c FROM lab_state.docs');
      if (c1.rows[0].c !== oldRows.length) throw new Error('store_count_mismatch');
      if (c2.rows[0].c !== oldStateRows.length) throw new Error('lab_state_count_mismatch');
      await client.query('COMMIT');
      return { ok: true, storeRows: oldRows.length, labStateRows: oldStateRows.length, ms: Date.now() - t0 };
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  } finally {
    await oldPool.end().catch(() => {});
    await newPool.end().catch(() => {});
  }
}
