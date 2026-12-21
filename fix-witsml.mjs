import fs from 'node:fs';
import { getErpLink, erpRequest } from './erp.mjs';

const p = process.env.HOME + '/rig-platform-cloud-app/rig_platform/rig_platform/doctype/witsml_curve_map/witsml_curve_map.json';
const meta = JSON.parse(fs.readFileSync(p, 'utf8'));
const link = await getErpLink('fiaid');

try {
  await erpRequest(link, '/api/resource/DocType/' + encodeURIComponent(meta.name));
  console.log('WITSML Curve Map موجود مسبقًا');
  process.exit(0);
} catch {}

const CUSTOM_ROLES = new Set(['Rig Approver','Rig Client','Rig Company Man','Rig Viewer']);
const fields = JSON.parse(JSON.stringify(meta.fields || []));
for (const f of fields) {
  if (f.unique) delete f.unique;
  if ((f.fieldtype === 'Link' || f.fieldtype === 'Table') && f.options) {
    try { await erpRequest(link, '/api/resource/DocType/' + encodeURIComponent(f.options)); }
    catch { console.log('تفريغ options:', f.fieldname, '→', f.options); f.options = ''; }
  }
}

let autoname = meta.autoname;
let naming_rule = meta.naming_rule;
if (autoname && autoname.startsWith('field:')) {
  const fn = autoname.slice(6);
  const fld = fields.find(x => x.fieldname === fn);
  if (fld && (fld.fieldtype === 'Select' || fld.fieldtype === 'Int' || fld.fieldtype === 'Date')) {
    console.log('تجاوز autoname: الحقل', fn, 'من نوع', fld.fieldtype, 'لا يمكن أن يكون unique → استخدام hash');
    autoname = 'hash';
    naming_rule = 'Random';
  }
}

const body = {
  doctype: 'DocType',
  name: meta.name,
  module: 'Rig Platform',
  custom: 1,
  istable: meta.istable || 0,
  is_submittable: meta.is_submittable || 0,
  engine: meta.engine || 'InnoDB',
  autoname,
  naming_rule,
  title_field: meta.title_field,
  sort_field: meta.sort_field,
  sort_order: meta.sort_order,
  track_changes: meta.track_changes,
  fields,
  permissions: (meta.permissions || []).filter(p => p && p.role && !CUSTOM_ROLES.has(p.role)),
};

await erpRequest(link, '/api/resource/DocType', { method: 'POST', body });
console.log('✅ تم إنشاء WITSML Curve Map (autoname=' + autoname + ')');
