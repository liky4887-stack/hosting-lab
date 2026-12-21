import fs from 'node:fs';
import path from 'node:path';
import { getErpLink, erpRequest } from './erp.mjs';

const CID = 'fiaid';
const ROOT = process.env.RIG_DOCTYPE_ROOT || path.join(process.env.HOME, 'rig-platform-cloud-app/rig_platform/rig_platform/doctype');
const CUSTOM_ROLES = new Set(['Rig Approver', 'Rig Client', 'Rig Company Man', 'Rig Viewer']);

const link = await getErpLink(CID);
if (!link) throw new Error('no erp_link for ' + CID);

// 1) Module Def
try {
  await erpRequest(link, '/api/resource/Module%20Def/Rig%20Platform');
  console.log('Module Def: موجود');
} catch {
  try {
    await erpRequest(link, '/api/resource/Module%20Def', { method: 'POST', body: { module_name: 'Rig Platform', app_name: 'rig_platform', custom: 1 } });
    console.log('Module Def: تم إنشاؤه');
  } catch (e) { console.log('Module Def: فشل الإنشاء (غالبًا موجود):', String(e.message).slice(0, 120)); }
}

// 2) load all DocType JSONs from local clone
const metas = [];
for (const entry of fs.readdirSync(ROOT)) {
  const dir = path.join(ROOT, entry);
  if (!fs.statSync(dir).isDirectory()) continue;
  const jf = fs.readdirSync(dir).find(f => f.endsWith('.json'));
  if (!jf) continue;
  const meta = JSON.parse(fs.readFileSync(path.join(dir, jf), 'utf8'));
  if (meta.name) metas.push(meta);
}
const names = new Set(metas.map(m => m.name));

// 3) existing DocTypes on the site
const allDt = await erpRequest(link, '/api/resource/DocType?fields=%5B%22name%22%5D&limit_page_length=0');
const existing = new Set((allDt?.data || []).map(r => r.name));

// 4) dependency order
const deps = new Map();
for (const m of metas) {
  const s = new Set();
  for (const f of m.fields || []) {
    if ((f.fieldtype === 'Link' || f.fieldtype === 'Table') && f.options && names.has(f.options) && f.options !== m.name) s.add(f.options);
  }
  deps.set(m.name, s);
}
const rem = new Map(), rev = new Map();
for (const [n, s] of deps) {
  rem.set(n, new Set(s));
  for (const d of s) { if (!rev.has(d)) rev.set(d, new Set()); rev.get(d).add(n); }
}
const order = [];
const q = [...names].filter(n => rem.get(n).size === 0);
while (q.length) {
  const n = q.shift(); order.push(n);
  for (const m of rev.get(n) || []) { rem.get(m).delete(n); if (rem.get(m).size === 0) q.push(m); }
}
const leftover = [...names].filter(n => !order.includes(n));
if (leftover.length) console.log('⚠️ دورة تبعيات:', leftover.join(', '));
order.push(...leftover);

// 5) create in order
const createdSet = new Set(existing);
const pendingPatch = [];
const willExist = new Set([...existing, ...names]);

function buildDoc(meta) {
  const fields = JSON.parse(JSON.stringify(meta.fields || []));
  const blanks = [];
  for (const f of fields) {
    if (f.fieldtype !== 'Link' && f.fieldtype !== 'Table') continue;
    if (!f.options) continue;
    if (willExist.has(f.options)) continue;
    console.log(`  ⚠️ ${meta.name}.${f.fieldname}: DocType غير موجود (${f.options}) — تفريغ options`);
    blanks.push(f.fieldname);
    f.options = '';
  }
  const perms = (meta.permissions || []).filter(p => p && p.role && !CUSTOM_ROLES.has(p.role));
  const body = {
    doctype: 'DocType',
    name: meta.name,
    module: 'Rig Platform',
    custom: 1,
    istable: meta.istable || 0,
    is_submittable: meta.is_submittable || 0,
    engine: meta.engine || 'InnoDB',
    autoname: meta.autoname,
    naming_rule: meta.naming_rule,
    title_field: meta.title_field,
    sort_field: meta.sort_field,
    sort_order: meta.sort_order,
    track_changes: meta.track_changes,
    fields,
    permissions: perms,
  };
  return { body, blanks };
}

for (const n of order) {
  if (existing.has(n)) { console.log('⏭️  موجود:', n); continue; }
  const meta = metas.find(m => m.name === n);
  const { body, blanks } = buildDoc(meta);
  try {
    await erpRequest(link, '/api/resource/DocType', { method: 'POST', body });
    createdSet.add(n);
    console.log('✅ أُنشئ:', n + (blanks.length ? ` (options فارغة: ${blanks.join(', ')})` : ''));
    if (blanks.length) pendingPatch.push(n);
  } catch (e) {
    console.log('❌ فشل:', n, '->', String(e.message).slice(0, 300));
  }
}

// 6) re-fill blanked options after everything exists
const known = new Set([...existing, ...createdSet]);
for (const n of pendingPatch) {
  try {
    const meta = metas.find(m => m.name === n);
    const fields = JSON.parse(JSON.stringify(meta.fields || []));
    for (const f of fields) {
      if ((f.fieldtype === 'Link' || f.fieldtype === 'Table') && f.options && !known.has(f.options)) f.options = '';
    }
    const cur = await erpRequest(link, `/api/resource/DocType/${encodeURIComponent(n)}`);
    const doc = cur?.data || cur;
    doc.fields = fields;
    await erpRequest(link, `/api/resource/DocType/${encodeURIComponent(n)}`, { method: 'PUT', body: doc });
    console.log('🔧 عودة options:', n);
  } catch (e) { console.log('❌ تحديث:', n, '->', String(e.message).slice(0, 300)); }
}

// 7) clear cache + probe
try { await erpRequest(link, '/api/method/clear_cache', { method: 'POST' }); console.log('🧹 cache cleared'); } catch (e) { console.log('clear_cache:', String(e.message).slice(0, 120)); }

try {
  const r = await erpRequest(link, '/api/resource/Rig?limit_page_length=1&fields=%5B%22name%22%5D');
  console.log('✅ Rig قابل للقراءة — صفوف:', (r?.data || []).length);
} catch (e) {
  console.log('❌ Rig غير متاح:', String(e.message).slice(0, 200));
}
console.log('انتهى.');
