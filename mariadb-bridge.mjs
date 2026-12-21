import { pathToFileURL } from 'node:url';
import { DB_STORES, routeStore } from './shard-format.mjs';
import { insertShardRecord, isShardConfigured, loadShardData } from './pool-db.mjs';
import { withSource, listSourceIds, getSource } from './mariadb-sources.mjs';

const TENANT = process.env.BRIDGE_TENANT || 'fiaid';
const GENERATION = 1;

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

export async function stageCounts(sourceId) {
  try {
    return await withSource(sourceId, async (conn) => {
      const [rows] = await conn.query(
        'SELECT collection, COUNT(*) AS n FROM stage_docs GROUP BY collection ORDER BY collection'
      );
      const total = rows.reduce((s, r) => s + Number(r.n), 0);
      return { source: sourceId, total, collections: rows.map((r) => ({ collection: r.collection, count: Number(r.n) })) };
    });
  } catch (e) {
    return { source: sourceId, total: 0, collections: [], error: String(e.message || e).slice(0, 160) };
  }
}

export async function countSupabaseCollection(collection) {
  let count = 0;
  for (const store of DB_STORES) {
    const n = Number(store.split('-')[1]);
    if (!isShardConfigured(n, TENANT)) continue;
    try {
      const data = await loadShardData(n, TENANT, GENERATION);
      const docs = data?.collections?.[collection] || [];
      count += docs.length;
    } catch {}
  }
  return count;
}

export async function pushSource(sourceId, { wipe = false, dryRun = false, batchSize = 200 } = {}) {
  if (!getSource(sourceId)) throw new Error('unknown source: ' + sourceId);
  await ensureStageTable(sourceId);
  const result = { source: sourceId, pushed: 0, failed: 0, skipped: 0, collections: {}, wiped: false, dryRun };
  let lastCollection = '';
  let lastId = '';
  for (;;) {
    const rows = await withSource(sourceId, async (conn) => {
      const [r] = await conn.query(
        'SELECT collection, id, doc FROM stage_docs WHERE (collection, id) > (?, ?) ORDER BY collection, id LIMIT ?',
        [lastCollection, lastId, batchSize]
      );
      return r;
    });
    if (!rows.length) break;
    for (const row of rows) {
      lastCollection = row.collection;
      lastId = row.id;
      let parsed;
      try { parsed = JSON.parse(row.doc); } catch { result.failed++; continue; }
      const doc = { ...parsed, id: row.id };
      const store = routeStore(row.collection, row.id);
      const n = Number(store.split('-')[1]);
      if (!isShardConfigured(n, TENANT)) { result.skipped++; continue; }
      if (dryRun) {
        result.pushed++;
        result.collections[row.collection] = (result.collections[row.collection] || 0) + 1;
        continue;
      }
      try {
        await insertShardRecord(n, TENANT, GENERATION, row.collection, doc);
        result.pushed++;
        result.collections[row.collection] = (result.collections[row.collection] || 0) + 1;
      } catch {
        result.failed++;
      }
    }
  }
  if (!dryRun && wipe && result.failed === 0 && result.skipped === 0) {
    await withSource(sourceId, async (conn) => {
      await conn.query('TRUNCATE TABLE stage_docs');
      try { await conn.query('OPTIMIZE TABLE stage_docs'); } catch {}
    });
    result.wiped = true;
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
  if (args.includes('--create')) {
    for (const id of (source ? [source] : listSourceIds())) {
      await ensureStageTable(id);
      console.log('stage table ready:', id);
    }
  } else if (args.includes('--counts')) {
    const ids = source ? [source] : listSourceIds();
    const out = [];
    for (const id of ids) out.push(await stageCounts(id));
    console.log(JSON.stringify(out, null, 2));
  } else if (args.includes('--all')) {
    console.log(JSON.stringify(await pushAll({ wipe, dryRun, batchSize }), null, 2));
  } else if (source) {
    console.log(JSON.stringify(await pushSource(source, { wipe, dryRun, batchSize }), null, 2));
  } else {
    console.log('usage: node mariadb-bridge.mjs --create | --counts | --source fb01 [--wipe] [--dry-run] [--batch 200] | --all');
  }
}
