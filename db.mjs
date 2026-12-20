import './env.mjs';
import pg from 'pg';
import { createClient } from 'redis';

const SHARDS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const REAL_SHARDS = new Set(
  (process.env.LAB_REAL_SHARDS || '')
    .split(',')
    .map(s => Number(s.trim()))
    .filter(n => SHARDS.includes(n))
);

const pools = new Map();
const ensured = new Map();

export function isShardConfigured(shard) {
  const n = Number(shard);
  if (process.env.LAB_TEST_FIXTURES === '1' || process.env.NODE_ENV === 'test') return false;
  if (!REAL_SHARDS.has(n)) return false;
  return Boolean(
    process.env[`STORE_${n}_HOST`] &&
    process.env[`STORE_${n}_PORT`] &&
    process.env[`STORE_${n}_USER`] &&
    process.env[`STORE_${n}_PASSWORD`]
  );
}

function makeConfig(n, ssl) {
  return {
    host: process.env[`STORE_${n}_HOST`],
    port: Number(process.env[`STORE_${n}_PORT`]),
    user: process.env[`STORE_${n}_USER`],
    password: process.env[`STORE_${n}_PASSWORD`],
    database: process.env[`STORE_${n}_DB`] || 'postgres',
    ssl,
    max: 5,
  };
}

export function getShardPool(shard) {
  const n = Number(shard);
  if (!SHARDS.includes(n)) throw new Error(`Invalid shard: ${shard}`);
  const host = process.env[`STORE_${n}_HOST`];
  const port = process.env[`STORE_${n}_PORT`];
  const user = process.env[`STORE_${n}_USER`];
  const password = process.env[`STORE_${n}_PASSWORD`];
  if (!host || !port || !user || !password) throw new Error(`Missing STORE_${n}_* config in .env`);

  if (!pools.has(n)) {
    const pref = (process.env[`STORE_${n}_SSL`] || 'auto').toLowerCase();
    const ssl = pref === '1' || pref === 'true' ? { rejectUnauthorized: false } : false;
    pools.set(n, new pg.Pool(makeConfig(n, ssl)));
  }
  return pools.get(n);
}

async function withSslFallback(shard, fn) {
  const n = Number(shard);
  try {
    return await fn(getShardPool(n));
  } catch (err) {
    const msg = String(err?.message || '');
    const needsSsl = /ssl|tls|secure/i.test(msg);
    if (needsSsl && (process.env[`STORE_${n}_SSL`] || 'auto').toLowerCase() === 'auto') {
      const old = pools.get(n);
      if (old) await old.end().catch(() => {});
      pools.set(n, new pg.Pool(makeConfig(n, { rejectUnauthorized: false })));
      return await fn(pools.get(n));
    }
    throw err;
  }
}

export async function ensureShardSchema(shard, { reset = false } = {}) {
  const n = Number(shard);
  await withSslFallback(n, async (pool) => {
    if (reset) await pool.query(`DROP TABLE IF EXISTS store_${n}.records CASCADE`);
    await pool.query(`
      CREATE SCHEMA IF NOT EXISTS store_${n};
      CREATE TABLE IF NOT EXISTS store_${n}.records (
        tenant text NOT NULL,
        generation integer NOT NULL,
        collection text NOT NULL,
        id text NOT NULL,
        data jsonb NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant, generation, collection, id)
      );
    `);
  });
}

async function ensureOnce(n) {
  if (!ensured.has(n)) {
    const p = ensureShardSchema(n).catch(err => { ensured.delete(n); throw err; });
    ensured.set(n, p);
  }
  await ensured.get(n);
}

export async function loadShardData(shard, tenant, generation) {
  const n = Number(shard);
  await ensureOnce(n);
  return withSslFallback(n, async (pool) => {
    const { rows } = await pool.query(
      `SELECT collection, id, data FROM store_${n}.records
       WHERE tenant = $1 AND generation = $2
       ORDER BY collection, id`,
      [tenant, generation]
    );
    const collections = Object.create(null);
    for (const r of rows) {
      (collections[r.collection] ??= []).push({ ...r.data, id: r.id });
    }
    return { collections: { ...collections } };
  });
}

export async function saveShardData(shard, tenant, generation, data) {
  const n = Number(shard);
  await ensureOnce(n);
  return withSslFallback(n, async (pool) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM store_${n}.records WHERE tenant = $1 AND generation = $2`, [tenant, generation]);
      for (const [collection, docs] of Object.entries(data.collections || {})) {
        for (const doc of docs) {
          const id = doc.id;
          const copy = { ...doc };
          delete copy.id;
          await client.query(
            `INSERT INTO store_${n}.records (tenant, generation, collection, id, data)
             VALUES ($1, $2, $3, $4, $5::jsonb)
             ON CONFLICT (tenant, generation, collection, id)
             DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
            [tenant, generation, collection, id, JSON.stringify(copy)]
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
  });
}

export async function insertShardRecord(shard, tenant, generation, collection, doc) {
  const n = Number(shard);
  await ensureOnce(n);
  return withSslFallback(n, async (pool) => {
    const id = doc.id;
    const copy = { ...doc };
    delete copy.id;
    await pool.query(
      `INSERT INTO store_${n}.records (tenant, generation, collection, id, data)
       VALUES ($1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (tenant, generation, collection, id)
       DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
      [tenant, generation, collection, id, JSON.stringify(copy)]
    );
  });
}

export async function shardStamp(shard, tenant, generation) {
  const n = Number(shard);
  await ensureOnce(n);
  return withSslFallback(n, async (pool) => {
    const { rows } = await pool.query(
      `SELECT count(*)::text AS cnt, coalesce(max(updated_at)::text, '') AS max_at
       FROM store_${n}.records WHERE tenant = $1 AND generation = $2`,
      [tenant, generation]
    );
    return `${rows[0].cnt}:${rows[0].max_at}`;
  });
}

export async function closeShardPools() {
  for (const pool of pools.values()) await pool.end().catch(() => {});
  pools.clear();
}

let redisClient;
export async function getRedis() {
  if (!process.env.REDIS_URL) throw new Error('Missing REDIS_URL in .env');
  if (!redisClient) {
    redisClient = createClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 3000, reconnectStrategy: (retries) => retries > 3 ? false : Math.min(retries * 500, 2000) } });
    redisClient.on('error', (err) => console.error('Redis error:', err.message));
    await redisClient.connect();
  }
  return redisClient;
}
