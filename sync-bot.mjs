// Scheduled automation: ERP sync -> CSV -> GitHub export, per company.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { getErpLink } from './erp.mjs';
import { syncRigPlatform } from './rig-platform.mjs';
import { buildCompanyCsv, pushCompanyCsvToGitHub } from './company-export.mjs';
import { stateEnabled, stateLoad } from './state-store.mjs';
import { boundTenant, statelessRuntime } from './stateless-runtime.mjs';

const pendingTimers = new Map();
const INTERVAL_MS = Number(process.env.SYNC_BOT_INTERVAL_MS || 60 * 1000);

export function scheduleSync(cid, delayMs = 3000) {
  boundTenant(cid);
  if (pendingTimers.has(cid)) return { coalesced: true, cid };
  const timer = setTimeout(async () => {
    pendingTimers.delete(cid);
    try { await syncOneCompany(cid); }
    catch (e) { console.error(`[syncbot] on-demand ${cid} failed:`, e.message); }
  }, delayMs);
  timer.unref?.();
  pendingTimers.set(cid, { timer });
  return { queued: true, cid, delay_ms: delayMs };
}

let timer = null;

async function loadCompanies() {
  const strict = statelessRuntime();
  if (strict) return strict.registry.companies;
  if (stateEnabled()) {
    const d = await stateLoad('registry');
    return d?.companies || {};
  }
  try {
    const dir = process.env.LAB_DATA_DIR || path.join(process.cwd(), 'data');
    const j = JSON.parse(await fs.readFile(path.join(dir, 'registry.json'), 'utf8'));
    return j?.companies || {};
  } catch { return {}; }
}

export async function syncOneCompany(cid) {
  boundTenant(cid);
  const r = { cid };
  try {
    const link = await getErpLink(cid);
    if (!link) { r.sync = { skipped: 'no erp_link' }; }
    else {
      const s = await syncRigPlatform(cid, link, { useMariaDb: true });
      r.sync = { total: s.total, errors: s.errors, appInstalled: s.appInstalled };
    }
  } catch (e) { r.sync = { error: String(e.message || e).slice(0, 200) }; }

  try {
    const csv = await buildCompanyCsv(cid);
    r.csv = { bytes: Buffer.byteLength(csv, 'utf8'), lines: csv.split('\n').length };
    if (process.env.GITHUB_EXPORT_TOKEN) {
      const res = await pushCompanyCsvToGitHub(cid, csv);
      r.github = res;
      if (res && Array.isArray(res.results)) {
        for (const dest of res.results) {
          console.log(`[syncbot] ${cid} export ${dest.repo}@${dest.branch} -> ${dest.ok ? (dest.skipped || 'ok') : 'ERROR ' + dest.error}`);
        }
      }
    } else {
      r.github = { skipped: 'GITHUB_EXPORT_TOKEN not set' };
    }
  } catch (e) {
    r.csv = r.csv || { error: String(e.message || e).slice(0, 200) };
    r.github = r.github || { error: String(e.message || e).slice(0, 200) };
  }

  const gtag = r.github?.ok ? 'ok' : (r.github?.skipped || (r.github?.results ? `${r.github.results.filter(x => x.ok).length}/${r.github.results.length}` : 'skip'));
  const stag = r.sync?.total !== undefined ? r.sync.total : (r.sync?.skipped || 'err');
  console.log(`[syncbot] ${cid} sync=${stag} github=${gtag}`);
  return r;
}

export async function syncAll() {
  const companies = await loadCompanies();
  const out = { at: new Date().toISOString(), results: [] };
  for (const cid of Object.keys(companies)) {
    out.results.push(await syncOneCompany(cid));
  }
  return out;
}

export function startSyncBot(intervalMs = INTERVAL_MS) {
  if (timer) return { already: true };
  timer = setInterval(() => {
    syncAll().then((out) => {
      const summary = out.results
        .map(r => `${r.cid}[sync=${r.sync?.total ?? r.sync?.skipped ?? 'err'} github=${r.github?.ok ? 'ok' : (r.github?.skipped || 'skip')}]`)
        .join(' ');
      console.log(`[syncbot] ${out.at} ${summary}`);
    }).catch((e) => console.error('[syncbot] error:', e.message));
  }, intervalMs);
  timer.unref?.();
  console.log(`[syncbot] started interval=${intervalMs}ms`);
  return { started: true, interval_ms: intervalMs };
}

export function stopSyncBot() {
  if (!timer) return { already: false };
  clearInterval(timer);
  timer = null;
  return { stopped: true };
}
