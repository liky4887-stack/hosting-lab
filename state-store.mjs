import './env.mjs';
import pg from 'pg';
import { poolForTenant } from './pool-db.mjs';
import { statelessMode, statelessRuntime } from './stateless-runtime.mjs';

let pool = null, ensured = false;

export function stateEnabled() {
  if (statelessMode()) { statelessRuntime(); return true; }
  if (process.env.LAB_TEST_FIXTURES === '1' || process.env.NODE_ENV === 'test') return false;
  if (process.env.LAB_STATE_IN_DB === '0') return false;
  if (process.env.LAB_STATE_IN_DB === '1') return true;
  return process.env.LAB_PUBLIC_MODE === '1';
}

function getPool() {
  if (pool) return pool;
  const s = poolForTenant('__state__')?.stores?.['1'];
  if (!s) throw new Error('no lab pool store-1');
  const p = String(s.ssl ?? 'auto').toLowerCase();
  const ssl = statelessMode() ? { rejectUnauthorized: true } : (p === '1' || p === 'true') ? { rejectUnauthorized: false } : false;
  pool = new pg.Pool({ host: s.host, port: Number(s.port), user: s.user, password: s.password, database: s.db || 'postgres', ssl, max: 2 });
  return pool;
}

async function ensure() {
  if (ensured) return;
  await getPool().query(`CREATE SCHEMA IF NOT EXISTS lab_state;
    CREATE TABLE IF NOT EXISTS lab_state.docs (
      id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());`);
  ensured = true;
}

export async function stateLoad(id) {
  if (!stateEnabled()) return null;
  await ensure();
  const { rows } = await getPool().query('SELECT data FROM lab_state.docs WHERE id=$1', [id]);
  return rows[0]?.data ?? null;
}

export async function stateSave(id, data) {
  if (!stateEnabled()) return;
  await ensure();
  await getPool().query(`INSERT INTO lab_state.docs (id,data,updated_at) VALUES ($1,$2::jsonb,now())
    ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=now()`, [id, JSON.stringify(data)]);
}

// Serialize a document's read/modify/write across compatibility workers using the existing row.
export async function stateChange(id, initial, mutate) {
  await ensure();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO lab_state.docs (id,data) VALUES ($1,$2::jsonb) ON CONFLICT (id) DO NOTHING`, [id, JSON.stringify(initial)]);
    const { rows } = await client.query('SELECT data FROM lab_state.docs WHERE id=$1 FOR UPDATE', [id]);
    const doc = rows[0].data;
    const result = await mutate(doc);
    if (result.changed) await client.query('UPDATE lab_state.docs SET data=$2::jsonb, updated_at=now() WHERE id=$1', [id, JSON.stringify(doc)]);
    await client.query('COMMIT');
    return result.value;
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally { client.release(); }
}

export async function resetStatePool() {
  if (pool) { try { await pool.end(); } catch {} pool = null; }
  ensured = false;
}
