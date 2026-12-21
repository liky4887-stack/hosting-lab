import { withSource, listSourceIds } from './mariadb-sources.mjs';
import { ensureStageTable, pushSource } from './mariadb-bridge.mjs';

const THRESHOLD_MB = Number(process.env.MARIADB_SHARD_THRESHOLD_MB || 40); // 80% of 50MB

export { pickShard } from './mariadb-ring.mjs';

export async function shardUsage() {
  const out = [];
  for (const id of listSourceIds()) {
    try {
      const r = await withSource(id, async (conn) => {
        const [rows] = await conn.query(
          'SELECT ROUND(COALESCE(SUM(data_length+index_length),0)/1024/1024,2) AS used_mb, COUNT(*) AS tables FROM information_schema.tables WHERE table_schema = DATABASE()'
        );
        return rows[0] || {};
      });
      out.push({ source: id, used_mb: Number(r.used_mb || 0), tables: Number(r.tables || 0) });
    } catch (e) {
      out.push({ source: id, error: String(e.message || e).slice(0, 160) });
    }
  }
  return out;
}

export async function putBatch(collection, docs) {
  const shards = listSourceIds();
  for (const s of shards) await ensureStageTable(s);

  const grouped = {};
  const errors = [];
  for (const d of docs || []) {
    const id = d && (d.id || d.name);
    if (!id) { errors.push({ error: 'missing id' }); continue; }
    const shard = pickShard(collection, String(id));
    (grouped[shard] = grouped[shard] || []).push({ id: String(id), doc: d });
  }

  const byShard = {};
  for (const [shard, items] of Object.entries(grouped)) {
    try {
      await withSource(shard, async (conn) => {
        for (const it of items) {
          await conn.query(
            'INSERT INTO stage_docs (collection, id, doc) VALUES (?,?,?) ON DUPLICATE KEY UPDATE doc=VALUES(doc), updated_at=CURRENT_TIMESTAMP',
            [collection, it.id, JSON.stringify(it.doc)]
          );
        }
      });
      byShard[shard] = items.length;
    } catch (e) {
      errors.push({ shard, error: String(e.message || e).slice(0, 160) });
    }
  }
  return { collection, total: (docs || []).length, byShard, errors };
}

export async function drainAll({ onlyOverThreshold = false } = {}) {
  const usage = await shardUsage();
  const results = [];
  for (const u of usage) {
    if (u.error) { results.push({ source: u.source, error: u.error, skipped: true }); continue; }
    if (onlyOverThreshold && u.used_mb < THRESHOLD_MB) {
      results.push({ source: u.source, used_mb: u.used_mb, skipped: true, reason: 'below threshold' });
      continue;
    }
    try {
      const r = await pushSource(u.source, { wipe: true });
      results.push(r);
    } catch (e) {
      results.push({ source: u.source, error: String(e.message || e).slice(0, 160) });
    }
  }
  return { usageBefore: usage, results };
}

export async function ingestAndDrain(collection, docs, { drain = true } = {}) {
  const push = await putBatch(collection, docs);
  let drainRes = null;
  if (drain) {
    const usage = await shardUsage();
    const needDrain = usage.some((u) => !u.error && u.used_mb >= THRESHOLD_MB);
    if (needDrain) drainRes = await drainAll({ onlyOverThreshold: true });
    else drainRes = await drainAll({ onlyOverThreshold: false });
  }
  return { push, drain: drainRes, threshold_mb: THRESHOLD_MB };
}
