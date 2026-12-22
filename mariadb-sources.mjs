import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import mysql from 'mysql2/promise';
import { statelessMode, statelessRuntime } from './stateless-runtime.mjs';

const CONFIG_PATH = process.env.MARIADB_SOURCES_FILE || path.join(process.cwd(), 'mariadb-sources.json');
const RUNTIME_PATH = path.join(process.cwd(), 'mariadb-sources.runtime.json');

let cache = null;

// ---- health state (in-memory, resets on restart) ----
const health = new Map();

export function isSourceDisabled(id) {
  const h = health.get(id);
  if (!h) return false;
  if (Date.now() < h.disabledUntil) return true;
  health.delete(id);
  return false;
}

export function markSourceDisabled(id, reason, cooldownMs = 30 * 60 * 1000) {
  health.set(id, {
    disabledAt: new Date().toISOString(),
    disabledUntil: Date.now() + cooldownMs,
    reason: String(reason || 'unknown').slice(0, 200),
  });
}

export function clearSourceDisabled(id) {
  health.delete(id);
  const p = pools.get(id);
  if (p) { try { p.end().catch(() => {}); } catch {} pools.delete(id); }
}

export function healthSnapshot() {
  const out = {};
  for (const [id, h] of health.entries()) {
    out[id] = {
      disabledAt: h.disabledAt,
      disabledUntil: new Date(h.disabledUntil).toISOString(),
      remainingMs: Math.max(0, h.disabledUntil - Date.now()),
      currentlyDisabled: Date.now() < h.disabledUntil,
      reason: h.reason,
    };
  }
  return out;
}

// ---- connection pools ----
const pools = new Map();

function getPool(id) {
  const s = getSource(id);
  if (!s) throw new Error('unknown mariadb source: ' + id);
  let p = pools.get(id);
  if (!p) {
    p = mysql.createPool({
      host: s.host, port: s.port, user: s.user, password: s.password, database: s.database,
      waitForConnections: true,
      connectionLimit: 2,
      queueLimit: 0,
      connectTimeout: 8000,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      multipleStatements: false,
      ...(statelessMode() ? { ssl: { rejectUnauthorized: true } } : {}),
    });
    pools.set(id, p);
  }
  return p;
}

function isLockError(e) {
  const m = String(e && (e.message || e)).toLowerCase();
  return m.includes('access denied')
      || m.includes('locked')
      || m.includes('suspended')
      || m.includes('too many connections')
      || m.includes('aborted')
      || m.includes('denied for user');
}

export function loadSources({ reload = false } = {}) {
  if (statelessMode()) return { sources: statelessRuntime().sources };
  if (cache && !reload) return cache;

  const envJson = process.env.MARIADB_SOURCES_JSON;
  if (envJson && envJson.trim()) {
    try { const p = JSON.parse(envJson); cache = p && p.sources ? p : { sources: p || {} }; return cache; } catch {}
  }

  const envB64 = process.env.MARIADB_SOURCES_B64;
  if (envB64 && envB64.trim()) {
    try { const p = JSON.parse(Buffer.from(envB64, 'base64').toString('utf8')); cache = p && p.sources ? p : { sources: p || {} }; return cache; } catch {}
  }

  if (fs.existsSync(RUNTIME_PATH)) {
    try { const p = JSON.parse(fs.readFileSync(RUNTIME_PATH, 'utf8')); if (p && p.sources) { cache = p; return cache; } } catch {}
  }

  if (!fs.existsSync(CONFIG_PATH)) return { sources: {} };
  const p = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  cache = p && p.sources ? p : { sources: p || {} };
  return cache;
}

export function addSources(newSources) {
  if (statelessMode()) throw new Error('Stateless MariaDB configuration is read-only.');
  const cur = loadSources({ reload: true });
  const merged = { ...(cur.sources || {}), ...(newSources || {}) };
  cache = { sources: merged };
  try {
    fs.writeFileSync(RUNTIME_PATH, JSON.stringify({ sources: merged }, null, 2));
    try { fs.chmodSync(RUNTIME_PATH, 0o600); } catch {}
  } catch (e) { console.warn('addSources: runtime file not saved:', e.message); }
  for (const id of Object.keys(newSources || {})) {
    health.delete(id);
    const p = pools.get(id); if (p) { try { p.end().catch(() => {}); } catch {} pools.delete(id); }
  }
  return Object.keys(merged);
}

export function listSourceIds() { return Object.keys(loadSources().sources || {}); }

export function getSource(id) {
  const s = (loadSources().sources || {})[id];
  if (!s) return null;
  return {
    id,
    label: s.label || id,
    host: s.host,
    port: Number(s.port || 3306),
    database: s.database,
    user: s.user,
    password: s.password,
    note: s.note || '',
  };
}

export async function withSource(id, fn) {
  const s = getSource(id);
  if (!s) throw new Error('unknown mariadb source: ' + id);
  if (isSourceDisabled(id)) {
    const h = health.get(id);
    throw new Error('source disabled: ' + id + ' — ' + (h?.reason || 'cooldown'));
  }
  const pool = getPool(id);
  let conn;
  try {
    conn = await pool.getConnection();
  } catch (e) {
    if (isLockError(e)) markSourceDisabled(id, String(e.message || e));
    throw e;
  }
  try {
    return await fn(conn, s);
  } catch (e) {
    if (isLockError(e)) {
      markSourceDisabled(id, String(e.message || e));
      try { conn.destroy(); conn = null; } catch {}
    }
    throw e;
  } finally {
    if (conn) { try { conn.release(); } catch {} }
  }
}

export async function testSource(id) {
  const t0 = Date.now();
  try {
    return await withSource(id, async (conn, s) => {
      const [v] = await conn.query('SELECT VERSION() AS version, @@max_allowed_packet AS max_packet, @@sql_mode AS sql_mode, @@character_set_database AS charset, @@collation_database AS collation');
      const [u] = await conn.query('SELECT ROUND(COALESCE(SUM(data_length+index_length),0)/1024/1024,2) AS used_mb FROM information_schema.tables WHERE table_schema = DATABASE()');
      const [t] = await conn.query('SELECT COUNT(*) AS tables FROM information_schema.tables WHERE table_schema = DATABASE()');
      const r = v[0] || {};
      return {
        id, ok: true, ms: Date.now() - t0,
        host: s.host, port: s.port, database: s.database,
        version: r.version, max_packet: Number(r.max_packet || 0),
        sql_mode: r.sql_mode, charset: r.charset, collation: r.collation,
        used_mb: Number(u[0]?.used_mb || 0), tables: Number(t[0]?.tables || 0),
      };
    });
  } catch (e) {
    return { id, ok: false, ms: Date.now() - t0, error: String(e.message || e).slice(0, 200), disabled: isSourceDisabled(id) };
  }
}

export async function testAllSources() {
  const out = [];
  for (const id of listSourceIds()) out.push(await testSource(id));
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2] || 'test';
  if (cmd === 'test') console.log(JSON.stringify(await testAllSources(), null, 2));
  else if (cmd === 'list') {
    for (const id of listSourceIds()) { const s = getSource(id); console.log(`${id}: ${s.host}:${s.port}/${s.database} user=${s.user}`); }
  } else if (cmd === 'health') console.log(JSON.stringify(healthSnapshot(), null, 2));
  else console.log('usage: node mariadb-sources.mjs [test|list|health]');
}
