import fs from 'node:fs';
import path from 'node:path';
import './env.mjs';
import { DB_STORES } from './shard-format.mjs';
import { readPoolsConfig, writePoolsConfig, reloadPools, testStoreConfig, testRedisUrl, storeUsage, migrateShard, poolNameForTenant } from './pool-db.mjs';
import { stateEnabled, stateLoad, stateSave, resetStatePool } from './state-store.mjs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

function maskHost(url) {
  if (!url) return '';
  try { const u = new URL(url); return u.host; } catch { return String(url).slice(0, 40); }
}

async function readRegistryLocal() {
  if (stateEnabled()) {
    const d = await stateLoad('registry');
    if (d && d.companies) return d;
    return { companies: {} };
  }
  try {
    const p = path.resolve(process.env.LAB_DATA_DIR || 'data', 'registry.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return j && j.companies ? j : { companies: {} };
  } catch { return { companies: {} }; }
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
  const password = f.password ? String(f.password) : (oldCfg?.password || '');
  const db = String(f.db || '').trim() || 'postgres';
  const ssl = String(f.ssl || 'auto').trim();
  if (!host || !user || !password || !Number.isInteger(port) || port <= 0 || port > 65535) throw new Error('بيانات الاتصال غير مكتملة أو المنفذ غير صالح');
  if (requirePassword && !f.password) throw new Error('كلمة مرور الخادم الجديد مطلوبة');
  return { host, port, user, password, db, ssl };
}

export async function gatherInfra(poolName) {
  const cfg = readPoolsConfig();
  const poolCfg = cfg.pools?.[poolName];
  if (!poolCfg) return { ok: false, error: 'pool_not_found', poolName };
  const shards = await Promise.all(DB_STORES.map(async (store, idx) => {
    const n = idx + 1;
    const sconf = poolCfg.stores?.[String(n)] || null;
    if (!sconf) return { store, n, configured: false };
    const [test, usage] = await Promise.all([testStoreConfig(sconf), storeUsage(sconf, n)]);
    return { store, n, configured: true, test, usage, safe: { host: sconf.host, port: Number(sconf.port), user: sconf.user, db: sconf.db || 'postgres', ssl: sconf.ssl || 'auto', hasPassword: Boolean(sconf.password) } };
  }));
  const redisRaw = poolCfg.redis_url || '';
  const [redisTest, shellTest] = await Promise.all([testRedisUrl(redisRaw), testShellUrl(poolCfg.site_url)]);
  const reg = await readRegistryLocal();
  const companies = Object.values(reg.companies || {}).map((c) => ({ id: c.id, name: c.name || c.id, pool: poolNameForTenant(c.id) }));
  const poolCompanies = companies.filter((c) => c.pool === poolName);
  return { ok: true, poolName, shards, redis: { ...redisTest, host: maskHost(redisRaw), hasUrl: Boolean(redisRaw) }, shell: { ...shellTest, site_url: poolCfg.site_url || null }, companies: poolCompanies, cfgBase64: Buffer.from(JSON.stringify(cfg)).toString('base64') };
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

function noticeText(code) {
  if (!code) return '';
  if (code.startsWith('saved_store_')) return 'تم حفظ اتصال store-' + code.slice('saved_store_'.length) + '.';
  if (code.startsWith('replaced_store_')) {
    const m = code.match(/^replaced_store_(\d+)_rows_(\d+)$/);
    if (m) return 'تم ترحيل واستبدال store-' + m[1] + ' بنجاح (' + m[2] + ' سجل).';
    return 'تم الاستبدال بنجاح.';
  }
  if (code === 'redis_saved') return 'تم حفظ إعداد Redis.';
  if (code === 'site_saved') return 'تم حفظ رابط القالب.';
  if (code === 'site_saved_warn') return 'تم حفظ رابط القالب، لكن الفحص لم ينجح — سيُستخدم repo-shell كاحتياط.';
  return code;
}

export function infraBody({ infra, poolName, notice, error }) {
  if (!infra.ok) return '<div class="error">المجمّعة غير موجودة.</div>';
  const shellBadge = infra.shell.ok ? '<span class="badge ok">جاهز</span>' : '<span class="badge warn">احتياط repo-shell</span>';
  const redisBadge = infra.redis.ok ? '<span class="badge ok">متصل</span>' : '<span class="badge err">تعذّر</span>';
  const shardCards = infra.shards.map((s) => {
    const st = !s.configured ? '<span class="badge err">غير مهيأة</span>' : s.test?.ok ? '<span class="badge ok">متصل</span>' : '<span class="badge err">تعذّر</span>';
    const ms = s.test?.ms != null ? s.test.ms + ' ms' : '';
    const usage = s.usage?.ok ? s.usage.rows + ' سجل · ' + s.usage.pretty : '';
    const err = s.test && !s.test.ok ? `<div class="note">${esc((s.test.code ? s.test.code + ' · ' : '') + (s.test.error || ''))}</div>` : '';
    return `<div class="shard-card ${s.test?.ok ? 'ok' : 'err'}">
      <div class="row" style="justify-content:space-between"><strong>${esc(s.store)}</strong>${st}</div>
      <div class="note">${esc(ms)} ${usage ? ' · ' + esc(usage) : ''}</div>
      <div class="note" dir="ltr">${esc(s.safe ? `${s.safe.user}@${s.safe.host}:${s.safe.port}/${s.safe.db}` : 'غير مهيأ')}</div>
      ${err}
      <details class="shard-edit"><summary>تعديل / استبدال</summary>
        <form method="post" action="/infrastructure/store/${s.n}/save">
          <input type="hidden" name="pool" value="${esc(poolName)}">
          ${fieldInputs(s.safe, false)}
          <div class="note" style="margin-top:6px">حفظ فقط لا ينسخ البيانات.</div>
          <div style="margin-top:8px"><button class="btn small" type="submit">حفظ فقط</button></div>
        </form>
        <form method="post" action="/infrastructure/store/${s.n}/replace" style="margin-top:12px;border-top:1px dashed var(--line);padding-top:12px">
          <input type="hidden" name="pool" value="${esc(poolName)}">
          <div class="note" style="margin-bottom:6px">اكتب بيانات الخادم الجديد — سيتم ترحيل store_${s.n}.records وحالة النظام ثم تبديل الاتصال.</div>
          ${fieldInputs(s.safe, true)}
          <div style="margin-top:8px"><button class="btn lime small" type="submit">ترحيل واستبدال</button></div>
        </form>
      </details>
    </div>`;
  }).join('');

  const redisCard = `<div class="shard-card ${infra.redis.ok ? 'ok' : 'err'}">
    <div class="row" style="justify-content:space-between"><strong>Redis (الكاش)</strong>${redisBadge}</div>
    <div class="note" dir="ltr">${esc(infra.redis.host || 'غير مهيأ')} ${infra.redis.ms ? '· ' + infra.redis.ms + ' ms' : ''}</div>
    <div class="note">مفتاح: lab:&lt;cid&gt;:cache:content · TTL 30s</div>
    <details class="shard-edit"><summary>تعديل الاتصال</summary>
      <form method="post" action="/infrastructure/redis/save">
        <input type="hidden" name="pool" value="${esc(poolName)}">
        <label>Redis URL (اتركه فارغاً للإبقاء على الحالي)</label>
        <input name="redis_url" placeholder="redis://user:pass@host:port" dir="ltr">
        <div style="margin-top:8px"><button class="btn small" type="submit">حفظ Redis</button></div>
      </form>
    </details>
  </div>`;

  const siteCard = `<div class="shard-card ${infra.shell.ok ? 'ok' : 'err'}">
    <div class="row" style="justify-content:space-between"><strong>site-host (القالب)</strong>${shellBadge}</div>
    <div class="note" dir="ltr">${esc(infra.shell.site_url || 'repo-shell (www/index.html)')}</div>
    <div class="note">المصدر الفعلي: ${esc(infra.shell.effective || '')} · العلامة: ${infra.shell.marker ? 'موجودة' : 'غير موجودة'}</div>
    <details class="shard-edit"><summary>تعديل رابط القالب</summary>
      <form method="post" action="/infrastructure/site/save">
        <input type="hidden" name="pool" value="${esc(poolName)}">
        <label>Site URL (فارغ = استخدام www/index.html)</label>
        <input name="site_url" value="${esc(infra.shell.site_url || '')}" placeholder="https://shell.example.com" dir="ltr">
        <div style="margin-top:8px"><button class="btn small" type="submit">حفظ القالب</button></div>
      </form>
    </details>
  </div>`;

  return `
  ${error ? `<div class="error">${esc(error)}</div>` : ''}
  ${notice ? `<div class="notice">${esc(noticeText(notice))}</div>` : ''}
  <h1>خريطة الاتصالات</h1>
  <p class="sub">المجمّعة: <strong>${esc(poolName)}</strong> · عدد الشاردات: ${DB_STORES.length} · الشركات في هذه المجمّعة: ${infra.companies.length}</p>

  <div class="card">
    <div class="topo">
      <div class="topo-row">
        <div class="node">الزائر<small>GET /sites/&lt;cid&gt;/</small></div>
        <div class="arrow">←</div>
        <div class="node gateway">البوابة (Botkeep)<small>server.mjs</small></div>
        <div class="arrow">←</div>
        <div class="node ${infra.shell.ok ? 'ok' : 'err'}">site-host<small>${esc(infra.shell.effective || '')}</small></div>
      </div>
      <div class="topo-row">
        <div class="node ${infra.redis.ok ? 'ok' : 'err'}">Redis Cache<small>lab:&lt;cid&gt;:cache:content</small></div>
        <div class="arrow">↑↓</div>
        <div class="node gateway">موزّع الهاش<small>hash(collection:id) % ${DB_STORES.length}</small></div>
      </div>
      <div class="topo-shards">${shardCards}</div>
      <div class="topo-row" style="margin-top:14px">${redisCard}${siteCard}</div>
    </div>
  </div>

  <div class="card" style="margin-top:16px">
    <h2>كيف ترتبط المكونات؟</h2>
    <ul class="note" style="line-height:1.9;padding-right:18px">
      <li>المخازن الخمسة <strong>مستقلة</strong> ولا تتصل ببعضها مباشرة. الربط منطقي عبر البوابة (<code>pool-db.mjs</code> + <code>routeStore</code>).</li>
      <li>عند طلب <code>/sites/&lt;cid&gt;/</code>: البوابة تجلب القالب من <code>site-host</code> (يتطلب <code>&lt;!--LAB_CONTENT--&gt;</code>)، ثم تقرأ المحتوى من Redis؛ عند الـ miss تقرأ من المخازن الخمسة وتكتبه في Redis لمدة 30 ثانية.</li>
      <li>التوزيع: <code>routeStore(collection, id) = hash(collection:id) % ${DB_STORES.length}</code> — كل سجل في مخزن واحد فقط.</li>
      <li>إضافة محتوى جديد: يكتب في المخزن حسب الهاش ثم يُحذف كاش Redis للشركة (<code>lab:&lt;cid&gt;:cache:content</code>).</li>
      <li>APIs: <code>/sites/&lt;cid&gt;/</code> · <code>/companies/&lt;cid&gt;</code> · <code>/infrastructure</code> · <code>/api/infrastructure?pool=lab</code> · <code>/diag/db</code></li>
      <li>الاستبدال: ينسخ <code>store_N.records</code> و<code>lab_state.docs</code> (حالة النظام عند store-1) للخادم الجديد، يتحقق من عدد الصفوف، ثم يبدّل الاتصال في <code>pools.json</code> مع نسخة <code>.bak</code>.</li>
    </ul>
  </div>

  <details class="card" style="margin-top:16px"><summary>نسخة base64 المحدثة لمتغير LAB_POOLS_BOOTSTRAP_B64</summary>
    <p class="note">بعد أي تعديل/استبدال انسخ هذه القيمة وحدّث متغير البيئة في Botkeep ليبقى الإعداد بعد إعادة النشر.</p>
    <textarea readonly rows="5" dir="ltr">${esc(infra.cfgBase64)}</textarea>
  </details>`;
}

export async function infraAction({ action, n, f }) {
  const pool = String(f.pool || 'lab');
  const cfg = readPoolsConfig();
  const base = '/infrastructure?pool=' + encodeURIComponent(pool);
  try {
    if (!cfg.pools?.[pool]) return { location: base + '&err=' + encodeURIComponent('pool_not_found') };
    if (action === 'save_store' || action === 'replace_store') {
      if (!Number.isInteger(n) || n < 1 || n > DB_STORES.length) return { location: base + '&err=' + encodeURIComponent('invalid_shard') };
      if (action === 'save_store') {
        const old = cfg.pools[pool].stores?.[String(n)];
        if (!old) return { location: base + '&err=' + encodeURIComponent('store_not_found') };
        const newCfg = parseStoreForm(f, old, false);
        const t = await testStoreConfig(newCfg);
        if (!t.ok) return { location: base + '&err=' + encodeURIComponent('connect_failed:' + (t.code || t.error || 'unknown')) };
        cfg.pools[pool].stores[String(n)] = newCfg;
        writePoolsConfig(cfg);
        await reloadPools(); await resetStatePool();
        return { location: base + '&notice=saved_store_' + n };
      }
      const newCfg = parseStoreForm(f, null, true);
      const t = await testStoreConfig(newCfg);
      if (!t.ok) return { location: base + '&err=' + encodeURIComponent('connect_failed:' + (t.code || t.error || 'unknown')) };
      const mig = await migrateShard(pool, n, newCfg);
      cfg.pools[pool].stores[String(n)] = newCfg;
      writePoolsConfig(cfg);
      await reloadPools(); await resetStatePool();
      try { const ev = (await stateLoad('pool_events')) || []; ev.unshift({ at: new Date().toISOString(), action: 'replace_store', pool, n, storeRows: mig.storeRows, labStateRows: mig.labStateRows }); await stateSave('pool_events', ev.slice(0, 50)); } catch {}
      return { location: base + '&notice=replaced_store_' + n + '_rows_' + mig.storeRows };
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
    return { location: base + '&err=' + encodeURIComponent(String(e.message || e).slice(0, 100)) };
  }
}
