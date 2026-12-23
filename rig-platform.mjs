import crypto from 'node:crypto';
import { erpRequest } from './erp.mjs';
import { routeStore } from './shard-format.mjs';
import { insertShardRecord, isShardConfigured } from './pool-db.mjs';
import { listSourceIds } from './mariadb-sources.mjs';
import { unifiedPut, unifiedList } from './mariadb-bot.mjs';

export const RIG_DOCTYPES = [
  { doctype: 'Automation Report', collection: 'rig_automation_report' },
  { doctype: 'Code Class', collection: 'rig_code_class' },
  { doctype: 'Controlled Document', collection: 'rig_controlled_document' },
  { doctype: 'Copilot Proposal', collection: 'rig_copilot_proposal' },
  { doctype: 'Crew Certificate', collection: 'rig_crew_certificate' },
  { doctype: 'Crew Member', collection: 'rig_crew_member' },
  { doctype: 'Daily Report', collection: 'rig_daily_report' },
  // child tables removed: Daily Report Activity, Daily Report Crew (fetched via parent Daily Report)  
  { doctype: 'HSE Incident', collection: 'rig_hse_incident' },
  { doctype: 'IADC Code', collection: 'rig_iadc_code' },
  { doctype: 'Maintenance Rule', collection: 'rig_maintenance_rule' },
  { doctype: 'Rate Tier', collection: 'rig_rate_tier' },
  { doctype: 'Repair Log', collection: 'rig_repair_log' },
  { doctype: 'Rig', collection: 'rig_rig' },
  { doctype: 'Rig Hours Entry', collection: 'rig_rig_hours_entry' },
  { doctype: 'Rig Maintenance Order', collection: 'rig_rig_maintenance_order' },
  { doctype: 'Rig Maintenance Reversal', collection: 'rig_rig_maintenance_reversal' },
  { doctype: 'Rig Meter Reading', collection: 'rig_rig_meter_reading' },
  { doctype: 'Rig Status Change', collection: 'rig_rig_status_change' },
  { doctype: 'Spare Part', collection: 'rig_spare_part' },
  { doctype: 'WITSML Curve Map', collection: 'rig_witsml_curve_map' },
];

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
  const result = { at: new Date().toISOString(), cid, useMariaDb: Boolean(useMariaDb && listSourceIds().length), appInstalled: null, doctypes: {}, total: 0, errors: 0 };
  try { await erpRequest(link, "/api/resource/Rig?limit_page_length=1&fields=%5B%22name%22%5D"); result.appInstalled = true; }
  catch (e) { result.appInstalled = false; result.appError = String(e.message || e).slice(0, 200); }

  const LIMIT = Number(process.env.ERP_SYNC_CONCURRENCY || 4);
  const tasks = RIG_DOCTYPES.map((dt) => async () => {
    let count = 0, error = null;
    try {
      let start = 0;
      for (;;) {
        const fields = encodeURIComponent(JSON.stringify(["*"]));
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
    } catch (e) { error = String(e.message || e).slice(0, 200); }
    result.doctypes[dt.doctype] = error ? { count, ok: false, error } : { count, ok: true };
    result.total += count;
    if (error) result.errors++;
  });

  let idx = 0;
  const runners = Array.from({ length: Math.min(LIMIT, tasks.length) }, async () => {
    while (idx < tasks.length) {
      const i = idx++;
      await tasks[i]();
    }
  });
  await Promise.all(runners);
  return result;
}

export async function rigStatus(cid) {
  const out = { cid, sources: listSourceIds(), doctypes: {}, total: 0 };
  for (const dt of RIG_DOCTYPES) {
    const r = await unifiedList(dt.collection, { tenant: cid, limit: 1 });
    out.doctypes[dt.doctype] = { collection: dt.collection, count: r.total };
    out.total += r.total;
  }
  return out;
}
