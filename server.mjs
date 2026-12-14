// Hosting Lab — local prototype of a multi-account hosting panel.
// Everything here is local and synthetic: fictional companies, simulated
// server meters, and backups that never leave this machine.
// Run with Node 22:  node server.mjs   then open http://127.0.0.1:7300/

import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const PORT = Number(process.env.PORT) || 7300;

// Synthetic accounts. No real company data anywhere in this project.
const COMPANIES = {
  nour: {
    id: 'nour',
    name: 'شركة النور للتجارة',
    tag: 'حساب وهمي',
    plan: 'خطة تجريبية',
    siteTitle: 'النور للتجارة',
    siteText: 'موقع تجريبي مستضاف محلياً داخل مختبر الاستضافة.',
    accent: '#f2b544',
    service: { type: 'موقع ثابت', status: 'يعمل', region: 'محلي (هذا الجهاز)' },
    usage: { cpu: 12, ram: 34, disk: 18 }, // simulated percentages
  },
  madar: {
    id: 'madar',
    name: 'شركة المدار التقنية',
    tag: 'حساب وهمي',
    plan: 'خطة تجريبية',
    siteTitle: 'المدار التقنية',
    siteText: 'صفحة وهمية لاختبار فكرة الاستضافة متعددة الحسابات.',
    accent: '#5ec4b6',
    service: { type: 'موقع ثابت', status: 'يعمل', region: 'محلي (هذا الجهاز)' },
    usage: { cpu: 7, ram: 22, disk: 9 },
  },
};

const backupsDir = (cid) => path.join(DATA, 'backups', cid);
const siteFile = (cid) => path.join(DATA, 'sites', cid, 'index.html');

async function ensureSeed() {
  for (const c of Object.values(COMPANIES)) {
    await fs.mkdir(path.dirname(siteFile(c.id)), { recursive: true });
    await fs.mkdir(backupsDir(c.id), { recursive: true });
    try {
      await fs.access(siteFile(c.id));
    } catch {
      await fs.writeFile(siteFile(c.id), renderHostedSite(c), 'utf8');
    }
  }
}

async function listBackups(cid) {
  const dir = backupsDir(cid);
  let names = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const n of names.sort().reverse()) {
    try {
      const meta = JSON.parse(await fs.readFile(path.join(dir, n, 'meta.json'), 'utf8'));
      out.push(meta);
    } catch { /* skip incomplete snapshot */ }
  }
  return out;
}

async function createBackup(cid) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(backupsDir(cid), stamp);
  await fs.mkdir(dest, { recursive: true });
  const html = await fs.readFile(siteFile(cid), 'utf8');
  await fs.writeFile(path.join(dest, 'index.html'), html, 'utf8');
  const meta = {
    id: stamp,
    company: cid,
    created_at: new Date().toISOString(),
    bytes: Buffer.byteLength(html),
    kind: 'لقطة محلية',
  };
  await fs.writeFile(path.join(dest, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  return meta;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[m]));

function meter(label, pct) {
  return `<div class="meter">
    <div class="meter-head"><span>${label}</span><span>${pct}%</span></div>
    <div class="meter-bar"><div class="meter-fill" style="width:${pct}%"></div></div>
  </div>`;
}

