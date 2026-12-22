import { boundTenant, statelessRuntime } from './stateless-runtime.mjs';
import { DB_STORES, routeStore } from './shard-format.mjs';
import { isShardConfigured, loadShardData, insertShardRecord } from './pool-db.mjs';

const ERP_LINK_COLLECTION = 'erp_link';

export const SYNC_DOCTYPES = [
  { doctype: 'Company',  collection: 'erp_company',  fields: ['name','company_name','country','default_currency'] },
  { doctype: 'User',     collection: 'erp_user',     fields: ['name','full_name','email','enabled'] },
  { doctype: 'Customer', collection: 'erp_customer', fields: ['name','customer_name','customer_group','territory'] },
  { doctype: 'Supplier', collection: 'erp_supplier', fields: ['name','supplier_name','supplier_group'] },
  { doctype: 'Item',     collection: 'erp_item',     fields: ['name','item_code','item_name','item_group','stock_uom'] }
];

export function daysLeft(trialEndDate) {
  if (!trialEndDate) return null;
  const end = new Date(String(trialEndDate).slice(0, 10) + 'T23:59:59Z');
  if (isNaN(end.getTime())) return null;
  return Math.ceil((end.getTime() - Date.now()) / 86400000);
}

export function trialState(days) {
  if (days === null) return { key: 'unknown', label: 'غير محددة' };
  if (days < 0)  return { key: 'expired', label: 'منتهية' };
  if (days <= 3) return { key: 'red',   label: 'تنتهي قريباً' };
  if (days <= 7) return { key: 'amber', label: 'قريبة الانتهاء' };
  return { key: 'green', label: 'نشطة' };
}

export async function erpRequest(link, path, opts = {}) {
  const base = String(link.site_url || '').replace(/\/+$/, '');
  if (!base) throw new Error('site_url غير محدد');
  const headers = {
    accept: 'application/json',
    authorization: `token ${link.api_key}:${link.api_secret}`,
    ...(opts.headers || {}),
  };
  const strict = statelessRuntime();
  if (strict && (base !== strict.erp.site_url || !path.startsWith('/api/'))) throw new Error('ERP route not available in this deployment.');
  const res = await fetch(base + path, {
    ...(strict ? { redirect: 'error' } : {}),
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error(strict ? `ERP ${res.status}` : `ERP ${res.status}: ${text.slice(0, 200)}`);
  return data;
}

export async function getErpLink(cid) {
  boundTenant(cid);
  const strict = statelessRuntime();
  if (strict) return strict.erp;
  for (const store of DB_STORES) {
    const n = Number(store.split('-')[1]);
    if (!isShardConfigured(n, cid)) continue;
    try {
      const data = await loadShardData(n, cid, 1);
      const docs = (data && data.collections && data.collections[ERP_LINK_COLLECTION]) || [];
      const found = docs.find((d) => d && (d.cid === cid || d.id === cid));
      if (found) return found;
    } catch {}
  }
  return null;
}

export async function saveErpLink(cid, link) {
  if (statelessRuntime()) throw new Error('Stateless ERP binding is read-only.');
  const doc = { id: cid, cid, ...link, updatedAt: new Date().toISOString() };
  const store = routeStore(ERP_LINK_COLLECTION, cid);
  const n = Number(store.split('-')[1]);
  if (!isShardConfigured(n, cid)) throw new Error('لا توجد قاعدة متصلة للشركة');
  await insertShardRecord(n, cid, 1, ERP_LINK_COLLECTION, doc);
  return doc;
}

export async function syncErp(cid, link, opts = {}) {
  const result = { at: new Date().toISOString(), doctypes: {}, total: 0 };
  for (const dt of SYNC_DOCTYPES) {
    let count = 0;
    let error = null;
    try {
      let start = 0;
      for (;;) {
        const fields = JSON.stringify(dt.fields);
        const res = await erpRequest(link, `/api/resource/${encodeURIComponent(dt.doctype)}?limit_page_length=500&limit_start=${start}&fields=${encodeURIComponent(fields)}`);
        const rows = (res && res.data) || [];
        for (const row of rows) {
          const doc = { id: row.name, ...row, syncedAt: new Date().toISOString() };
          if (opts.useMariaDb) {
            const { unifiedPut } = await import('./mariadb-bot.mjs');
            await unifiedPut(dt.collection, doc, { tenant: cid, mirrorToSupabase: true });
          } else {
            const store = routeStore(dt.collection, doc.id);
            const n = Number(store.split('-')[1]);
            if (isShardConfigured(n, cid)) await insertShardRecord(n, cid, 1, dt.collection, doc);
          }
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
  }
  return result;
}

export async function countSynced(cid) {
  const out = {};
  for (const dt of SYNC_DOCTYPES) {
    let count = 0;
    for (const store of DB_STORES) {
      const n = Number(store.split('-')[1]);
      if (!isShardConfigured(n, cid)) continue;
      try {
        const data = await loadShardData(n, cid, 1);
        const docs = (data && data.collections && data.collections[dt.collection]) || [];
        count += docs.length;
      } catch {}
    }
    out[dt.doctype] = count;
  }
  return out;
}
