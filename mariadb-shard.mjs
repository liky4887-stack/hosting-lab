import { withSource, listSourceIds, isSourceDisabled } from './mariadb-sources.mjs';
import { ensureStageTable, pushSource, stageKey } from './mariadb-bridge.mjs';
import { pickShard } from './mariadb-ring.mjs';
import { boundTenant, statelessRuntime } from './stateless-runtime.mjs';

const THRESHOLD_MB = Number(process.env.MARIADB_SHARD_THRESHOLD_MB || 40);
export { pickShard };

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
      out.push({ source: id, error: String(e.message || e).slice(0, 160), disabled: isSourceDisabled(id) });
    }
  }
  return out;
}

export async function putBatch(tenantOrCollection, collectionOrDocs, maybeDocs) {
  let tenant, collection, docs;
  if (Array.isArray(collectionOrDocs)) {
    tenant = process.env.BRIDGE_TENANT || 'fiaid';
    collection = tenantOrCollection;
    docs = collectionOrDocs;
  } else {
    tenant = tenantOrCollection;
    collection = collectionOrDocs;
    docs = maybeDocs;
  }
  boundTenant(tenant);
  const shards = listSourceIds();
  for (const s of shards) await ensureStageTable(s);

  const sc = stageKey(tenant, collection);
  const grouped = {};
  const errors = [];
  for (const d of docs || []) {
    const id = d && (d.id || d.name);
    if (!id) { errors.push({ error: 'missing id' }); continue; }
    const shard = pickShard(tenant, collection, String(id));
    (grouped[shard] = grouped[shard] || []).push({ id: String(id), doc: d });
  }

  const byShard = {};
  for (const [shard, items] of Object.entries(grouped)) {
    try {
      await withSource(shard, async (conn) => {
        for (const it of items) {
          await conn.query(
            'INSERT INTO stage_docs (collection, id, doc) VALUES (?,?,?) ON DUPLICATE KEY UPDATE doc=VALUES(doc), updated_at=CURRENT_TIMESTAMP',
            [sc, it.id, JSON.stringify(it.doc)]
          );
        }
      });
      byShard[shard] = items.length;
    } catch (e) {
      errors.push({ shard, error: String(e.message || e).slice(0, 160) });
    }
  }
  return { tenant, collection, total: (docs || []).length, byShard, errors };
}

export async function drainAll({ tenant = null, onlyOverThreshold = false } = {}) {
  tenant ??= statelessRuntime()?.tenant ?? null;
  if (tenant) boundTenant(tenant);
  const usage = await shardUsage();
  const results = [];
  for (const u of usage) {
    if (u.error) { results.push({ source: u.source, error: u.error, skipped: true }); continue; }
    if (onlyOverThreshold && u.used_mb < THRESHOLD_MB) {
      results.push({ source: u.source, used_mb: u.used_mb, skipped: true, reason: 'below threshold' });
      continue;
    }
    try { results.push(await pushSource(u.source, { tenant, wipe: true })); }
    catch (e) { results.push({ source: u.source, error: String(e.message || e).slice(0, 160) }); }
  }
  return { usageBefore: usage, results };
}

export async function ingestAndDrain(tenantOrCollection, collectionOrDocs, maybeDocsOrOpts, maybeOpts) {
  let tenant, collection, docs, opts;
  if (Array.isArray(collectionOrDocs)) {
    tenant = process.env.BRIDGE_TENANT || 'fiaid';
    collection = tenantOrCollection;
    docs = collectionOrDocs;
    opts = maybeDocsOrOpts || {};
  } else {
    tenant = tenantOrCollection;
    collection = collectionOrDocs;
    docs = maybeDocsOrOpts;
    opts = maybeOpts || {};
  }
  const { drain = true } = opts;
  const push = await putBatch(tenant, collection, docs);
  let drainRes = null;
  if (drain) {
    const usage = await shardUsage();
    const needDrain = usage.some((u) => !u.error && u.used_mb >= THRESHOLD_MB);
    drainRes = await drainAll({ tenant, onlyOverThreshold: needDrain });
  }
  return { push, drain: drainRes, threshold_mb: THRESHOLD_MB };
}