function renderHostedSite(c) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(c.siteTitle)}</title>
<style>
  body{margin:0;font-family:'Segoe UI',Tahoma,sans-serif;background:#0f1218;color:#eef1f6;min-height:100vh;display:flex;align-items:center;justify-content:center;text-align:center}
  .card{max-width:560px;padding:48px 32px}
  h1{font-size:40px;margin:0 0 12px;color:${c.accent}}
  p{color:#aab3c2;line-height:1.8}
  .pill{display:inline-block;margin-top:20px;padding:6px 14px;border:1px solid #2a3140;border-radius:999px;font-size:12px;color:#8a93a5}
</style></head><body><div class="card">
<h1>${esc(c.siteTitle)}</h1>
<p>${esc(c.siteText)}</p>
<span class="pill">مستضاف محلياً عبر مختبر الاستضافة — نسخة تجريبية</span>
</div></body></html>`;
}

async function renderDashboard(activeId) {
  const active = COMPANIES[activeId] ?? COMPANIES.nour;
  const backups = await listBackups(active.id);
  const tabs = Object.values(COMPANIES).map((c) =>
    `<a class="tab ${c.id === active.id ? 'tab-active' : ''}" href="/?account=${c.id}">
      <span class="dot" style="background:${c.accent}"></span>${esc(c.name)}</a>`).join('');
  const rows = backups.length
    ? backups.map((b) => `<tr>
        <td>${esc(new Date(b.created_at).toLocaleString('ar'))}</td>
        <td>${b.bytes} بايت</td>
        <td><span class="badge">${esc(b.kind)}</span></td>
      </tr>`).join('')
    : `<tr><td colspan="3" class="empty">لا توجد لقطات بعد — أنشئ أول نسخة تجريبية.</td></tr>`;

  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>مختبر الاستضافة</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;font-family:'Segoe UI',Tahoma,sans-serif;background:#0b0e13;color:#eef1f6;min-height:100vh}
  .banner{background:#3a2b12;color:#f2c879;text-align:center;padding:9px 16px;font-size:13px;border-bottom:1px solid #54411f}
  header{display:flex;align-items:center;justify-content:space-between;padding:18px 28px;border-bottom:1px solid #1c2230}
  .brand{display:flex;align-items:center;gap:12px;font-size:20px;font-weight:700}
  .logo{width:34px;height:34px;border-radius:9px;background:linear-gradient(135deg,#4f7cf7,#9a5cf5);display:flex;align-items:center;justify-content:center;font-size:17px}
  .plan{font-size:12px;color:#8a93a5;border:1px solid #262e3f;border-radius:999px;padding:5px 13px}
  .tabs{display:flex;gap:10px;padding:18px 28px 0;flex-wrap:wrap}
  .tab{display:flex;align-items:center;gap:8px;padding:10px 16px;border:1px solid #232b3b;border-radius:12px;color:#c6cdDA;text-decoration:none;font-size:14px;background:#12161f}
  .tab-active{border-color:#4f7cf7;background:#18203a;color:#fff}
  .dot{width:9px;height:9px;border-radius:50%}
  main{padding:22px 28px 40px;display:grid;gap:18px;grid-template-columns:repeat(auto-fit,minmax(300px,1fr))}
  .card{background:#12161f;border:1px solid #1f2635;border-radius:16px;padding:20px}
  .card h2{margin:0 0 4px;font-size:16px}
  .sub{color:#8a93a5;font-size:12.5px;margin-bottom:16px}
  .status{display:inline-flex;align-items:center;gap:7px;font-size:13px;color:#7fd99a;background:#12271b;border:1px solid #1d4030;padding:5px 12px;border-radius:999px}
  .status::before{content:'';width:8px;height:8px;border-radius:50%;background:#3fce7a}
  .kv{display:flex;justify-content:space-between;font-size:13.5px;padding:9px 0;border-bottom:1px dashed #222b3c;color:#c6cdda}
  .kv:last-child{border-bottom:none}
  .kv span:first-child{color:#8a93a5}
  .link-btn{display:inline-block;margin-top:14px;background:#4f7cf7;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-size:14px}
  .meter{margin-bottom:12px}
  .meter-head{display:flex;justify-content:space-between;font-size:12.5px;color:#aab3c2;margin-bottom:6px}
  .meter-bar{height:8px;background:#1b2231;border-radius:99px;overflow:hidden}
  .meter-fill{height:100%;border-radius:99px;background:linear-gradient(90deg,#4f7cf7,#9a5cf5)}
  table{width:100%;border-collapse:collapse;font-size:13px}
  th{color:#8a93a5;font-weight:600;text-align:right;padding:8px 6px;border-bottom:1px solid #222b3c;font-size:12px}
  td{padding:9px 6px;border-bottom:1px solid #1a2130;color:#d5dae5}
  .badge{background:#18203a;color:#9db4f5;border:1px solid #2a3a66;border-radius:999px;padding:3px 10px;font-size:11.5px}
  .empty{color:#8a93a5;text-align:center;padding:18px}
  .btn{background:#1f9d63;color:#fff;border:none;padding:10px 18px;border-radius:10px;font-size:14px;cursor:pointer;font-family:inherit}
  .row-between{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
  .note{margin-top:12px;font-size:12px;color:#6d7688;line-height:1.7}
  @media (max-width:640px){header,main,.tabs{padding-right:16px;padding-left:16px}}
</style></head><body>
<div class="banner">نموذج محلي تجريبي — الشركات والحسابات وهمية، ولا يوجد توفير خوادم حقيقي ولا نسخ احتياطي خارج هذا الجهاز.</div>
<header>
  <div class="brand"><div class="logo">⬡</div>مختبر الاستضافة</div>
  <span class="plan">${esc(active.plan)} · ${esc(active.tag)}</span>
</header>
<nav class="tabs">${tabs}</nav>
<main>
  <section class="card">
    <div class="row-between"><h2>الخدمة والموقع</h2><span class="status">${esc(active.service.status)}</span></div>
    <div class="sub">خدمة واحدة لكل حساب، مثل خطط الاستضافة المشتركة</div>
    <div class="kv"><span>الحساب</span><span>${esc(active.name)}</span></div>
    <div class="kv"><span>نوع الخدمة</span><span>${esc(active.service.type)}</span></div>
    <div class="kv"><span>المنطقة</span><span>${esc(active.service.region)}</span></div>
    <a class="link-btn" href="/sites/${active.id}/" target="_blank" rel="noopener">فتح رابط الموقع ↗</a>
    <div class="note">الرابط محلي (127.0.0.1) ويعمل فقط على هذا الجهاز. النشر الفعلي على مزوّد استضافة خطوة لاحقة لم تُنفَّذ.</div>
  </section>

  <section class="card">
    <h2>السيرفر</h2>
    <div class="sub">مؤشرات محاكاة لقياس فكرة الضغط، ليست قراءات حقيقية</div>
    ${meter('المعالج', active.usage.cpu)}
    ${meter('الذاكرة', active.usage.ram)}
    ${meter('التخزين', active.usage.disk)}
    <div class="note">في النسخة الحقيقية تُقرأ هذه القيم من المزوّد. هنا تُستخدم لتصميم لوحة المراقبة فقط.</div>
  </section>

  <section class="card">
    <div class="row-between">
      <div><h2>النسخ الاحتياطية</h2><div class="sub">لقطات لملفات الموقع التجريبي على هذا الجهاز فقط</div></div>
      <form method="post" action="/backup?account=${active.id}"><button class="btn" type="submit">إنشاء نسخة</button></form>
    </div>
    <table>
      <thead><tr><th>الوقت</th><th>الحجم</th><th>النوع</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </section>
</main>
</body></html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const account = url.searchParams.get('account') || 'nour';

    if (url.pathname === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(await renderDashboard(account));
      return;
    }
    if (url.pathname === '/backup' && req.method === 'POST') {
      if (!COMPANIES[account]) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('حساب غير معروف');
        return;
      }
      await createBackup(account);
      res.writeHead(303, { location: `/?account=${account}` });
      res.end();
      return;
    }
    const siteMatch = url.pathname.match(/^\/sites\/([a-z]+)\/?$/);
    if (siteMatch && req.method === 'GET') {
      const c = COMPANIES[siteMatch[1]];
      if (!c) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('موقع غير معروف');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(await fs.readFile(siteFile(c.id), 'utf8'));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('غير موجود');
  } catch (err) {
    res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('خطأ داخلي');
  }
});

await ensureSeed();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`hosting-lab listening on http://127.0.0.1:${PORT}/`);
});
