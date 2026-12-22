import crypto from 'node:crypto';
import { erpRequest } from './erp.mjs';
import { routeStore } from './shard-format.mjs';
import { insertShardRecord, isShardConfigured } from './pool-db.mjs';
import { listSourceIds } from './mariadb-sources.mjs';
import { unifiedPut, unifiedList } from './mariadb-bot.mjs';
import { boundTenant } from './stateless-runtime.mjs';

import { RIG_DOCTYPES } from './rig-doctypes.mjs';
export { RIG_DOCTYPES } from './rig-doctypes.mjs';

async function putDoc(cid, collection, doc, useMariaDb) {
  if (useMariaDb && listSourceIds().length) {
    await unifiedPut(collection, doc, { tenant: cid, mirrorToSupabase: true });
    return;
  }
  const store = routeStore(collection, doc.id);
  const n = Number(store.split('-')[1]);
  if (isShardConfigured(n, cid)) await insertShardRecord(n, cid, 1, collection, doc);
}

export async function syncRigPlatform(cid, link, { useMariaDb = true } = {}) {
  boundTenant(cid);
  const result = { at: new Date().toISOString(), cid, useMariaDb: Boolean(useMariaDb && listSourceIds().length), appInstalled: null, doctypes: {}, total: 0, errors: 0 };
  try { await erpRequest(link, '/api/resource/Rig?limit_page_length=1&fields=%5B%22name%22%5D'); result.appInstalled = true; }
  catch (e) { result.appInstalled = false; result.appError = String(e.message || e).slice(0, 200); }

  for (const dt of RIG_DOCTYPES) {
    let count = 0;
    let error = null;
    try {
      let start = 0;
      for (;;) {
        const fields = encodeURIComponent(JSON.stringify(['*']));
        const res = await erpRequest(link, `/api/resource/${encodeURIComponent(dt.doctype)}?limit_page_length=500&limit_start=${start}&fields=${fields}`);
        const rows = res?.data || [];
        for (const row of rows) {
          const id = String(row.name || row.id || crypto.randomUUID());
          const doc = { ...row, id };
          await putDoc(cid, dt.collection, doc, result.useMariaDb);
          count++;
        }
        if (rows.length < 500) break;
        start += 500;
        if (start > 5000) break;
      }
    } catch (e) {
      error = String(e.message || e).slice(0, 200);
    }
    result.doctypes[dt.doctype] = error ? { count, ok: false, error } : { count, ok: true };
    result.total += count;
    if (error) result.errors++;
  }
  return result;
}

export async function rigStatus(cid) {
  boundTenant(cid);
  const out = { cid, sources: listSourceIds(), doctypes: {}, total: 0 };
  for (const dt of RIG_DOCTYPES) {
    const r = await unifiedList(dt.collection, { tenant: cid, limit: 1 });
    out.doctypes[dt.doctype] = { collection: dt.collection, count: r.total };
    out.total += r.total;
  }
  return out;
}
