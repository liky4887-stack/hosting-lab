import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { DB_STORES, routeStore } from './shard-format.mjs';
import { insertShardRecord, isShardConfigured, loadShardData, readPoolsConfig, buildPgConfig, poolNameForTenant } from './pool-db.mjs';
import { withSource, listSourceIds, loadSources } from './mariadb-sources.mjs';
import { ensureStageTable, stageKey } from './mariadb-bridge.mjs';
import { shardUsage, drainAll } from './mariadb-shard.mjs';
import { pickShard, ringInfo } from './mariadb-ring.mjs';
import { boundTenant, statelessRuntime } from './stateless-runtime.mjs';

const TENANT = process.env.BRIDGE_TENANT || 'fiaid';
const GENERATION = 1;
const INTERVAL_MS = Number(process.env.BRIDGE_BOT_INTERVAL_MS || 30000);

let botTimer = null;
let botRunning = false;
let lastTick = null;

export { pickShard, ringInfo };

function verifyCollection(collection) {
  if (statelessRuntime() && String(collection).toLowerCase() === 'erp_link')
    throw new Error('The deployment binding is not a tenant collection.');
}


export async function unifiedPut(collection, doc, { tenant = TENANT, mirrorToSupabase = true } = {}) {
  boundTenant(tenant);
  verifyCollection(collection);
  const id = doc && (doc.id || doc.name);
  if (!id) throw new Error('doc.id or doc.name required');
  const idStr = String(id);
  const shard = pickShard(tenant, collection, idStr);
  await ensureStageTable(shard);
  const payload = JSON.stringify({ ...doc, id: idStr });
  await withSource(shard, async (conn) => {
    await conn.query(
      'INSERT INTO stage_docs (collection, id, doc) VALUES (?,?,?) ON DUPLICATE KEY UPDATE doc=VALUES(doc), updated_at=CURRENT_TIMESTAMP',
      [stageKey(tenant, collection), idStr, payload]
    );
  });
  let mirrored = false;
  if (mirrorToSupabase) {
    const store = routeStore(collection, idStr);
    const n = Number(store.split('-')[1]);
    if (isShardConfigured(n, tenant)) {
      await insertShardRecord(n, tenant, GENERATION, collection, { ...doc, id: idStr });
      mirrored = true;
    }
  }
  return { id: idStr, collection, tenant, shard, mirrored };
}

export async function unifiedGet(collection, id, { tenant = TENANT } = {}) {
  boundTenant(tenant);
  verifyCollection(collection);
  const idStr = String(id);
  const keys = tenant === TENANT ? [stageKey(tenant, collection), collection] : [stageKey(tenant, collection)];
  for (const shard of listSourceIds()) {
    try {
      const r = await withSource(shard, async (conn) => {
        const [rows] = await conn.query(
          `SELECT doc FROM stage_docs WHERE collection IN (${keys.map(() => '?').join(',')}) AND id=?`,
          [...keys, idStr]
        );
        return rows[0] || null;
      });
      if (r) return { id: idStr, collection, tenant, source: 'shard:' + shard, doc: JSON.parse(r.doc) };
    } catch {}
  }
  for (const store of DB_STORES) {
    const n = Number(store.split('-')[1]);
    if (!isShardConfigured(n, tenant)) continue;
    try {
      const data = await loadShardData(n, tenant, GENERATION);
      const docs = data?.collections?.[collection] || [];
      const found = docs.find((d) => d && (d.id === idStr || d.name === idStr));
      if (found) return { id: idStr, collection, tenant, source: 'supabase:' + store, doc: found };
    } catch {}
  }
  return null;
}

export async function unifiedList(collection, { tenant = TENANT, limit = 200, offset = 0 } = {}) {
  boundTenant(tenant);
  verifyCollection(collection);
  const byId = new Map();
  const keys = tenant === TENANT ? [stageKey(tenant, collection), collection] : [stageKey(tenant, collection)];
  for (const shard of listSourceIds()) {
    try {
      const rows = await withSource(shard, async (conn) => {
        const [r] = await conn.query(
          `SELECT id, doc, updated_at FROM stage_docs WHERE collection IN (${keys.map(() => '?').join(',')})`,
          keys
        );
        return r;
      });
      for (const row of rows) {
        let d; try { d = JSON.parse(row.doc); } catch { continue; }
        byId.set(row.id, { ...d, id: row.id, _source: 'shard:' + shard, _updatedAt: row.updated_at });
      }
    } catch {}
  }
  for (const store of DB_STORES) {
    const n = Number(store.split('-')[1]);
    if (!isShardConfigured(n, tenant)) continue;
    try {
      const data = await loadShardData(n, tenant, GENERATION);
      const docs = data?.collections?.[collection] || [];
      for (const d of docs) {
        if (!d || !d.id) continue;
        const cur = byId.get(d.id);
        if (!cur) byId.set(d.id, { ...d, _source: 'supabase:' + store });
        else {
          const curT = String(cur.updatedAt || cur.modified || '');
          const newT = String(d.updatedAt || d.modified || '');
          if (newT > curT) byId.set(d.id, { ...d, _source: 'supabase:' + store });
        }
      }
    } catch {}
  }
  const rows = Array.from(byId.values());
  rows.sort((a, b) => String(b.updatedAt || b.modified || '').localeCompare(String(a.updatedAt || a.modified || '')));
  return { collection, tenant, total: rows.length, limit, offset, rows: rows.slice(offset, offset + limit) };
}

