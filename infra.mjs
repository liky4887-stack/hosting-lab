import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import './env.mjs';
import { DB_STORES } from './shard-format.mjs';
import {
  readPoolsConfig, writePoolsConfig, reloadPools, testStoreConfig, testRedisUrl,
  storeUsage, poolNameForTenant, getRedis, buildPgConfig
} from './pool-db.mjs';
import { stateEnabled, stateLoad, stateSave, resetStatePool } from './state-store.mjs';
import { supportStatus, supportRecordHealth, supportRecordBackup, supportHistory } from './support-store.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function maskHost(url) { if (!url) return ''; try { const u = new URL(url); return u.host; } catch { return String(url).slice(0, 40); } }
function guessProvider(host) {
  if (!host) return 'unknown';
  const h = String(host).toLowerCase();
  if (h.includes('bot-hosting.cloud')) return 'Bot-Hosting';
  if (h === '87.106.101.66' || h.includes('silly')) return 'SillyDev';
  if (h.includes('supabase')) return 'Supabase';
  if (h.includes('neon')) return 'Neon';
  if (h.includes('upstash')) return 'Upstash';
  return 'custom';
}
const locks = new Map();
function withPoolLock(poolName, fn) {
  const prev = locks.get(poolName) || Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(poolName, next.catch(() => {}));
  return next;
}
async function readRegistryLocal() {
  if (stateEnabled()) { const d = await stateLoad('registry'); if (d && d.companies) return d; return { companies: {} }; }
  try { const p = path.resolve(process.env.LAB_DATA_DIR || 'data', 'registry.json'); const j = JSON.parse(fs.readFileSync(p, 'utf8')); return j && j.companies ? j : { companies: {} }; } catch { return { companies: {} }; }
}
async function tenantCounts(sconf, n) {
  const pool = new pg.Pool(buildPgConfig(sconf, 1));
  try {
    const reg = await pool.query('SELECT to_regclass($1) AS reg', ['store_' + n + '.records']);
    if (!reg.rows[0] || !reg.rows[0].reg) return [];
    const r = await pool.query('SELECT tenant, count(*)::int AS c FROM store_' + n + '.records GROUP BY tenant ORDER BY c DESC LIMIT 50');
    return r.rows;
  } finally { await pool.end().catch(() => {}); }
}
export async function testShellUrl(url) {
  if (!url) return { ok: false, status: null, marker: false, bytes: 0, effective: 'repo-shell', note: 'site_url غير محدد' };
  const t0 = Date.now();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(5000), headers: { accept: 'text/html' } });
    const txt = await r.text();
    const marker = txt.includes('<!--LAB_CONTENT-->');
    return { ok: r.ok && marker, status: r.status, marker, bytes: txt.length, ms: Date.now() - t0, effective: r.ok && marker ? 'remote' : 'repo-shell' };
  } catch (e) {
    return { ok: false, status: null, marker: false, bytes: 0, ms: Date.now() - t0, effective: 'repo-shell', error: String(e.cause?.code || e.message || e).slice(0, 160) };
  }
}
export function parseStoreForm(f, oldCfg, requirePassword) {
  const host = String(f.host || '').trim();
  const port = Number(f.port);
  const user = String(f.user || '').trim();
  const password = f.password ? String(f.password) : ((oldCfg && oldCfg.password) || '');
  const db = String(f.db || '').trim() || 'postgres';
  const ssl = String(f.ssl || 'auto').trim();
  if (!host || !user || !password || !Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('بيانات الاتصال غير مكتملة أو المنفذ غير صالح');
  if (requirePassword && !f.password) throw new Error('كلمة مرور الخادم الجديد مطلوبة');
  return { host, port, user, password, db, ssl };
}
function fieldInputs(safe, requirePass) {
  return `
    <label>Host</label><input name="host" value="${esc(safe?.host || '')}" placeholder="db.example.com" required>
    <label>Port</label><input name="port" type="number" value="${esc(safe?.port || '')}" placeholder="5432" required>
    <label>User</label><input name="user" value="${esc(safe?.user || '')}" placeholder="postgres" required>
    <label>Password ${requirePass ? '(مطلوبة)' : '(اتركه فارغاً للإبقاء)'}</label>
    <input name="password" type="password" autocomplete="new-password" ${requirePass ? 'required' : ''} placeholder="${requirePass ? 'كلمة مرور الخادم الجديد' : 'بدون تغيير'}">
    <label>Database</label><input name="db" value="${esc(safe?.db || 'postgres')}" placeholder="postgres">
    <label>SSL</label><select name="ssl">
      <option value="auto" ${(!safe?.ssl || safe.ssl === 'auto') ? 'selected' : ''}>auto</option>
      <option value="0" ${safe?.ssl === '0' ? 'selected' : ''}>0 (بدون TLS)</option>
      <option value="1" ${(safe?.ssl === '1' || safe?.ssl === 'true') ? 'selected' : ''}>1 (TLS)</option>
    </select>`;
}
function metaInputs(meta) {
  return `
    <label>المزوّد</label><input name="provider" value="${esc(meta.provider || '')}" placeholder="Bot-Hosting / SillyDev / Neon ...">
    <label>اسم الحساب</label><input name="account" value="${esc(meta.account || '')}" placeholder="مثال: ggyiminuh">
    <label>البريد المستخدم</label><input name="email" value="${esc(meta.email || '')}" placeholder="you@example.com" dir="ltr">
    <label>حد التخزين (MB)</label><input name="limitMb" type="number" value="${esc(meta.limitMb || '')}" placeholder="512">
    <label>ملاحظة</label><input name="note" value="${esc(meta.note || '')}">`;
}

export async function gatherStorages(poolName = 'lab') {
  const cfg = readPoolsConfig();
  const poolCfg = cfg.pools && cfg.pools[poolName];
  if (!poolCfg) return { ok: false, error: 'pool_not_found', poolName };
  const shards = await Promise.all(DB_STORES.map(async (store, idx) => {
    const n = idx + 1;
    const sconf = poolCfg.stores && poolCfg.stores[String(n)];
    if (!sconf) return { store, n, configured: false, meta: {} };
    const meta = sconf.meta || {};
    const [test, usage, tenants] = await Promise.all([
      testStoreConfig(sconf),
      storeUsage(sconf, n),
      tenantCounts(sconf, n).catch(() => [])
    ]);
    return {
      store, n, configured: true, test, usage, tenants, meta,
      provider: meta.provider || guessProvider(sconf.host),
      account: meta.account || '', email: meta.email || '', note: meta.note || '',
      limitMb: Number(meta.limitMb) || 512,
      safe: { host: sconf.host, port: Number(sconf.port), user: sconf.user, db: sconf.db || 'postgres', ssl: sconf.ssl || 'auto' }
    };
  }));
  const redisRaw = poolCfg.redis_url || '';
  const [redisTest, shellTest, supStatus] = await Promise.all([
    testRedisUrl(redisRaw), testShellUrl(poolCfg.site_url), supportStatus().catch(() => ({ configured: false, mode: 'none' }))
  ]);
  let events = [];
  try { events = (await stateLoad('pool_events')) || []; } catch {}
  let history = { health: [], backups: [] };
  try { history = await supportHistory(10); } catch {}
  const reg = await readRegistryLocal();
  const companies = Object.values(reg.companies || {}).map((c) => ({ id: c.id, name: c.name || c.id, pool: poolNameForTenant(c.id) }));
  const poolCompanies = companies.filter((c) => c.pool === poolName);
  const supCfg = (cfg.support && cfg.support.supabase) || null;
  return {
    ok: true, poolName, shards,
    redis: { ok: redisTest.ok, ms: redisTest.ms, error: redisTest.error || null, host: maskHost(redisRaw), hasUrl: Boolean(redisRaw), meta: poolCfg.redis_meta || {} },
    shell: { ...shellTest, site_url: poolCfg.site_url || null, meta: poolCfg.site_meta || {} },
    support: { ...supStatus, hasCfg: Boolean(supCfg), note: (supCfg && supCfg.note) || '' },
    companies: poolCompanies, events, history,
    cfgBase64: Buffer.from(JSON.stringify(cfg)).toString('base64')
  };
}
export const gatherInfra = gatherStorages;
export const infraBody = (o) => storagesBody({ data: o.infra, poolName: o.poolName, notice: o.notice, error: o.error });

async function runShardMigration(poolName, n, newCfg) {
  const cfg = readPoolsConfig();
  const oldCfg = cfg.pools && cfg.pools[poolName] && cfg.pools[poolName].stores && cfg.pools[poolName].stores[String(n)];
  if (!oldCfg) throw new Error('store_not_configured');
  const oldPool = new pg.Pool(buildPgConfig(oldCfg, 2));
  const newPool = new pg.Pool(buildPgConfig(newCfg, 2));
  const t0 = Date.now();
  try {
    await newPool.query('CREATE SCHEMA IF NOT EXISTS store_' + n + '; CREATE TABLE IF NOT EXISTS store_' + n + '.records (tenant text NOT NULL, generation integer NOT NULL, collection text NOT NULL, id text NOT NULL, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (tenant, generation, collection, id));');
    await newPool.query('CREATE SCHEMA IF NOT EXISTS lab_state; CREATE TABLE IF NOT EXISTS lab_state.docs (id text PRIMARY KEY, data jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());');
    const startAt = new Date(Date.now() - 1000).toISOString();
    let oldRows = [];
    const regOld = await oldPool.query('SELECT to_regclass($1) AS reg', ['store_' + n + '.records']);
    if (regOld.rows[0] && regOld.rows[0].reg) {
      const r = await oldPool.query('SELECT tenant, generation, collection, id, data, updated_at FROM store_' + n + '.records ORDER BY tenant, generation, collection, id');
      oldRows = r.rows;
    }
    let stateRows = [];
    const regSt = await oldPool.query("SELECT to_regclass('lab_state.docs') AS reg");
    if (regSt.rows[0] && regSt.rows[0].reg) {
      const r = await oldPool.query('SELECT id, data, updated_at FROM lab_state.docs ORDER BY id');
      stateRows = r.rows;
    }
    const upsertBatch = async (client, rows) => {
      const B = 100;
      for (let i = 0; i < rows.length; i += B) {
        const batch = rows.slice(i, i + B);
        const vals = []; const params = []; let p = 1;
        for (const row of batch) {
          vals.push('($' + (p++) + ', $' + (p++) + ', $' + (p++) + ', $' + (p++) + ', $' + (p++) + '::jsonb, $' + (p++) + ')');
          params.push(row.tenant, row.generation, row.collection, row.id, JSON.stringify(row.data), row.updated_at);
        }
        await client.query('INSERT INTO store_' + n + '.records (tenant, generation, collection, id, data, updated_at) VALUES ' + vals.join(',') + ' ON CONFLICT (tenant, generation, collection, id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at', params);
      }
    };
    const client = await newPool.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM store_' + n + '.records');
      await upsertBatch(client, oldRows);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
    await new Promise((r) => setTimeout(r, 250));
    let deltaRows = [];
    if (regOld.rows[0] && regOld.rows[0].reg) {
      const dr = await oldPool.query('SELECT tenant, generation, collection, id, data, updated_at FROM store_' + n + '.records WHERE updated_at >= $1 ORDER BY tenant, generation, collection, id', [startAt]);
      deltaRows = dr.rows;
    }
    const client2 = await newPool.connect();
    try {
      await client2.query('BEGIN');
      await upsertBatch(client2, deltaRows);
      await client2.query('DELETE FROM lab_state.docs');
      for (const row of stateRows) {
        await client2.query('INSERT INTO lab_state.docs (id, data, updated_at) VALUES ($1,$2::jsonb,$3) ON CONFLICT (id) DO UPDATE SET data=EXCLUDED.data, updated_at=EXCLUDED.updated_at', [row.id, JSON.stringify(row.data), row.updated_at]);
      }
      const cOld = await oldPool.query('SELECT count(*)::int AS c FROM store_' + n + '.records');
      const cNew = await client2.query('SELECT count(*)::int AS c FROM store_' + n + '.records');
      if (cNew.rows[0].c !== cOld.rows[0].c) throw new Error('row count mismatch after delta: old=' + cOld.rows[0].c + ' new=' + cNew.rows[0].c);
      await client2.query('COMMIT');
      return { ok: true, storeRows: cNew.rows[0].c, labStateRows: stateRows.length, deltaRows: deltaRows.length, ms: Date.now() - t0 };
    } catch (e) { await client2.query('ROLLBACK').catch(() => {}); throw e; } finally { client2.release(); }
  } finally {
    await oldPool.end().catch(() => {});
    await newPool.end().catch(() => {});
  }
}

export async function infraAction({ action, n, f }) {
  const pool = String(f.pool || 'lab');
  const cfg = readPoolsConfig();
  const base = '/storages?pool=' + encodeURIComponent(pool);
  try {
    if (!cfg.pools || !cfg.pools[pool]) return { location: base + '&err=' + encodeURIComponent('pool_not_found') };
    if (action === 'save_meta') {
      const kind = String(f.kind || '');
      const meta = {};
      if (f.provider !== undefined) meta.provider = String(f.provider).trim();
      meta.account = String(f.account || '').trim();
      meta.email = String(f.email || '').trim();
      meta.note = String(f.note || '').trim();
      if (f.limitMb) meta.limitMb = Number(f.limitMb) || undefined;
      if (kind.startsWith('store:')) {
        const nn = Number(kind.split(':')[1]);
        const s = cfg.pools[pool].stores && cfg.pools[pool].stores[String(nn)];
        if (!s) return { location: base + '&err=' + encodeURIComponent('store_not_found') };
        s.meta = { ...(s.meta || {}), ...meta };
        writePoolsConfig(cfg);
        return { location: base + '&notice=saved_meta_store_' + nn };
      }
      if (kind === 'redis') { cfg.pools[pool].redis_meta = { ...(cfg.pools[pool].redis_meta || {}), ...meta }; writePoolsConfig(cfg); return { location: base + '&notice=saved_meta_redis' }; }
      if (kind === 'site') { cfg.pools[pool].site_meta = { ...(cfg.pools[pool].site_meta || {}), ...meta }; writePoolsConfig(cfg); return { location: base + '&notice=saved_meta_site' }; }
      return { location: base + '&err=' + encodeURIComponent('unknown_meta_kind') };
    }
    if (action === 'save_support') {
      const url = String(f.url || '').trim();
      const anon = String(f.anon_key || '').trim();
      const dbUrl = String(f.db_url || '').trim();
      const note = String(f.note || '').trim();
      const cur = (cfg.support && cfg.support.supabase) || {};
      const next = { ...cur };
      if (url) next.url = url;
      if (anon) next.anon_key = anon;
      if (dbUrl) next.db_url = dbUrl;
      if ('note' in f) next.note = note;
      if (!next.url) return { location: base + '&err=' + encodeURIComponent('support_url_required') };
      cfg.support = { ...(cfg.support || {}), supabase: next };
      writePoolsConfig(cfg);
      const st = await supportStatus().catch(() => ({ ok: false }));
      return { location: base + '&notice=' + (st.ok ? 'support_saved' : 'support_saved_warn') };
    }
    if (action === 'save_store' || action === 'replace_store') {
      if (!Number.isInteger(n) || n < 1 || n > DB_STORES.length) return { location: base + '&err=' + encodeURIComponent('invalid_shard') };
      const old = cfg.pools[pool].stores && cfg.pools[pool].stores[String(n)];
      if (!old) return { location: base + '&err=' + encodeURIComponent('store_not_found') };
      if (action === 'save_store') {
        const newCfg = parseStoreForm(f, old, false);
        const t = await testStoreConfig(newCfg);
        if (!t.ok) return { location: base + '&err=' + encodeURIComponent('connect_failed:' + (t.code || t.error || 'unknown')) };
        cfg.pools[pool].stores[String(n)] = { ...newCfg, meta: old.meta || {} };
        writePoolsConfig(cfg);
        await reloadPools(); await resetStatePool();
        return { location: base + '&notice=saved_store_' + n };
      }
      const newCfg = parseStoreForm(f, null, true);
      const t = await testStoreConfig(newCfg);
      if (!t.ok) return { location: base + '&err=' + encodeURIComponent('connect_failed:' + (t.code || t.error || 'unknown')) };
      return await withPoolLock(pool, async () => {
        const cfg2 = readPoolsConfig();
        const old2 = cfg2.pools[pool].stores[String(n)];
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        try {
          const bdir = path.join(process.env.LAB_DATA_DIR || 'data', 'backups');
          fs.mkdirSync(bdir, { recursive: true });
          const mask = (c) => c ? { host: c.host, port: c.port, user: c.user, db: c.db, ssl: c.ssl, hasPassword: Boolean(c.password) } : null;
          fs.writeFileSync(path.join(bdir, 'shard-' + n + '-' + ts + '.json'), JSON.stringify({ pool, shard: n, at: ts, from: mask(old2), to: mask(newCfg) }, null, 2));
        } catch {}
        const mig = await runShardMigration(pool, n, newCfg);
        await supportRecordBackup({ pool, shard: n, fromHost: old2.host, toHost: newCfg.host, rows: mig.storeRows, ms: mig.ms, note: 'delta=' + mig.deltaRows }).catch(() => {});
        cfg2.pools[pool].stores[String(n)] = { ...newCfg, meta: old2.meta || newCfg.meta };
        writePoolsConfig(cfg2);
        await reloadPools(); await resetStatePool();
        try {
          const reg = await readRegistryLocal();
          for (const cid of Object.keys(reg.companies || {})) {
            if (poolNameForTenant(cid) !== pool) continue;
            try { const r = await getRedis(cid); await r.del('lab:' + cid + ':cache:content'); } catch {}
          }
        } catch {}
        try {
          const ev = (await stateLoad('pool_events')) || [];
          ev.unshift({ at: new Date().toISOString(), action: 'replace_store', pool, n, storeRows: mig.storeRows, labStateRows: mig.labStateRows, delta: mig.deltaRows, ms: mig.ms, from: old2.host, to: newCfg.host });
          await stateSave('pool_events', ev.slice(0, 60));
        } catch {}
        await supportRecordHealth({ pool, shard: n, ok: true, ms: mig.ms, rows: mig.storeRows, detail: 'replaced; delta=' + mig.deltaRows }).catch(() => {});
        return { location: base + '&notice=replaced_store_' + n + '_rows_' + mig.storeRows };
      });
    }
    if (action === 'save_redis') {
      const raw = String(f.redis_url || '').trim();
      const newUrl = raw || cfg.pools[pool].redis_url || '';
      if (!newUrl) return { location: base + '&err=' + encodeURIComponent('redis_missing') };
      const t = await testRedisUrl(newUrl);
      if (!t.ok) return { location: base + '&err=' + encodeURIComponent('redis_failed:' + (t.error || 'unknown')) };
      cfg.pools[pool].redis_url = newUrl;
      writePoolsConfig(cfg); await reloadPools(); await resetStatePool();
      return { location: base + '&notice=redis_saved' };
    }
    if (action === 'save_site') {
      const siteUrl = String(f.site_url || '').trim();
      if (siteUrl && !/^https?:\/\//i.test(siteUrl)) return { location: base + '&err=' + encodeURIComponent('site_url_invalid') };
      cfg.pools[pool].site_url = siteUrl || null;
      writePoolsConfig(cfg); await reloadPools(); await resetStatePool();
      const t = siteUrl ? await testShellUrl(siteUrl) : { ok: false };
      return { location: base + '&notice=' + (siteUrl && !t.ok ? 'site_saved_warn' : 'site_saved') };
    }
    return { location: base + '&err=' + encodeURIComponent('unknown_action') };
  } catch (e) {
    console.error('infraAction error:', e.message);
    return { location: base + '&err=' + encodeURIComponent(String(e.message || e).slice(0, 110)) };
  }
}

function noticeText(code) {
  if (!code) return '';
  if (code.startsWith('saved_store_')) return 'تم حفظ اتصال store-' + code.slice('saved_store_'.length) + '.';
  if (code.startsWith('replaced_store_')) {
    const m = code.match(/^replaced_store_(\d+)_rows_(\d+)$/);
    if (m) return 'تم ترحيل واستبدال store-' + m[1] + ' بنجاح (' + m[2] + ' سجل) والموقع مستمر بالعمل.';
    return 'تم الاستبدال بنجاح.';
  }
  if (code.startsWith('saved_meta_store_')) return 'تم حفظ بيانات الحساب لـ store-' + code.slice('saved_meta_store_'.length) + '.';
  if (code === 'saved_meta_redis') return 'تم حفظ بيانات حساب Redis.';
  if (code === 'saved_meta_site') return 'تم حفظ بيانات حساب القالب.';
  if (code === 'redis_saved') return 'تم حفظ إعداد Redis.';
  if (code === 'site_saved') return 'تم حفظ رابط القالب.';
  if (code === 'site_saved_warn') return 'تم حفظ رابط القالب، لكن الفحص لم ينجح — سيُستخدم repo-shell كاحتياط.';
  if (code === 'support_saved') return 'تم حفظ إعداد Supabase والاتصال ناجح.';
  if (code === 'support_saved_warn') return 'تم حفظ إعداد Supabase، لكن الفحص لم ينجح بعد.';
  return code;
}

export function storagesBody({ data, poolName, notice, error }) {
  if (!data || !data.ok) return '<div class="error">المجمّعة غير موجودة.</div>';
  const sup = data.support || {};
  const supBadge = !sup.configured ? '<span class="badge warn">غير مهيأة</span>' : sup.ok ? '<span class="badge ok">متصل</span>' : '<span class="badge err">تعذّر</span>';
  const supMode = sup.mode === 'db' ? 'Postgres (Session Pooler 5432)' : sup.mode === 'rest' ? 'REST (anon key)' : '—';

  const shardMini = data.shards.map((s) => {
    const ok = s.configured && s.test && s.test.ok;
    return `<span class="mini"><span class="dot ${ok ? '' : 'err'}"></span>${esc(s.store)}${s.test && s.test.ms != null ? ' · ' + s.test.ms + 'ms' : ''}</span>`;
  }).join(' ');

  const storeCards = data.shards.map((s) => {
    const stBadge = !s.configured ? '<span class="badge err">غير مهيأة</span>' : (s.test && s.test.ok) ? '<span class="badge ok">متصل</span>' : '<span class="badge err">تعذّر</span>';
    const ms = s.test && s.test.ms != null ? s.test.ms + ' ms' : '';
    const bytes = s.usage && s.usage.ok ? s.usage.bytes : 0;
    const limitBytes = (s.limitMb || 512) * 1048576;
    const pct = Math.min(100, Math.round((bytes / limitBytes) * 100));
    const barCls = pct >= 90 ? 'err' : pct >= 75 ? 'warn' : '';
    const usageLine = s.usage && s.usage.ok ? (s.usage.rows + ' سجل · ' + s.usage.pretty) : '';
    const errLine = s.test && !s.test.ok ? '<div class="note">' + esc((s.test.code ? s.test.code + ' · ' : '') + (s.test.error || '')) + '</div>' : '';
    const tenants = (s.tenants || []).map((t) => esc(t.tenant) + ': ' + t.c).join(' · ') || '—';
    return `<div class="shard-card ${s.test && s.test.ok ? 'ok' : 'err'}" id="store-${s.n}">
      <div class="row" style="justify-content:space-between"><strong>${esc(s.store)}</strong>${stBadge}</div>
      <div class="note">الشارد ${s.n} من ${DB_STORES.length} · التوزيع: hash % ${DB_STORES.length} = ${s.n - 1}</div>
      <div class="note">المزوّد: <strong>${esc(s.provider)}</strong>${s.account ? ' · الحساب: ' + esc(s.account) : ''}${s.email ? ' · البريد: ' + esc(s.email) : ''}</div>
      <div class="note" dir="ltr">${esc(s.safe ? (s.safe.user + '@' + s.safe.host + ':' + s.safe.port + '/' + s.safe.db + ' (ssl=' + s.safe.ssl + ')') : 'غير مهيأ')}</div>
      <div class="note">${esc(ms)} ${usageLine ? '· ' + esc(usageLine) : ''}</div>
      <div class="bar ${barCls}"><i style="width:${pct}%"></i></div>
      <div class="note">${pct}% من ${s.limitMb} MB · الشركات: ${tenants}</div>
      ${errLine}
      <details class="shard-edit"><summary>بيانات الحساب (المزوّد/البريد)</summary>
        <form method="post" action="/storages/meta">
          <input type="hidden" name="pool" value="${esc(poolName)}">
          <input type="hidden" name="kind" value="store:${s.n}">
          ${metaInputs({ ...s.meta, provider: s.provider })}
          <div style="margin-top:8px"><button class="btn small" type="submit">حفظ البيانات</button></div>
        </form>
      </details>
      <details class="shard-edit"><summary>حفظ الاتصال فقط</summary>
        <form method="post" action="/infrastructure/store/${s.n}/save">
          <input type="hidden" name="pool" value="${esc(poolName)}">
          ${fieldInputs(s.safe, false)}
          <div class="note" style="margin-top:6px">لا ينسخ البيانات — لنفس القاعدة فقط.</div>
          <div style="margin-top:8px"><button class="btn small" type="submit">حفظ فقط</button></div>
        </form>
      </details>
      <details class="shard-edit"><summary>ترحيل واستبدال (بدون فقدان بيانات)</summary>
        <form method="post" action="/infrastructure/store/${s.n}/replace">
          <input type="hidden" name="pool" value="${esc(poolName)}">
          <div class="note" style="margin-bottom:6px">اكتب بيانات الخادم الجديد. يُنسخ store_${s.n}.records${s.n === 1 ? ' + حالة النظام (lab_state)' : ''} مع تمريرة delta، يُتحقق من العدد، ثم يُبدّل الاتصال والموقع يكمل بدون توقف.</div>
          ${fieldInputs(s.safe, true)}
          <div style="margin-top:8px"><button class="btn lime small" type="submit">ترحيل واستبدال</button></div>
        </form>
      </details>
    </div>`;
  }).join('');

  const redisCard = `<div class="shard-card ${data.redis.ok ? 'ok' : 'err'}">
    <div class="row" style="justify-content:space-between"><strong>Redis (الكاش)</strong>${data.redis.ok ? '<span class="badge ok">متصل</span>' : '<span class="badge err">تعذّر</span>'}</div>
    <div class="note">المزوّد: ${esc(data.redis.meta.provider || '')}${data.redis.meta.account ? ' · الحساب: ' + esc(data.redis.meta.account) : ''}${data.redis.meta.email ? ' · البريد: ' + esc(data.redis.meta.email) : ''}</div>
    <div class="note" dir="ltr">${esc(data.redis.host || 'غير مهيأ')}${data.redis.ms ? ' · ' + data.redis.ms + ' ms' : ''}</div>
    <div class="note">مفتاح: lab:&lt;cid&gt;:cache:content · TTL 30s · يُحذف تلقائياً بعد الاستبدال</div>
    <details class="shard-edit"><summary>بيانات الحساب</summary>
      <form method="post" action="/storages/meta">
        <input type="hidden" name="pool" value="${esc(poolName)}">
        <input type="hidden" name="kind" value="redis">
        ${metaInputs(data.redis.meta || {})}
        <div style="margin-top:8px"><button class="btn small" type="submit">حفظ البيانات</button></div>
      </form>
    </details>
    <details class="shard-edit"><summary>تعديل الاتصال</summary>
      <form method="post" action="/infrastructure/redis/save">
        <input type="hidden" name="pool" value="${esc(poolName)}">
        <label>Redis URL (اتركه فارغاً للإبقاء)</label>
        <input name="redis_url" placeholder="redis://user:pass@host:port" dir="ltr">
        <div style="margin-top:8px"><button class="btn small" type="submit">حفظ Redis</button></div>
      </form>
    </details>
  </div>`;

  const siteCard = `<div class="shard-card ${data.shell.ok ? 'ok' : 'err'}">
    <div class="row" style="justify-content:space-between"><strong>site-host (القالب)</strong>${data.shell.ok ? '<span class="badge ok">جاهز</span>' : '<span class="badge warn">احتياط repo-shell</span>'}</div>
    <div class="note">المزوّد: ${esc(data.shell.meta.provider || '')}${data.shell.meta.account ? ' · الحساب: ' + esc(data.shell.meta.account) : ''}${data.shell.meta.email ? ' · البريد: ' + esc(data.shell.meta.email) : ''}</div>
    <div class="note" dir="ltr">${esc(data.shell.site_url || 'repo-shell (www/index.html)')}</div>
    <div class="note">المصدر الفعلي: ${esc(data.shell.effective || '')} · العلامة: ${data.shell.marker ? 'موجودة' : 'غير موجودة'}</div>
    <details class="shard-edit"><summary>بيانات الحساب</summary>
      <form method="post" action="/storages/meta">
        <input type="hidden" name="pool" value="${esc(poolName)}">
        <input type="hidden" name="kind" value="site">
        ${metaInputs(data.shell.meta || {})}
        <div style="margin-top:8px"><button class="btn small" type="submit">حفظ البيانات</button></div>
      </form>
    </details>
    <details class="shard-edit"><summary>تعديل رابط القالب</summary>
      <form method="post" action="/infrastructure/site/save">
        <input type="hidden" name="pool" value="${esc(poolName)}">
        <label>Site URL (فارغ = استخدام www/index.html)</label>
        <input name="site_url" value="${esc(data.shell.site_url || '')}" placeholder="https://shell.example.com" dir="ltr">
        <div style="margin-top:8px"><button class="btn small" type="submit">حفظ القالب</button></div>
      </form>
    </details>
  </div>`;

  const supCard = `<div class="shard-card ${sup.ok ? 'ok' : (sup.configured ? 'err' : '')}">
    <div class="row" style="justify-content:space-between"><strong>طبقة الدعم · Supabase</strong>${supBadge}</div>
    <div class="note" dir="ltr">${esc(sup.host || 'غير مهيأة')} · ${esc(supMode)}${sup.ms ? ' · ' + sup.ms + ' ms' : ''}</div>
    <div class="note">آخر إيقاظ (keepalive): ${esc(sup.lastPing || '—')} · الجدولة: كل 12 ساعة تلقائياً</div>
    <div class="note">تخزّن: shard_health · backup_catalog · keepalive · alias_state — ولا تخزّن كلمات المرور.</div>
    ${sup.error ? '<div class="note">' + esc(sup.error) + '</div>' : ''}
    <details class="shard-edit"><summary>إعداد الاتصال (Supabase)</summary>
      <form method="post" action="/storages/support">
        <input type="hidden" name="pool" value="${esc(poolName)}">
        <label>Project URL</label><input name="url" placeholder="https://xxx.supabase.co" dir="ltr">
        <label>Anon key (اختياري — للـ REST keepalive)</label><input name="anon_key" type="password" placeholder="اتركه فارغاً للإبقاء" dir="ltr">
        <label>DB URL (Session Pooler :5432)</label><input name="db_url" type="password" placeholder="postgresql://postgres.xxx:pass@aws-0-region.pooler.supabase.com:5432/postgres" dir="ltr">
        <label>ملاحظة</label><input name="note" value="${esc(sup.note || '')}">
        <div class="note" style="margin-top:6px">عند وضع DB URL تُنشأ جداول lab_support تلقائياً. ملف SQL اليدوي: <code>supabase-support.sql</code>.</div>
        <div style="margin-top:8px"><button class="btn lime small" type="submit">حفظ Supabase</button></div>
      </form>
    </details>
  </div>`;

  const eventsRows = (data.events || []).slice(0, 12).map((e) => `<tr><td class="note" dir="ltr">${esc(e.at || '')}</td><td>${esc(e.action || '')}</td><td>${esc(e.pool || '')} #${esc(e.n ?? '')}</td><td>${esc(e.storeRows ?? '')} سجل${e.delta ? ' (delta ' + esc(e.delta) + ')' : ''}</td><td class="note" dir="ltr">${esc((e.from || '') + ' → ' + (e.to || ''))}</td></tr>`).join('');
  const backupsRows = ((data.history && data.history.backups) || []).map((b) => `<tr><td class="note" dir="ltr">${esc(b.created_at || '')}</td><td>${esc(b.pool || '')} #${esc(b.shard)}</td><td>${esc(b.rows ?? '')}</td><td class="note" dir="ltr">${esc((b.from_host || '') + ' → ' + (b.to_host || ''))}</td></tr>`).join('');

  return `
  ${error ? '<div class="error">' + esc(error) + '</div>' : ''}
  ${notice ? '<div class="notice">' + esc(noticeText(notice)) + '</div>' : ''}
  <h1>المخازن والاتصالات</h1>
  <p class="sub">المجمّعة: <strong>${esc(poolName)}</strong> · عدد الشاردات: ${DB_STORES.length} · الشركات: ${data.companies.length} · <a href="/storages?pool=${encodeURIComponent(poolName)}">إعادة الفحص</a></p>

  <div class="card">
    <div class="topo">
      <div class="topo-row">
        <div class="node">الزائر<small>GET /sites/&lt;cid&gt;/</small></div>
        <div class="arrow">←</div>
        <div class="node gateway">البوابة (Botkeep)<small>server.mjs · hash % ${DB_STORES.length}</small></div>
        <div class="arrow">←</div>
        <div class="node ${data.shell.ok ? 'ok' : 'err'}">site-host<small>${esc(data.shell.effective || '')}</small></div>
      </div>
      <div class="topo-row">
        <div class="node ${data.redis.ok ? 'ok' : 'err'}">Redis Cache<small>lab:&lt;cid&gt;:cache:content · TTL 30s</small></div>
        <div class="arrow">↑↓</div>
        <div class="node gateway">موزّع الهاش<small>hash(collection:id) % ${DB_STORES.length}</small></div>
        <div class="arrow">↑↓</div>
        <div class="node ${sup.ok ? 'ok' : (sup.configured ? 'err' : '')}">Supabase Support<small>health · backups · keepalive</small></div>
      </div>
      <div class="topo-row" style="margin-top:6px">${shardMini}</div>
      <div class="note" style="text-align:center;margin-top:8px">المخازن الخمسة مستقلة ولا تتصل ببعضها مباشرة — الربط منطقي عبر الموزّع. كل سجل يذهب لمخزن واحد حسب الـ hash.</div>
    </div>
  </div>

  <h2 style="margin:22px 0 10px">طبقة الدعم</h2>
  <div class="topo-shards">${supCard}</div>

  <h2 style="margin:22px 0 10px">المخازن (5 PostgreSQL)</h2>
  <div class="topo-shards">${storeCards}</div>

  <h2 style="margin:22px 0 10px">الكاش والقالب</h2>
  <div class="topo-shards">${redisCard}${siteCard}</div>

  <div class="card" style="margin-top:20px">
    <h2>سجل عمليات الاستبدال</h2>
    ${eventsRows ? '<table class="svc"><tbody>' + eventsRows + '</tbody></table>' : '<div class="empty">لا توجد عمليات استبدال بعد.</div>'}
    <h2 style="margin-top:18px">فهرس النسخ في Supabase</h2>
    ${backupsRows ? '<table class="svc"><tbody>' + backupsRows + '</tbody></table>' : '<div class="empty">لا توجد سجلات في backup_catalog (أو Supabase غير مهيأ للـ DB).</div>'}
  </div>

  <div class="card" style="margin-top:16px">
    <h2>كيف يستمر الموقع أثناء الاستبدال؟</h2>
    <ol class="note" style="line-height:1.9;padding-right:18px">
      <li>أثناء النسخ: القراءة والكتابة تعمل على المخزن القديم (لا تغيير في pools.json بعد).</li>
      <li>يُنسخ store_N.records + lab_state (عند store-1) ثم تمريرة delta للسجلات الجديدة.</li>
      <li>يُتحقق من تطابق عدد السجلات؛ أي اختلاف = تراجع كامل وعدم تبديل.</li>
      <li>تُكتب pools.json ذرّياً (.tmp ثم rename مع .bak) وتُفتح اتصالات جديدة؛ القديمة تُغلق بعد 8 ثوانٍ (draining).</li>
      <li>يُحذف كاش Redis لكل شركات المجمّعة، فيُعاد بناء التجميع من الشاردات الخمسة في الطلب التالي.</li>
      <li>الموقع العام <code>/sites/&lt;cid&gt;/</code> لم يتغير رابطه؛ نفس الشركة ونفس المحتوى يعمل مباشرة.</li>
    </ol>
  </div>

  <details class="card" style="margin-top:16px"><summary>نسخة base64 المحدثة لمتغير LAB_POOLS_BOOTSTRAP_B64</summary>
    <p class="note">بعد أي تعديل/استبدال/إعداد Supabase انسخ القيمة التالية وحدّث متغير البيئة في Botkeep لتبقى بعد إعادة النشر.</p>
    <textarea readonly rows="5" dir="ltr">${esc(data.cfgBase64)}</textarea>
  </details>`;
}
