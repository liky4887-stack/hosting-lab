const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

export const UI_CSS = `
:root{--bg:#f5f2ea;--card:#ffffff;--line:#e7e1d6;--ink:#141619;--muted:#6b7280;--lime:#d7f24c;--dark:#141619;--ok:#256d1b;--err:#9b1c1c;--warn:#8a5a12}
*{box-sizing:border-box}html,body{margin:0;padding:0}
body{font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;background:var(--bg);color:var(--ink);direction:rtl}
a{color:inherit;text-decoration:none}
.wrap{max-width:1180px;margin:0 auto;padding:22px 18px 80px}
.topbar{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:8px 0 22px}
.brand{display:flex;align-items:center;gap:11px;font-weight:800;font-size:18px}
.brand .mark{width:38px;height:38px;border-radius:12px;background:var(--lime);color:#141619;display:grid;place-items:center;font-weight:900;font-size:16px;box-shadow:0 4px 14px rgba(215,242,76,.45)}
.brand small{display:block;color:var(--muted);font-weight:500;font-size:11.5px;margin-top:1px}
.nav{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.badge{display:inline-flex;align-items:center;gap:5px;padding:4px 10px;border-radius:999px;background:#efebe1;font-size:11.5px;color:#3a3f46;font-weight:600}
.badge.ok{background:var(--lime);color:#141619}
.badge.warn{background:#ffecd1;color:var(--warn)}
.badge.err{background:#ffe4e4;color:var(--err)}
h1{font-size:28px;margin:0 0 6px;letter-spacing:-.4px}
h2{font-size:17px;margin:0 0 12px}
.sub{color:var(--muted);margin:0 0 20px;font-size:13.5px}
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px 20px;box-shadow:0 1px 2px rgba(20,22,25,.03)}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:16px}
.grid3{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:14px}
.stat{background:#fff;border:1px solid var(--line);border-radius:16px;padding:16px 18px}
.stat .k{font-size:12px;color:var(--muted);margin-bottom:6px}
.stat .v{font-size:26px;font-weight:800;letter-spacing:-.5px}
.stat .d{font-size:11.5px;color:var(--muted);margin-top:4px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:0;cursor:pointer;font:inherit;font-weight:700;padding:10px 15px;border-radius:12px;background:var(--dark);color:#fff;transition:transform .08s ease,opacity .15s}
.btn:hover{opacity:.92}.btn:active{transform:scale(.98)}
.btn.alt{background:#efebe1;color:var(--ink)}
.btn.lime{background:var(--lime);color:#141619}
.btn.small{padding:7px 11px;font-size:12px;border-radius:10px}
.btn.ghost{background:transparent;border:1px solid var(--line);color:var(--ink)}
input,select,textarea{width:100%;font:inherit;padding:10px 12px;border:1px solid var(--line);border-radius:11px;background:#fbf9f4;color:var(--ink)}
textarea{min-height:86px;resize:vertical}
label{display:block;font-size:11.5px;color:var(--muted);margin:9px 0 4px;font-weight:600}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.spacer{flex:1}
.notice{background:#edf9dc;border:1px solid #cfe6a8;color:#1d4d12;padding:11px 14px;border-radius:12px;font-size:13px;margin-bottom:14px}
.error{background:#ffe9e9;border:1px solid #f3c9c9;color:#7f1d1d;padding:11px 14px;border-radius:12px;font-size:13px;margin-bottom:14px}
.note{font-size:11.5px;color:var(--muted)}
.co-card{background:#fff;border:1px solid var(--line);border-radius:18px;padding:18px;display:flex;flex-direction:column;gap:12px;transition:box-shadow .15s ease}
.co-card:hover{box-shadow:0 8px 26px rgba(20,22,25,.06)}
.co-head{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
.co-name{font-size:18px;font-weight:800;margin:0}
.co-id{font-size:12px;color:var(--muted);direction:ltr}
.meter-row{display:flex;gap:6px;align-items:center;flex-wrap:wrap}
.pill{display:inline-flex;align-items:center;gap:5px;font-size:11px;padding:4px 8px;border-radius:999px;background:#f2efe6;color:#444;font-weight:600;direction:ltr}
.pill.ok{background:#e9f8ce;color:#1d4d12}
.pill.off{background:#f7e8e8;color:#8a1c1c}
.dot{width:8px;height:8px;border-radius:50%;background:#b7d96b;display:inline-block}
.dot.err{background:#f87171}.dot.warn{background:#f59e0b}
.topo{display:grid;gap:16px}
.topo-row{display:flex;gap:10px;align-items:center;justify-content:center;flex-wrap:wrap}
.node{padding:12px 14px;border-radius:14px;border:1px solid var(--line);background:#fff;min-width:170px;text-align:center;font-size:13px;position:relative}
.node strong{display:block;margin-bottom:2px}
.node small{display:block;color:var(--muted);font-size:10.5px;direction:ltr;word-break:break-all}
.node.ok{border-color:#b7d96b;background:#f9fdee}
.node.err{border-color:#f3c9c9;background:#fff6f6}
.node.gateway{background:var(--dark);color:#fff;border-color:var(--dark)}
.node.gateway small{color:#c6ccd6}
.conn{display:flex;flex-direction:column;align-items:center;gap:2px;color:#9aa0a6}
.conn .line{width:2px;height:22px;background:repeating-linear-gradient(180deg,#c7ccd3 0 5px,transparent 5px 9px)}
.conn .arrow{font-size:15px}
.shard-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:12px}
.shard{border:1px solid var(--line);border-radius:15px;padding:14px;background:#fff}
.shard.ok{border-color:#cfe6a8}.shard.err{border-color:#f3c9c9}
.bar{height:7px;background:#efece4;border-radius:99px;overflow:hidden;margin:8px 0 4px}
.bar>i{display:block;height:100%;background:var(--lime)}
.bar.warn>i{background:#f59e0b}.bar.err>i{background:#f87171}
details.edit{margin-top:10px;border-top:1px dashed var(--line);padding-top:9px}
details.edit summary{cursor:pointer;font-size:12.5px;font-weight:700}
table.svc{width:100%;border-collapse:collapse}
table.svc td,table.svc th{padding:10px 8px;border-bottom:1px solid var(--line);text-align:right;font-size:12.5px}
table.svc tr:last-child td{border-bottom:0}
.doc{padding:12px 14px;border:1px solid var(--line);border-radius:13px;margin-bottom:9px;background:#fbf9f4}
.doc h3{margin:0 0 4px;font-size:14.5px}.doc p{margin:0;color:#3a3f46;font-size:12.5px}
.empty{color:var(--muted);font-size:12.5px;padding:8px 0}
.loginbox{max-width:420px;margin:8vh auto}
@media(max-width:640px){.wrap{padding:16px 12px 60px}.node{min-width:140px;flex:1}}
`;