export async function unifiedDelete(collection, id, { tenant = TENANT } = {}) {
  boundTenant(tenant);
  verifyCollection(collection);
  const idStr = String(id);
  const shard = pickShard(tenant, collection, idStr);
  let deletedShard = 0, deletedSupabase = 0;
  const keys = tenant === TENANT ? [stageKey(tenant, collection), collection] : [stageKey(tenant, collection)];
  try {
    deletedShard = await withSource(shard, async (conn) => {
      const [res] = await conn.query(
        `DELETE FROM stage_docs WHERE collection IN (${keys.map(() => '?').join(',')}) AND id=?`,
        [...keys, idStr]
      );
      return res.affectedRows || 0;
    });
  } catch {}
  const cfg = readPoolsConfig();
  const poolName = poolNameForTenant(tenant);
  const poolCfg = cfg?.pools?.[poolName];
  if (poolCfg) {
    for (const store of DB_STORES) {
      const n = Number(store.split('-')[1]);
      if (!isShardConfigured(n, tenant)) continue;
      const s = poolCfg.stores?.[String(n)];
      if (!s) continue;
      const pool = new pg.Pool(buildPgConfig(s, 1));
      try {
        const r = await pool.query(
          `DELETE FROM store_${n}.records WHERE tenant=$1 AND collection=$2 AND id=$3`,
          [tenant, collection, idStr]
        );
        deletedSupabase += r.rowCount || 0;
      } catch {}
      finally { await pool.end().catch(() => {}); }
    }
  }
  return { id: idStr, collection, tenant, shard, deletedShard, deletedSupabase };
}

export async function unifiedStats() {
  const usage = await shardUsage();
  let totalUsed = 0, totalCap = 0;
  const sources = usage.map((u) => {
    const used = Number(u.used_mb || 0);
    totalUsed += used; totalCap += 50;
    return { source: u.source, used_mb: used, limit_mb: 50, tables: u.tables ?? null, error: u.error || null };
  });
  return { total_used_mb: totalUsed, total_capacity_mb: totalCap, sources };
}

export async function botTick() {
  if (botRunning) return { skipped: 'already running', at: new Date().toISOString() };
  botRunning = true;
  const out = { at: new Date().toISOString(), sources: [], drained: [] };
  try {
    loadSources({ reload: true });
    out.sources = listSourceIds();
    const r = await drainAll({ tenant: statelessRuntime()?.tenant ?? null, onlyOverThreshold: false });
    out.drained = r.results;
    lastTick = out;
    return out;
  } finally {
    botRunning = false;
  }
}

export function startBot() {
  if (botTimer) return { already: true, interval_ms: INTERVAL_MS };
  botTimer = setInterval(() => { botTick().catch((e) => console.error('[bot] tick error:', (e && e.stack) || e)); }, INTERVAL_MS);
  botTimer.unref?.();
  console.log(`[bot] started interval=${INTERVAL_MS}ms sources=${listSourceIds().join(',')}`);
  return { started: true, interval_ms: INTERVAL_MS };
}

export function stopBot() {
  if (!botTimer) return { already: false };
  clearInterval(botTimer);
  botTimer = null;
  return { stopped: true };
}

export function botStatus() {
  return { running: Boolean(botTimer), interval_ms: INTERVAL_MS, sources: listSourceIds(), ring: ringInfo(), lastTick };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2] || 'status';
  if (cmd === 'status') console.log(JSON.stringify(botStatus(), null, 2));
  else if (cmd === 'tick') console.log(JSON.stringify(await botTick(), null, 2));
  else if (cmd === 'ring') console.log(JSON.stringify(ringInfo(), null, 2));
  else if (cmd === 'stats') console.log(JSON.stringify(await unifiedStats(), null, 2));
  else if (cmd === 'start') { startBot(); console.log('bot started; Ctrl+C to stop'); setInterval(() => {}, 1 << 30); }
  else console.log('usage: node mariadb-bot.mjs [status|tick|ring|stats|start]');
}
