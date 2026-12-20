// support-store.mjs — Supabase support plane (health / backup catalog / keepalive)
import './env.mjs';
import pg from 'pg';
import { readPoolsConfig } from './pool-db.mjs';

let pool = null, ensured = false, cfgKey = '';

function supCfg() {
  const cfg = readPoolsConfig();
  return (cfg && cfg.support && cfg.support.supabase) ? cfg.support.supabase : null;
}
export function supportConfigured() {
  const s = supCfg();
  return Boolean(s && s.url && (s.db_url || s.anon_key));
}
export function supportMode() {
  const s = supCfg();
  if (!s) return 'none';
  if (s.db_url) return 'db';
  if (s.anon_key) return 'rest';
  return 'none';
}
function getPool() {
  const s = supCfg();
  if (!s || !s.db_url) throw new Error('no supabase db_url configured');
  if (pool && cfgKey === s.db_url) return pool;
  if (pool) { try { pool.end().catch(() => {}); } catch {} pool = null; ensured = false; }
  cfgKey = s.db_url;
  pool = new pg.Pool({ connectionString: s.db_url, ssl: { rejectUnauthorized: false }, max: 2, connectionTimeoutMillis: 5000 });
  return pool;
}
async function ensure() {
  if (ensured) return;
  const p = getPool();
  await p.query(`create schema if not exists lab_support;
create table if not exists lab_support.state (id text primary key, data jsonb not null, updated_at timestamptz not null default now());
create table if not exists lab_support.keepalive (pool text primary key, pinged_at timestamptz not null default now());
create table if not exists lab_support.shard_health (id bigserial primary key, pool text, shard int, ok boolean, ms int, rows int, detail text, checked_at timestamptz not null default now());
create table if not exists lab_support.backup_catalog (id bigserial primary key, pool text, shard int, from_host text, to_host text, rows int, ms int, note text, created_at timestamptz not null default now());
create table if not exists lab_support.alias_state (pool text primary key, desired_alias text, current_alias text, state text, updated_at timestamptz not null default now());`);
  ensured = true;
}
async function restFetch(p, opts = {}) {
  const s = supCfg();
  const url = s.url.replace(/\/+$/, '') + p;
  return fetch(url, {
    ...opts,
    headers: { apikey: s.anon_key, Authorization: 'Bearer ' + s.anon_key, 'content-type': 'application/json', ...(opts.headers || {}) },
    signal: AbortSignal.timeout(5000),
  });
}
export async function supportKeepalive(poolName = 'lab') {
  if (!supportConfigured()) return { ok: false, skipped: true };
  try {
    if (supportMode() === 'db') {
      await ensure();
      await getPool().query("insert into lab_support.keepalive(pool, pinged_at) values ($1, now()) on conflict (pool) do update set pinged_at = now()", [poolName]);
      return { ok: true, mode: 'db' };
    }
    const r = await restFetch('/rest/v1/keepalive?on_conflict=pool', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates' }, body: JSON.stringify({ pool: poolName, pinged_at: new Date().toISOString() }) });
    return { ok: r.ok, mode: 'rest', status: r.status };
  } catch (e) { return { ok: false, error: String(e.message || e).slice(0, 160) }; }
}
export async function supportRecordHealth({ pool: poolName = 'lab', shard, ok, ms = null, rows = null, detail = null }) {
  if (!supportConfigured() || supportMode() !== 'db') return;
  try {
    await ensure();
    await getPool().query("insert into lab_support.shard_health(pool, shard, ok, ms, rows, detail) values ($1,$2,$3,$4,$5,$6)", [poolName, shard, Boolean(ok), ms == null ? null : Math.round(ms), rows, detail ? String(detail).slice(0, 300) : null]);
  } catch {}
}
export async function supportRecordBackup({ pool: poolName = 'lab', shard, fromHost, toHost, rows, ms, note = null }) {
  if (!supportConfigured() || supportMode() !== 'db') return;
  try {
    await ensure();
    await getPool().query("insert into lab_support.backup_catalog(pool, shard, from_host, to_host, rows, ms, note) values ($1,$2,$3,$4,$5,$6,$7)", [poolName, shard, fromHost || null, toHost || null, rows, ms == null ? null : Math.round(ms), note]);
  } catch {}
}
export async function supportStatus() {
  const s = supCfg();
  if (!s) return { configured: false, mode: 'none' };
  const mode = supportMode();
  let host = null; try { host = new URL(s.url).host; } catch {}
  const t0 = Date.now();
  try {
    if (mode === 'db') {
      await ensure();
      await getPool().query('select 1');
      const k = await getPool().query("select max(pinged_at)::text as last from lab_support.keepalive");
      return { configured: true, mode, ok: true, ms: Date.now() - t0, host, lastPing: (k.rows[0] && k.rows[0].last) || null, hasDb: true, hasRest: Boolean(s.anon_key) };
    }
    const r = await restFetch('/rest/v1/keepalive?select=pool,pinged_at&order=pinged_at.desc&limit=1');
    const body = r.ok ? await r.json().catch(() => []) : [];
    return { configured: true, mode, ok: r.ok, status: r.status, ms: Date.now() - t0, host, lastPing: (body && body[0] && body[0].pinged_at) || null, hasDb: false, hasRest: true };
  } catch (e) { return { configured: true, mode, ok: false, ms: Date.now() - t0, host, error: String(e.message || e).slice(0, 160), hasDb: Boolean(s.db_url), hasRest: Boolean(s.anon_key) }; }
}
export async function supportHistory(limit = 12) {
  if (!supportConfigured() || supportMode() !== 'db') return { health: [], backups: [] };
  try {
    await ensure();
    const h = await getPool().query("select pool, shard, ok, ms, rows, detail, checked_at from lab_support.shard_health order by id desc limit $1", [limit]);
    const b = await getPool().query("select pool, shard, from_host, to_host, rows, ms, note, created_at from lab_support.backup_catalog order by id desc limit $1", [limit]);
    return { health: h.rows, backups: b.rows };
  } catch { return { health: [], backups: [] }; }
}
export function startSupportKeepalive(intervalMs = 12 * 60 * 60 * 1000) {
  const run = async () => { try { const r = await supportKeepalive('lab'); if (!r.ok && !r.skipped) console.error('supabase keepalive failed:', r.error || r.status); } catch (e) { console.error('keepalive error:', e.message); } };
  run();
  const t = setInterval(run, intervalMs);
  if (t && t.unref) t.unref();
}
