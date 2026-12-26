import { pathToFileURL } from 'node:url';
import { DB_STORES, routeStore } from './shard-format.mjs';
import { insertShardRecord, isShardConfigured, loadShardData, readShardRecord } from './pool-db.mjs';
import { withSource, listSourceIds, getSource } from './mariadb-sources.mjs';

const TENANT = process.env.BRIDGE_TENANT || 'fiaid';
const GENERATION = 1;

export function stageKey(tenant, collection) {
  return String(tenant || TENANT) + ':' + String(collection);
}

const stageEnsured = new Set();
export async function ensureStageTable(sourceId) {
  if (stageEnsured.has(sourceId)) return;
  try {
    await withSource(sourceId, async (conn) => {
      const [rows] = await conn.query("SHOW TABLES LIKE 'stage_docs'");
      if (rows && rows.length > 0) return;
      await conn.query(
        'CREATE TABLE IF NOT EXISTS stage_docs (' +
        'collection VARCHAR(191) NOT NULL, id VARCHAR(191) NOT NULL, doc LONGTEXT NOT NULL, ' +
        'created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, ' +
        'updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, ' +
        'PRIMARY KEY (collection, id), KEY idx_updated_at (updated_at)' +
        ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
      );
    });
    stageEnsured.add(sourceId);
  } catch (e) {
    stageEnsured.delete(sourceId);
    throw e;
  }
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

function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort()
    .map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  return JSON.stringify(v);
}

export async function pushSource(sourceId, { tenant = null, wipe = false, dryRun = false, batchSize = 200 } = {}) {
  if (!getSource(sourceId)) throw new Error('unknown source: ' + sourceId);
  await ensureStageTable(sourceId);
  const result = { source: sourceId, pushed: 0, failed: 0, skipped: 0, collections: {}, tenants: {}, wiped: false, deleted: 0, dryRun };
  try {
    const [[cnt]] = await withSource(sourceId, async (conn) => {
      const params = tenant ? [tenant + ':%'] : [];
      return conn.query('SELECT COUNT(*) AS n FROM stage_docs' + (tenant ? ' WHERE collection LIKE ?' : ''), params);
    });
    if (Number(cnt && cnt.n) === 0) {
      result.empty = true;
      return result;
    }
  } catch {}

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
      try {
        await insertShardRecord(n, rowTenant, GENERATION, realCollection, doc);
        const { id, ...expected } = doc;
        const saved = await readShardRecord(n, rowTenant, GENERATION, realCollection, id);
        if (saved === null || canon(saved) !== canon(expected)) { result.failed++; continue; }
        // Delete only this verified row, and only if nobody changed it meanwhile.
        if (wipe) {
          const del = 'DELETE FROM stage_docs WHERE collection=? AND id=? AND BINARY doc=BINARY ?';
          const [res] = await withSource(sourceId, (c) => c.query(del, [row.collection, row.id, row.doc]));
          result.deleted += res.affectedRows || 0;
        }
        result.pushed++;
        result.collections[realCollection] = (result.collections[realCollection] || 0) + 1;
        result.tenants[rowTenant] = (result.tenants[rowTenant] || 0) + 1;
      } catch { result.failed++; }
    }
  }
  result.wiped = !dryRun && wipe && result.failed === 0 && result.skipped === 0;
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
