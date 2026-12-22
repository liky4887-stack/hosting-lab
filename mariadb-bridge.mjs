import { pathToFileURL } from 'node:url';
import { DB_STORES, routeStore } from './shard-format.mjs';
import { insertShardRecord, isShardConfigured, loadShardData } from './pool-db.mjs';
import { withSource, listSourceIds, getSource } from './mariadb-sources.mjs';
import { boundTenant, statelessRuntime } from './stateless-runtime.mjs';
import { transferStageRow, removeExactStagedPayload } from './stage-row-transfer.mjs';

const TENANT = process.env.BRIDGE_TENANT || 'fiaid';
const GENERATION = 1;

export function stageKey(tenant, collection) {
  return String(tenant || TENANT) + ':' + String(collection);
}

export async function ensureStageTable(sourceId) {
  return withSource(sourceId, async (conn) => {
    await conn.query(`
      CREATE TABLE IF NOT EXISTS stage_docs (
        collection VARCHAR(191) NOT NULL,
        id VARCHAR(191) NOT NULL,
        doc LONGTEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (collection, id),
        KEY idx_updated_at (updated_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  });
}

export async function stageCounts(sourceId, { tenant = null } = {}) {
  try {
    return await withSource(sourceId, async (conn) => {
      let sql = 'SELECT collection, COUNT(*) AS n FROM stage_docs';
      const params = [];
      if (tenant) { sql += ' WHERE collection LIKE ?'; params.push(tenant + ':%'); }
      sql += ' GROUP BY collection ORDER BY collection';
      const [rows] = await conn.query(sql, params);
      const total = rows.reduce((s, r) => s + Number(r.n), 0);
      const collections = rows.map((r) => {
        const name = String(r.collection);
        const idx = name.indexOf(':');
        return { collection: idx > 0 ? name.slice(idx + 1) : name, tenant: idx > 0 ? name.slice(0, idx) : TENANT, count: Number(r.n) };
      });
      return { source: sourceId, total, collections };
    });
  } catch (e) {
    return { source: sourceId, total: 0, collections: [], error: String(e.message || e).slice(0, 160) };
  }
}

export async function countSupabaseCollection(collection, tenant = TENANT) {
  let count = 0;
  for (const store of DB_STORES) {
    const n = Number(store.split('-')[1]);
    if (!isShardConfigured(n, tenant)) continue;
    try {
      const data = await loadShardData(n, tenant, GENERATION);
      const docs = data?.collections?.[collection] || [];
      count += docs.length;
    } catch {}
  }
  return count;
}

export async function pushSource(sourceId, { tenant = null, wipe = false, dryRun = false, batchSize = 200 } = {}) {
  tenant ??= statelessRuntime()?.tenant ?? null;
  if (tenant) boundTenant(tenant);
  if (!getSource(sourceId)) throw new Error('unknown source: ' + sourceId);
  await ensureStageTable(sourceId);
  const result = { source: sourceId, pushed: 0, failed: 0, skipped: 0, collections: {}, tenants: {}, wiped: false, dryRun,
    purged: 0, retainedChanged: 0, cleanupFailed: 0 };

  const whereTenant = tenant ? ' AND collection LIKE ?' : '';
  const tenantParam = tenant ? [tenant + ':%'] : [];
  let lastCollection = '';
  let lastId = '';

  for (;;) {
    const rows = await withSource(sourceId, async (conn) => {
      const [r] = await conn.query(
        `SELECT collection, id, doc FROM stage_docs WHERE (collection, id) > (?, ?)${whereTenant} ORDER BY collection, id LIMIT ?`,
        [lastCollection, lastId, ...tenantParam, batchSize]
      );
      return r;
    });
    if (!rows.length) break;
    for (const row of rows) {
      lastCollection = row.collection;
      lastId = row.id;
      let parsed;
      try { parsed = JSON.parse(row.doc); } catch { result.failed++; continue; }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) { result.failed++; continue; }
      let rowTenant = TENANT;
      let realCollection = row.collection;
      const idx = String(row.collection).indexOf(':');
      if (idx > 0) { rowTenant = String(row.collection).slice(0, idx); realCollection = String(row.collection).slice(idx + 1); }
      const doc = { ...parsed, id: row.id };
      const store = routeStore(realCollection, row.id);
      const n = Number(store.split('-')[1]);
      if (!isShardConfigured(n, rowTenant)) { result.skipped++; continue; }
      if (dryRun) {
        result.pushed++;
        result.collections[realCollection] = (result.collections[realCollection] || 0) + 1;
        result.tenants[rowTenant] = (result.tenants[rowTenant] || 0) + 1;
        continue;
      }
      const outcome = await transferStageRow(row, {
        copy: () => insertShardRecord(n, rowTenant, GENERATION, realCollection, doc, { verify: wipe }),
        removeIfUnchanged: (collection, id, originalDoc) => withSource(sourceId,
          conn => removeExactStagedPayload(conn, collection, id, originalDoc)),
        purge: wipe,
        dryRun,
      });
      if (!outcome.copied) { result.failed++; continue; }
      result.pushed++;
      result.collections[realCollection] = (result.collections[realCollection] || 0) + 1;
      result.tenants[rowTenant] = (result.tenants[rowTenant] || 0) + 1;
      if (outcome.cleanup === 'deleted') result.purged++;
      if (outcome.cleanup === 'changed_or_already_removed') result.retainedChanged++;
      if (outcome.cleanup === 'failed') result.cleanupFailed++;
    }
  }
  return result;
}

export async function pushAll(opts = {}) {
  const results = [];
  for (const id of listSourceIds()) results.push(await pushSource(id, opts));
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const wipe = args.includes('--wipe');
  const dryRun = args.includes('--dry-run');
  let batchSize = 200;
  const bIdx = args.indexOf('--batch');
  if (bIdx >= 0 && args[bIdx + 1]) batchSize = Math.max(1, Number(args[bIdx + 1]));
  const sIdx = args.indexOf('--source');
  const source = sIdx >= 0 ? args[sIdx + 1] : null;
  const tIdx = args.indexOf('--tenant');
  const tenant = tIdx >= 0 ? args[tIdx + 1] : null;
  if (args.includes('--create')) {
    for (const id of (source ? [source] : listSourceIds())) { await ensureStageTable(id); console.log('stage table ready:', id); }
  } else if (args.includes('--counts')) {
    const ids = source ? [source] : listSourceIds();
    const out = [];
    for (const id of ids) out.push(await stageCounts(id, { tenant }));
    console.log(JSON.stringify(out, null, 2));
  } else if (args.includes('--all')) {
    console.log(JSON.stringify(await pushAll({ tenant, wipe, dryRun, batchSize }), null, 2));
  } else if (source) {
    console.log(JSON.stringify(await pushSource(source, { tenant, wipe, dryRun, batchSize }), null, 2));
  } else {
    console.log('usage: node mariadb-bridge.mjs --create | --counts | --source fb01 [--tenant fiaid] [--wipe] [--dry-run] | --all');
  }
}
