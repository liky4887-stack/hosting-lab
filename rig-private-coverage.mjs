import { createHash } from 'node:crypto';

export const COVERAGE_DOCTYPE = 'Rig ERP Reference';
export const COVERAGE_COLLECTION = 'rig_erp_reference_private';
const grant = (list, tables = {}) => Object.freeze({ fields: Object.freeze(list.split(' ')), tables: Object.freeze(tables) });
// Fields verified against the canonical ERP schemas. Deliberately omit credentials, URLs and audit payloads.
const coverage = Object.freeze({
  'Sales Invoice': grant('company customer posting_date currency selling_price_list update_stock net_total grand_total', { items: 'Sales Invoice Item' }),
  'Sales Invoice Item': grant('item_code qty uom rate income_account cost_center warehouse'),
  'Customer': grant('customer_name customer_group territory default_price_list'),
  'Item': grant('item_code item_name item_group stock_uom is_stock_item'),
  'Price List': grant('price_list_name currency buying selling enabled'),
  'Item Price': grant('item_code price_list price_list_rate currency uom'),
  'Stock Entry': grant('stock_entry_type company posting_date from_warehouse to_warehouse', { items: 'Stock Entry Detail' }),
  'Stock Entry Detail': grant('item_code qty uom s_warehouse t_warehouse expense_account cost_center'),
  'Warehouse': grant('warehouse_name company parent_warehouse is_group'),
  'Account': grant('account_name company parent_account root_type account_type is_group'),
  'File': grant('file_name is_private attached_to_doctype attached_to_name attached_to_field'),
  'Version': grant('ref_doctype docname'),
  'User': grant('enabled', { roles: 'Has Role' }),
  'Role': grant('role_name disabled desk_access'),
  'Has Role': grant('role'),
  'User Permission': grant('user allow for_value apply_to_all_doctypes applicable_for'),
  'Custom DocPerm': grant('role read write create submit delete permlevel'),
});
const children = new Set(['Sales Invoice Item', 'Stock Entry Detail', 'Has Role']);
const types = Object.keys(coverage).filter(type => !children.has(type));
const scalar = value => value === null || ['string', 'number', 'boolean'].includes(typeof value);
export const privateCollection = name => String(name).toLowerCase() === COVERAGE_COLLECTION;

export function privateRigReferenceDefinition() {
  return { doctype: 'DocType', name: COVERAGE_DOCTYPE, module: 'Rig Platform', custom: 1,
    autoname: 'field:record_key', naming_rule: 'By fieldname',
    fields: [
      { fieldname: 'record_key', label: 'Record Key', fieldtype: 'Data', reqd: 1, unique: 1, read_only: 1 },
      { fieldname: 'source_doctype', label: 'ERP Document Type', fieldtype: 'Select', options: types.join('\n'), reqd: 1, read_only: 1 },
      { fieldname: 'source_name', label: 'ERP Document ID', fieldtype: 'Data', reqd: 1, read_only: 1 },
      { fieldname: 'snapshot', label: 'Private ERP Reference', fieldtype: 'Long Text', reqd: 1, read_only: 1 },
    ], permissions: [{ role: 'System Manager', read: 1, create: 1, write: 1 }] };
}

function project(type, doc) {
  const rule = coverage[type];
  const output = {};
  for (const key of rule.fields) if (Object.hasOwn(doc, key)) {
    if (!scalar(doc[key])) throw new Error('Unexpected ERP field shape.');
    output[key] = doc[key];
  }
  for (const [key, childType] of Object.entries(rule.tables)) {
    if (!Array.isArray(doc[key])) throw new Error('Incomplete ERP child data.');
    output[key] = doc[key].map(row => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid ERP child row.');
      return project(childType, row);
    });
  }
  return output;
}

export function buildPrivateRigReference(type, name, doc) {
  if (!types.includes(type) || typeof name !== 'string' || !name.trim() || name.length > 140 || doc?.doctype !== type || doc?.name !== name) {
    throw new Error('Choose one exact supported native ERP document.');
  }
  const payload = project(type, doc);
  if (Object.hasOwn(doc, 'docstatus') && [0, 1, 2].includes(doc.docstatus)) payload.docstatus = doc.docstatus;
  if (Object.hasOwn(doc, 'modified') && typeof doc.modified === 'string') payload.modified = doc.modified;
  return { doctype: COVERAGE_DOCTYPE, record_key: createHash('sha256').update(JSON.stringify([type, name])).digest('hex'),
    source_doctype: type, source_name: name, snapshot: JSON.stringify(payload) };
}

// Opt-in operator path only. Request and private mirror are deliberately injected; never called from a public request.
// The caller must independently verify the authorization and data boundary on the intended site first.
export async function syncSelectedPrivateReference({ type, name, request, mirror, apply = false, boundaryVerified = false }) {
  if (!types.includes(type) || typeof name !== 'string' || !name.trim() || name.length > 140) throw new Error('Unsupported ERP reference.');
  const { status, data } = await request('GET', `/api/resource/${encodeURIComponent(type)}/${encodeURIComponent(name)}`);
  if (status !== 200) throw new Error('Canonical ERP read failed or was not permitted.');
  const record = buildPrivateRigReference(type, name, data);
  if (!apply) return { kind: type, ready: true, written: false, mirrored: false };
  if (!boundaryVerified) throw new Error('Private ERP and mirror access must be verified before any reference write.');
  if (typeof mirror !== 'function') throw new Error('A verified private mirror is required before creating an ERP reference.');
  const collection = `/api/resource/${encodeURIComponent(COVERAGE_DOCTYPE)}`;
  const resource = `${collection}/${record.record_key}`;
  function matches(doc) {
    return doc?.name === record.record_key && doc.source_doctype === type && doc.source_name === name;
  }
  const existing = await request('GET', resource);
  if (existing.status !== 404 && !(existing.status === 200 && matches(existing.data))) throw new Error('Private reference identity could not be verified.');
  if (existing.data?.snapshot !== record.snapshot) {
    const write = existing.status === 404 ? await request('POST', collection, record) : await request('PUT', resource, record);
    if (![200, 201].includes(write.status)) throw new Error('ERP private reference write not confirmed. Do not retry without reading its state.');
  }
  const verified = await request('GET', resource);
  if (verified.status !== 200 || !matches(verified.data) || verified.data.snapshot !== record.snapshot) throw new Error('Private reference readback failed.');
  await mirror(COVERAGE_COLLECTION, { ...record, id: record.record_key });
  return { kind: type, ready: true, written: true, mirrored: true };
}