export function page({ title, user, body }) {
  const nav = user
    ? `<div class="nav"><a class="btn ghost small" href="/">الرئيسية</a><a class="btn ghost small" href="/storages?pool=lab">مخازن المختبر</a><span class="badge">${user.role === 'owner' ? 'المالك' : 'شركة: ' + esc(user.tenant)}</span><form method="post" action="/session/logout" style="display:inline"><button class="btn alt small" type="submit">خروج</button></form></div>`
    : '';
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — مختبر الاستضافة</title><style>${UI_CSS}</style></head><body><div class="wrap"><header class="topbar"><div class="brand"><div class="mark">H</div><div>مختبر الاستضافة<small>Hosting Control Plane</small></div></div>${nav}</header>${body}</div></body></html>`;
}

export function loginPage(error) {
  return page({
    title: 'الدخول', user: null,
    body: `<div class="loginbox"><h1>الدخول إلى المختبر</h1><p class="sub">أدخل مفتاح الحساب للوصول إلى لوحة التحكم.</p><div class="card">${error ? `<div class="error">${esc(error)}</div>` : ''}<form method="post" action="/session/login"><label for="key">مفتاح الدخول</label><input id="key" name="key" type="password" autocomplete="off" required><div style="margin-top:14px"><button class="btn lime" type="submit">دخول</button></div></form></div></div>`
  });
}

// عقدة في الرسم
function node({ title, sub, state = '', addr = '', port = '' }) {
  const cls = state === 'ok' ? 'ok' : state === 'err' ? 'err' : state === 'gateway' ? 'gateway' : '';
  return `<div class="node ${cls}"><strong>${esc(title)}</strong>${addr ? `<small>${esc(addr)}${port ? ':' + esc(port) : ''}</small>` : ''}${sub ? `<small>${esc(sub)}</small>` : ''}</div>`;
}
function arrow(vertical = false) {
  return vertical
    ? `<div class="conn"><span class="arrow">↕</span><span class="line"></span></div>`
    : `<div class="conn"><span class="line"></span><span class="arrow">←</span></div>`;
}

export function topologyDiagram({ cid, shards = [], redis = {}, shell = {}, compact = false }) {
  const sNodes = shards.map((s) => {
    const ok = s.configured && s.ok;
    return node({
      title: s.store,
      addr: s.host || '—',
      port: s.port || '',
      sub: ok ? `${s.ms ?? 0} ms · ${s.rows ?? 0} سجل` : 'غير متصل',
      state: ok ? 'ok' : (s.configured ? 'err' : '')
    });
  }).join('');
  return `<div class="topo">
    <div class="topo-row">
      ${node({ title: 'الزائر', sub: `/sites/${cid}/` })}
      ${arrow()}
      ${node({ title: 'البوابة', sub: `hash % ${shards.length || 5}`, state: 'gateway' })}
      ${arrow()}
      ${node({ title: 'site-host (القالب)', addr: shell.host || 'repo-shell', port: shell.port || '', sub: shell.ok ? 'جاهز' : 'احتياط', state: shell.ok ? 'ok' : (shell.configured ? 'err' : '') })}
    </div>
    <div class="topo-row">
      ${node({ title: 'Redis Cache', addr: redis.host || '—', port: redis.port || '', sub: redis.ok ? `${redis.ms ?? 0} ms` : 'غير متصل', state: redis.ok ? 'ok' : (redis.configured ? 'err' : '') })}
      ${arrow(true)}
      ${node({ title: 'موزّع الهاش', sub: `hash(collection:id) % ${shards.length || 5}`, state: 'gateway' })}
      ${arrow(true)}
      ${node({ title: 'حالة النظام', sub: cid ? 'مستقلة لكل شركة' : 'lab' })}
    </div>
    ${compact ? '' : `<div class="topo-row" style="margin-top:4px">${arrow(true)}</div><div class="shard-grid">${sNodes}</div>`}
  </div>`;
}

export function dashboardPage({ companies, labSummary, notice, error }) {
  const totalCompanies = companies.length;
  const totalConnected = companies.reduce((n, c) => n + (c.connectedCount || 0), 0);
  const totalNodes = companies.reduce((n, c) => n + (c.totalCount || 7), 0);
  const cards = companies.length ? companies.map((c) => `
    <div class="co-card">
      <div class="co-head">
        <div><h3 class="co-name">${esc(c.name || c.id)}</h3><div class="co-id">${esc(c.id)}</div></div>
        <span class="badge ${c.connectedCount === c.totalCount ? 'ok' : (c.connectedCount > 0 ? 'warn' : '')}">${c.connectedCount}/${c.totalCount} متصل</span>
      </div>
      <div class="meter-row">
        ${(c.pills || []).map((p) => `<span class="pill ${p.ok ? 'ok' : 'off'}">${esc(p.label)}</span>`).join('')}
      </div>
      <div class="note">${c.connectedCount === 0 ? 'لم تُضف أي عناوين بعد — الشركة فارغة تماماً.' : 'اضغط للتحكم باتصالات الشركة وعرض الخريطة الحية.'}</div>
      <div class="row"><a class="btn small" href="/companies/${encodeURIComponent(c.id)}">مساحة الشركة</a>${c.connectedCount > 0 ? `<a class="btn ghost small" href="/sites/${encodeURIComponent(c.id)}/" target="_blank">فتح الموقع</a>` : ''}</div>
    </div>`).join('') : '<div class="empty">لا توجد شركات بعد. أضف شركتك الأولى من النموذج.</div>';

  return `
  ${error ? `<div class="error">${esc(error)}</div>` : ''}
  ${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
  <div class="row" style="justify-content:space-between;align-items:flex-end">
    <div><h1>لوحة التحكم</h1><p class="sub">إدارة الشركات المستقلة واتصالات كل منها (5 قواعد PostgreSQL + Redis + قالب الموقع).</p></div>
    <a class="btn ghost small" href="/storages?pool=lab">مخازن المختبر (Lab)</a>
  </div>
  <div class="grid3" style="margin-bottom:20px">
    <div class="stat"><div class="k">الشركات</div><div class="v">${totalCompanies}</div><div class="d">كل شركة معزولة بمجمّعتها الخاصة</div></div>
    <div class="stat"><div class="k">الاتصالات النشطة</div><div class="v">${totalConnected} / ${totalNodes}</div><div class="d">قواعد + Redis + قالب</div></div>
    <div class="stat"><div class="k">مخازن المختبر (Lab)</div><div class="v">${labSummary?.connected ?? 0} / ${labSummary?.total ?? 7}</div><div class="d">${labSummary?.ok ? 'المجمّعة جاهزة' : 'تحتاج فحص'}</div></div>
  </div>

  <div class="card" style="margin-bottom:20px">
    <h2>إضافة شركة جديدة</h2>
    <form method="post" action="/companies">
      <div class="row" style="align-items:flex-end;gap:12px">
        <div style="flex:1;min-width:150px"><label>المعرّف (لاتيني)</label><input name="id" placeholder="acme" pattern="[a-z][a-z0-9-]{1,30}" required></div>
        <div style="flex:2;min-width:190px"><label>اسم الشركة</label><input name="name" placeholder="شركة أكمي" required></div>
        <div style="flex:2;min-width:190px"><label>عنوان الموقع</label><input name="siteTitle" placeholder="موقع أكمي"></div>
        <div style="flex:2;min-width:230px"><label>نوع التخزين</label>
          <select name="storage">
            <option value="supabase" selected>افتراضي — 5 مخازن Supabase + Redis + الموقع</option>
            <option value="mariadb">MariaDB Sharding (fb01..fb04) + Supabase</option>
          </select>
        </div>
        <div><button class="btn lime" type="submit">إنشاء شركة</button></div>
      </div>
      <div class="note" style="margin-top:8px">تُنشأ الشركة فارغة تماماً (0 اتصالات) — لن تتصل بأي قاعدة حتى تضيف العناوين داخل مساحة الشركة.</div>
    </form>
  </div>

  <h2>الشركات</h2>
  <div class="grid2">${cards}</div>`;
}

export function companyPage({ c, poolName, shards, redis, shell, content, notice, error }) {
  const connected = shards.filter((s) => s.ok).length + (redis.ok ? 1 : 0) + (shell.ok ? 1 : 0);
  const total = shards.length + 2;
  const shardCards = shards.map((s) => {
    const ok = s.ok;
    const pct = s.limitMb ? Math.min(100, Math.round(((s.bytes || 0) / (s.limitMb * 1048576)) * 100)) : 0;
    return `<div class="shard ${s.configured ? (ok ? 'ok' : 'err') : ''}">
      <div class="row" style="justify-content:space-between"><strong>${esc(s.store)}</strong><span class="badge ${ok ? 'ok' : (s.configured ? 'err' : '')}">${ok ? 'متصل' : (s.configured ? 'تعذّر' : 'غير متصل')}</span></div>
      <div class="note" dir="ltr">${s.configured ? `${esc(s.host || '')}:${s.port || ''}/${s.db || ''}` : 'لا يوجد عنوان'}</div>
      <div class="note">${ok ? `${s.ms ?? 0} ms · ${s.rows ?? 0} سجل` : (s.error ? esc(s.error) : 'ابدأ بإضافة المضيف والمنفذ والاعتماد')}</div>
      <div class="bar ${pct >= 90 ? 'err' : pct >= 75 ? 'warn' : ''}"><i style="width:${pct}%"></i></div>
      <div class="note">${pct}% من ${s.limitMb || 512} MB</div>
      <details class="edit"><summary>${s.configured ? 'تعديل / استبدال بدون فقدان بيانات' : 'ربط المخزن'}</summary>
        <form method="post" action="/companies/${encodeURIComponent(c.id)}/store/${s.n}/save">
          <label>Host</label><input name="host" value="${esc(s.host || '')}" placeholder="db.example.com" required>
          <label>Port</label><input name="port" type="number" value="${esc(s.port || '')}" placeholder="5432" required>
          <label>User</label><input name="user" value="${esc(s.user || '')}" placeholder="postgres" required>
          <label>Password ${s.configured ? '(فارغ = إبقاء)' : ''}</label><input name="password" type="password" placeholder="${s.configured ? 'بدون تغيير' : 'كلمة المرور'}" ${s.configured ? '' : 'required'}>
          <label>Database</label><input name="db" value="${esc(s.db || 'postgres')}">
          <label>SSL</label><select name="ssl"><option value="auto">auto</option><option value="0">0</option><option value="1">1</option></select>
          <div style="margin-top:8px"><button class="btn small" type="submit">حفظ الاتصال</button></div>
        </form>
        ${s.configured ? `<form method="post" action="/companies/${encodeURIComponent(c.id)}/store/${s.n}/replace" style="margin-top:12px;border-top:1px dashed var(--line);padding-top:10px">
          <div class="note" style="margin-bottom:6px">استبدال بخادم جديد: ينسخ store_${s.n}.records مع delta ثم يبدّل الاتصال.</div>
          <label>New Host</label><input name="host" placeholder="new-host" required>
          <label>New Port</label><input name="port" type="number" placeholder="5432" required>
          <label>New User</label><input name="user" placeholder="postgres" required>
          <label>New Password</label><input name="password" type="password" required>
          <label>New Database</label><input name="db" placeholder="postgres">
          <label>SSL</label><select name="ssl"><option value="auto">auto</option><option value="0">0</option><option value="1">1</option></select>
          <div style="margin-top:8px"><button class="btn lime small" type="submit">ترحيل واستبدال</button></div>
        </form>` : ''}
      </details>
    </div>`;
  }).join('');

  const docs = content.length ? content.map((d) => `<div class="doc"><h3>${esc(d.title)}</h3><p>${esc(d.text)}</p></div>`).join('') : '<div class="empty">لا يوجد محتوى بعد. اربط المخازن أولاً ثم أضف محتوى.</div>';

  return `
  ${error ? `<div class="error">${esc(error)}</div>` : ''}
  ${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
  <div class="row" style="justify-content:space-between;align-items:flex-start">
    <div><h1>${esc(c.name || c.id)}</h1><p class="sub">${esc(c.id)} · المجمّعة: <code>${esc(poolName || 'غير محددة')}</code> · اتصالات: ${connected}/${total}</p></div>
    <a class="btn ghost small" href="/">رجوع للوحة</a>
  </div>

  <div class="card" style="margin-bottom:18px">
    <h2>خريطة الاتصالات الحية (${esc(c.id)})</h2>
    ${topologyDiagram({ cid: c.id, shards, redis, shell })}
    <div class="note" style="margin-top:10px">كل شركة لها مجمّعتها الخاصة؛ لا تتصل بأي قاعدة حتى تضيف بياناتها هنا.</div>
  </div>

  <div class="card" style="margin-bottom:18px">
    <h2>بيانات الشركة</h2>
    <form method="post" action="/companies/${encodeURIComponent(c.id)}/edit">
      <div class="row" style="align-items:flex-end">
        <div style="flex:1;min-width:180px"><label>اسم الشركة</label><input name="name" value="${esc(c.name || '')}" required></div>
        <div style="flex:1;min-width:180px"><label>عنوان الموقع</label><input name="siteTitle" value="${esc(c.siteTitle || '')}"></div>
        <div><button class="btn small" type="submit">حفظ</button></div>
      </div>
    </form>
  </div>

  <h2>المخازن الخمسة (PostgreSQL)</h2>
  <div class="shard-grid" style="margin-bottom:18px">${shardCards}</div>

  <div class="grid2" style="margin-bottom:18px">
    <div class="card">
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">Redis (الكاش)</h2><span class="badge ${redis.ok ? 'ok' : (redis.configured ? 'err' : '')}">${redis.ok ? 'متصل' : (redis.configured ? 'تعذّر' : 'غير متصل')}</span></div>
      <div class="note" dir="ltr" style="margin:8px 0">${redis.configured ? esc(redis.host || '') : 'لم يُضف عنوان بعد'}</div>
      <form method="post" action="/companies/${encodeURIComponent(c.id)}/redis/save">
        <label>Redis URL</label><input name="redis_url" placeholder="redis://user:pass@host:port" dir="ltr">
        <div style="margin-top:8px"><button class="btn small" type="submit">حفظ Redis</button></div>
      </form>
    </div>
    <div class="card">
      <div class="row" style="justify-content:space-between"><h2 style="margin:0">site-host (القالب)</h2><span class="badge ${shell.ok ? 'ok' : (shell.configured ? 'err' : '')}">${shell.ok ? 'جاهز' : (shell.configured ? 'تعذّر' : 'repo-shell')}</span></div>
      <div class="note" dir="ltr" style="margin:8px 0">${esc(shell.site_url || 'www/index.html (repo-shell)')}</div>
      <form method="post" action="/companies/${encodeURIComponent(c.id)}/site/save">
        <label>Site URL (فارغ = repo-shell)</label><input name="site_url" value="${esc(shell.site_url || '')}" placeholder="https://shell.example.com" dir="ltr">
        <div style="margin-top:8px"><button class="btn small" type="submit">حفظ القالب</button></div>
      </form>
    </div>
  </div>

  <div class="card" style="margin-bottom:18px">
    <h2>محتوى الموقع</h2>
    ${docs}
    <form method="post" action="/companies/${encodeURIComponent(c.id)}/content" style="margin-top:12px">
      <label>عنوان</label><input name="title" required>
      <label>نص</label><textarea name="text" required></textarea>
      <div style="margin-top:10px"><button class="btn lime" type="submit">إضافة محتوى</button></div>
    </form>
  </div>

  <div class="row">
    ${connected > 0 ? `<a class="btn" href="/sites/${encodeURIComponent(c.id)}/" target="_blank">فتح الموقع</a>` : ''}
    <a class="btn" href="/companies/${encodeURIComponent(c.id)}/erp">ERP</a>
    <a class="btn alt" href="/">رجوع للوحة</a>
  </div>`;
}


export function erpPage({ c, link, synced, days, trial, notice, error, connected }) {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (x) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[x]));
  const badgeCls = !trial ? '' : trial.key === 'green' ? 'ok' : trial.key === 'amber' ? 'warn' : trial.key === 'expired' || trial.key === 'red' ? 'err' : '';
  const daysTxt = days === null ? 'غير محددة' : (days < 0 ? 'منتهية منذ ' + Math.abs(days) + ' يوم' : days + ' يوم');
  const syncRows = Object.entries(synced || {}).map(([dt, n]) => `<tr><td>${esc(dt)}</td><td>${esc(n)}</td></tr>`).join('') || '<tr><td colspan="2" class="note">لم تتم مزامنة بعد</td></tr>';
  return `
  ${error ? `<div class="error">${esc(error)}</div>` : ''}
  ${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
  <div class="row" style="justify-content:space-between;align-items:flex-start">
    <div><h1>ERP — ${esc(c.name || c.id)}</h1><p class="sub">حساب Frappe Cloud مرتبط بشركة ${esc(c.id)} · قواعد متصلة: ${connected}/5</p></div>
    <a class="btn ghost small" href="/companies/${encodeURIComponent(c.id)}">رجوع للشركة</a>
  </div>

  <div class="card" style="margin-bottom:16px">
    <div class="row" style="justify-content:space-between">
      <h2 style="margin:0">حالة حساب Frappe Cloud</h2>
      <span class="badge ${badgeCls}">${trial ? esc(trial.label) : 'غير مربوط'}</span>
    </div>
    <div class="grid3" style="margin-top:12px">
      <div class="stat"><div class="k">الأيام المتبقية من التجربة</div><div class="v">${esc(daysTxt)}</div><div class="d">${link && link.trial_end_date ? 'تنتهي: ' + esc(link.trial_end_date) : 'أدخل تاريخ الانتهاء أدناه'}</div></div>
      <div class="stat"><div class="k">الخطة</div><div class="v" style="font-size:16px">${esc(link && link.plan || '—')}</div><div class="d">${esc(link && link.site_name || '')}</div></div>
      <div class="stat"><div class="k">رابط ERP</div><div class="v" style="font-size:13px;direction:ltr;word-break:break-all">${esc(link && link.site_url || '—')}</div><div class="d">${link ? '<a href="' + esc(link.site_url) + '" target="_blank">فتح ERP</a>' : ''}</div></div>
    </div>
  </div>

  <div class="card" style="margin-bottom:16px">
    <h2>ربط / تغيير الحساب</h2>
    <p class="note" style="margin-bottom:10px">عند انتهاء التجربة: أنشئ موقعاً جديداً على Frappe Cloud، ثم الصق هنا الرابط و API Key/Secret الجديدين. البيانات المحفوظة في Supabase لا تتأثر.</p>
    <form method="post" action="/companies/${encodeURIComponent(c.id)}/erp/link">
      <div class="grid2">
        <div><label>Site URL</label><input name="site_url" value="${esc(link && link.site_url || '')}" placeholder="https://erpnext-xxx.jh.frappe.cloud" dir="ltr" required></div>
        <div><label>Site Name</label><input name="site_name" value="${esc(link && link.site_name || '')}" placeholder="erpnext-xxx.jh.frappe.cloud" dir="ltr"></div>
        <div><label>Admin Email</label><input name="admin_email" value="${esc(link && link.admin_email || '')}" placeholder="you@example.com" dir="ltr"></div>
        <div><label>API Key</label><input name="api_key" value="${esc(link && link.api_key || '')}" dir="ltr" required></div>
        <div><label>API Secret</label><input name="api_secret" type="password" placeholder="أدخل الـ Secret (لا يُعرض مرة أخرى)" dir="ltr" required></div>
        <div><label>تاريخ انتهاء التجربة</label><input name="trial_end_date" type="date" value="${esc(link && link.trial_end_date || '')}"></div>
        <div><label>الخطة</label><input name="plan" value="${esc(link && link.plan || 'ERPNext Trial')}" dir="ltr"></div>
      </div>
      <div style="margin-top:12px"><button class="btn lime" type="submit">حفظ الربط</button></div>
    </form>
  </div>

  <div class="card" style="margin-bottom:16px">
    <div class="row" style="justify-content:space-between">
      <h2 style="margin:0">حفظ البيانات في Supabase</h2>
      <form method="post" action="/companies/${encodeURIComponent(c.id)}/erp/sync"><button class="btn small" type="submit">مزامنة الآن</button></form>
    </div>
    <p class="note" style="margin:8px 0 10px">يسحب الشركات والمستخدمين والعملاء والموردين والأصناف من ERPNext ويخزنها في المخازن الخمسة.</p>
    <table class="svc"><tbody>${syncRows}</tbody></table>
  </div>

  <div class="card">
    <h2>كيف يعمل الاستمرار؟</h2>
    <ol class="note" style="line-height:1.9;padding-right:18px">
      <li>البيانات الأساسية (شركات، مستخدمون، عملاء، موردون، أصناف) تُحفظ في Supabase عبر زر «مزامنة الآن».</li>
      <li>عند انتهاء تجربة Frappe Cloud: الموقع يُغلق وتبقى بياناته على خادمه، والبيانات المهمة عندك في Supabase.</li>
      <li>أنشئ موقع ERPNext جديداً → ارجع لهذه الصفحة → ضع الرابط الجديد و API Key/Secret → احفظ.</li>
      <li>اضغط «مزامنة الآن» مرة أخرى لجلب بيانات الموقع الجديد (أو استورد من Supabase عبر API لاحقاً).</li>
      <li>عداد الأيام يُحدَّث تلقائياً عبر webhook من Frappe Cloud أو يدوياً من حقل تاريخ الانتهاء.</li>
    </ol>
  </div>`;
}
