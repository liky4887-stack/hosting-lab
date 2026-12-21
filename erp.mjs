import { DB_STORES, routeStore } from './shard-format.mjs';
import { isShardConfigured, loadShardData, insertShardRecord } from './pool-db.mjs';

const ERP_LINK_COLLECTION = 'erp_link';

export const SYNC_DOCTYPES = [
  { doctype: 'Company',  collection: 'erp_company',  fields: ['name','company_name','country','default_currency'] },
  { doctype: 'User',     collection: 'erp_user',     fields: ['name','full_name','email','enabled'] },
  { doctype: 'Customer', collection: 'erp_customer', fields: ['name','customer_name','customer_group','territory'] },
  { doctype: 'Supplier', collection: 'erp_supplier', fields: ['name','supplier_name','supplier_group'] },
  { doctype: 'Item',     collection: 'erp_item',     fields: ['name','item_code','item_name','item_group','stock_uom'] },
  { doctype: 'Rig', collection: 'rig_rig', fields: ['name','rig_name','current_status','rig_type','location','is_pilot_rig','modified'] },
  { doctype: 'Daily Report', collection: 'rig_daily_report', fields: ['name','rig','report_date','tour','docstatus','fingerprint','total_daywork','modified'] },
  { doctype: 'Copilot Proposal', collection: 'rig_copilot_proposal', fields: ['name','requester','status','ai_drafted','modified'] },
  { doctype: 'Controlled Document', collection: 'rig_controlled_document', fields: ['name','title','doc_kind','revision','rig','modified'] },
  { doctype: 'Spare Part', collection: 'rig_spare_part', fields: ['name','part_code','part_name','rig','on_hand','reorder_level','modified'] },
  { doctype: 'Maintenance Rule', collection: 'rig_maintenance_rule', fields: ['name','rig','equipment','interval_hours','last_service_date','modified'] },
  { doctype: 'Crew Member', collection: 'rig_crew_member', fields: ['name','person_name','position','rig','status','modified'] },
  { doctype: 'Repair Log', collection: 'rig_repair_log', fields: ['name','rig','equipment','repair_date','downtime_hours','repair_cost','part_code','modified'] }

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
  const res = await fetch(base + path, {
    method: opts.method || 'GET',
    headers,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error(`ERP ${res.status}: ${text.slice(0, 200)}`);
  return data;
}

export async function getErpLink(cid) {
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
  const doc = { id: cid, cid, ...link, updatedAt: new Date().toISOString() };
  const store = routeStore(ERP_LINK_COLLECTION, cid);
  const n = Number(store.split('-')[1]);
  if (!isShardConfigured(n, cid)) throw new Error('لا توجد قاعدة متصلة للشركة');
  await insertShardRecord(n, cid, 1, ERP_LINK_COLLECTION, doc);
  return doc;
}

export async function syncErp(cid, link) {
  const result = { at: new Date().toISOString(), doctypes: {} };
  for (const dt of SYNC_DOCTYPES) {
    try {
      const fields = JSON.stringify(dt.fields);
      const res = await erpRequest(link, `/api/resource/${dt.doctype}?limit_page_length=500&fields=${encodeURIComponent(fields)}`);
      const rows = (res && res.data) || [];
      for (const row of rows) {
        const doc = { id: row.name, ...row, syncedAt: new Date().toISOString() };
        const store = routeStore(dt.collection, doc.id);
        const n = Number(store.split('-')[1]);
        if (!isShardConfigured(n, cid)) continue;
        await insertShardRecord(n, cid, 1, dt.collection, doc);
      }
      result.doctypes[dt.doctype] = { count: rows.length, ok: true };
    } catch (e) {
      result.doctypes[dt.doctype] = { count: 0, ok: false, error: String(e.message || e).slice(0, 160) };
    }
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
