import fs from 'node:fs';
import pg from 'pg';
import { createClient } from 'redis';
import './env.mjs';
import { parseJsonSafe } from './safe-json.mjs';

const POOLS_FILE = process.env.LAB_POOLS_FILE || 'pools.json';

if (!fs.existsSync(POOLS_FILE) && process.env.LAB_POOLS_BOOTSTRAP_B64) {
  try {
    const b64 = process.env.LAB_POOLS_BOOTSTRAP_B64.trim();
    const decoded = Buffer.from(b64, 'base64').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (parsed && parsed.pools) {
      fs.writeFileSync(POOLS_FILE, JSON.stringify(parsed), { mode: 0o600 });
      console.log('Bootstrapped pools.json from LAB_POOLS_BOOTSTRAP_B64');
    } else {
      console.error('LAB_POOLS_BOOTSTRAP_B64 decoded JSON missing pools');
    }
  } catch (e) {
    console.error('Failed to bootstrap pools.json from B64:', e.message);
  }
}


if (!fs.existsSync(POOLS_FILE) && process.env.LAB_POOLS_BOOTSTRAP_JSON) {
  const raw = process.env.LAB_POOLS_BOOTSTRAP_JSON;
  const parsed = parseJsonSafe(raw);
  if (parsed && parsed.pools) {
    try {
      fs.writeFileSync(POOLS_FILE, JSON.stringify(parsed), { mode: 0o600 });
      console.log('Bootstrapped pools.json from LAB_POOLS_BOOTSTRAP_JSON (parsed)');
    } catch (e) {
      console.error('Failed to write pools.json:', e.message);
    }
  } else {
    console.error('LAB_POOLS_BOOTSTRAP_JSON is not valid JSON. Length:', raw.length, 'Start:', JSON.stringify(raw.slice(0, 40)));
  }
}

let cache = null, mtime = 0;

function loadPools() {
  if (!fs.existsSync(POOLS_FILE)) return { pools: {}, tenant_pools: {} };
  const st = fs.statSync(POOLS_FILE);
  if (!cache || st.mtimeMs !== mtime) {
    cache = JSON.parse(fs.readFileSync(POOLS_FILE, 'utf8'));
    mtime = st.mtimeMs;
  }
  return cache;
}

export function poolNameForTenant(cid) {
  return loadPools().tenant_pools?.[cid] || 'lab';
}

export function poolForTenant(cid) {
  const cfg = loadPools();
  return cfg.pools?.[poolNameForTenant(cid)] || null;
}

export function siteUrlForTenant(cid) {
  return poolForTenant(cid)?.site_url || process.env.WISP_SITE_URL || null;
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

const pgPools = new Map();

function pgPool(cid, n) {
  const cfg = shardCfg(cid, n);
  if (!cfg) throw new Error(`store-${n} not configured for ${cid}`);
  const key = `${poolNameForTenant(cid)}:${n}`;
  if (!pgPools.has(key)) {
    const sslPref = String(cfg.ssl ?? 'auto').toLowerCase();
    const ssl = sslPref === '1' || sslPref === 'true' ? { rejectUnauthorized: false } : false;
    pgPools.set(key, new pg.Pool({
      host: cfg.host, port: Number(cfg.port), user: cfg.user, password: cfg.password,
      database: cfg.db || 'postgres', ssl, max: 5,
    }));
  }
  return pgPools.get(key);
}

async function ensure(cid, n) {
  const pool = pgPool(cid, n);
  await pool.query(`
    CREATE SCHEMA IF NOT EXISTS store_${n};
    CREATE TABLE IF NOT EXISTS store_${n}.records (
      tenant text NOT NULL, generation integer NOT NULL, collection text NOT NULL,
      id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (tenant, generation, collection, id)
    );
  `);
}

export async function loadShardData(n, cid, generation) {
  const pool = pgPool(cid, n);
  await ensure(cid, n);
  const { rows } = await pool.query(
    `SELECT collection, id, data FROM store_${n}.records WHERE tenant=$1 AND generation=$2 ORDER BY collection,id`,
    [cid, generation]
  );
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
    await client.query(`DELETE FROM store_${n}.records WHERE tenant=$1 AND generation=$2`, [cid, generation]);
    for (const [col, docs] of Object.entries(data.collections || {})) {
      for (const doc of docs) {
        const { id, ...rest } = doc;
        await client.query(
          `INSERT INTO store_${n}.records (tenant, generation, collection, id, data)
           VALUES ($1,$2,$3,$4,$5::jsonb)
           ON CONFLICT (tenant, generation, collection, id)
           DO UPDATE SET data=EXCLUDED.data, updated_at=now()`,
          [cid, generation, col, id, JSON.stringify(rest)]
        );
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

export async function insertShardRecord(n, cid, generation, collection, doc) {
  const pool = pgPool(cid, n);
  await ensure(cid, n);
  const { id, ...rest } = doc;
  await pool.query(
    `INSERT INTO store_${n}.records (tenant, generation, collection, id, data)
     VALUES ($1,$2,$3,$4,$5::jsonb)
     ON CONFLICT (tenant, generation, collection, id)
     DO UPDATE SET data=EXCLUDED.data, updated_at=now()`,
    [cid, generation, collection, id, JSON.stringify(rest)]
  );
}

export async function shardStamp(n, cid, generation) {
  const pool = pgPool(cid, n);
  await ensure(cid, n);
  const { rows } = await pool.query(
    `SELECT count(*)::text AS c, coalesce(max(updated_at)::text,'') AS m
     FROM store_${n}.records WHERE tenant=$1 AND generation=$2`,
    [cid, generation]
  );
  return `${rows[0].c}:${rows[0].m}`;
}

const redisClients = new Map();

export async function getRedis(cid) {
  const pool = poolForTenant(cid);
  const url = pool?.redis_url || process.env.REDIS_URL;
  if (!url) throw new Error('No REDIS_URL for tenant ' + cid);
  const key = poolNameForTenant(cid);
  if (!redisClients.has(key)) {
    const c = createClient({
      url,
      socket: { connectTimeout: 3000, reconnectStrategy: r => r > 3 ? false : Math.min(r * 500, 2000) }
    });
    c.on('error', e => console.error('Redis error:', e.message));
    await c.connect();
    redisClients.set(key, c);
  }
  return redisClients.get(key);
}
