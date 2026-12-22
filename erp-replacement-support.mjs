import { RIG_DOCTYPES } from './rig-doctypes.mjs';

export const rigSchemaNames = [...RIG_DOCTYPES.map(t => t.doctype), 'Daily Report Activity', 'Daily Report Crew'];
const rigRoles = new Set(['Rig Approver', 'Rig Client', 'Rig Company Man', 'Rig Viewer']);
const targetModule = 'Rig Platform';
const childTypes = new Set(['Daily Report Activity', 'Daily Report Crew']);
const targetPath = name => `/api/resource/DocType/${encodeURIComponent(name)}`;

function httpsOrigin(value) {
  const u = new URL(value);
  if (u.protocol !== 'https:' || u.pathname !== '/' || u.username || u.password || u.search || u.hash) throw Error('Expected a plain HTTPS site origin.');
  return u.origin;
}

// The automatic source is provisioned separately for the exact new site. Never reuse the active site's token.
export function replacementCredentials({ active, target, automatic, manual, mode = 'auto' }) {
  const current = httpsOrigin(active), candidate = httpsOrigin(target);
  if (candidate === current || new URL(candidate).hostname === new URL(current).hostname) throw Error('Replacement must not be the active host.');
  if (!['auto', 'manual'].includes(mode)) throw Error('Choose automatic or explicit manual token mode.');
  let entry = manual;
  if (mode === 'auto') {
    if (!automatic || !Object.hasOwn(automatic, candidate)) throw Error('No automatic credential for the replacement origin. Select manual mode to use a supplied token.');
    entry = automatic[candidate];
  }
  if (![entry?.key, entry?.secret].every(x => typeof x === 'string' && x && !/[\s:]/.test(x))) throw Error('Replacement credentials are incomplete.');
  return { origin: candidate, key: entry.key, secret: entry.secret };
}

export function orderRigSchemas(metadata) {
  const index = new Map(metadata.map(d => [d.name, d]));
  if (index.size !== rigSchemaNames.length || metadata.length !== index.size || !rigSchemaNames.every(name => index.has(name))) throw Error('Expected exactly the 22 canonical Rig schema definitions.');
  const left = new Set(rigSchemaNames);
  const result = [];
  while (left.size) {
    const ready = [...left].filter(n => index.get(n).fields.every(f => !['Link', 'Table', 'Table MultiSelect'].includes(f.fieldtype) || f.options === n || !left.has(f.options)));
    if (!ready.length) throw Error('Cyclic custom DocType dependencies. Resolve before installing.');
    for (const n of ready) { result.push(index.get(n)); left.delete(n); }
  }
  return result;
}

const retryable = status => status === 0 || status === 429 || status >= 500;
const fieldsMatch = (actual, expected) => expected.every(f => actual.some(x => x.fieldname === f.fieldname && x.fieldtype === f.fieldtype &&
  (!['Link', 'Table', 'Table MultiSelect'].includes(f.fieldtype) || x.options === f.options) && Number(x.reqd ?? 0) === Number(f.reqd ?? 0)));
const valid = (found, wanted) => found?.name === wanted.name && found.module === targetModule && Number(found.custom) === 1 &&
  Boolean(Number(found.istable)) === childTypes.has(wanted.name) && Boolean(Number(found.is_submittable)) === Boolean(Number(wanted.is_submittable)) &&
  Array.isArray(found.fields) && fieldsMatch(found.fields, wanted.fields);

export async function installMimicWithSupport({ schemas, request, wait = ms => new Promise(r => setTimeout(r, ms)), apply = false }) {
  const ordered = orderRigSchemas(schemas);
  const get = async path => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const result = await request('GET', path);
      if (!retryable(result.status) || attempt === 2) return result;
      await wait(150 * 2 ** attempt);
    }
  };
  const auth = await get('/api/method/frappe.auth.get_logged_user');
  if (auth.status !== 200 || typeof auth.body?.message !== 'string' || ['Guest', ''].includes(auth.body.message)) throw Error('Replacement token sign-in failed.');
  const modPath = '/api/resource/Module%20Def/Rig%20Platform';
  const checkModule = res => res.status === 200 && res.body?.data?.name === targetModule && Number(res.body?.data?.custom) === 1;
  const readType = meta => get(targetPath(meta.name));
  const badState = (probe, good, label) => {
    if (probe.status !== 404 && !(probe.status === 200 && good(probe))) throw Error(`Replacement verification failed at ${label}.`);
  };
  const module = await get(modPath);
  badState(module, checkModule, 'Rig Platform module');
  const initial = new Map();
  for (const meta of ordered) {
    const probe = await readType(meta);
    badState(probe, res => valid(res.body?.data, meta), meta.name);
    initial.set(meta.name, probe.status);
  }
  const missing = ordered.filter(meta => initial.get(meta.name) === 404);
  if (!apply) return { ready: module.status === 200 && missing.length === 0, missing: missing.map(x => x.name), modulePresent: module.status === 200 };
  // Before any create, check external Link/Table dependencies. Never weaken a field to force creation.
  const known = new Set(ordered.map(x => x.name));
  const external = new Set(missing.flatMap(x => x.fields.filter(f => ['Link', 'Table', 'Table MultiSelect'].includes(f.fieldtype)).map(f => f.options)).filter(x => x && !known.has(x)));
  for (const name of external) if ((await get(targetPath(name))).status !== 200) throw Error(`Missing required ERP DocType: ${name}.`);
  async function ensure(probe, isValid, collection, body, label) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const state = await probe();
      if (state.status === 200 && isValid(state)) return;
      if (state.status !== 404) throw Error(`Unexpected replacement state at ${label}.`);
      const write = await request('POST', collection, body);
      const after = await probe(); // Check for server success even if the POST reply was lost.
      if (after.status === 200 && isValid(after)) return;
      if (after.status !== 404 || !retryable(write.status) || attempt === 2) throw Error(`Installation stopped at ${label}; replacement is not ready.`);
      await wait(150 * 2 ** attempt);
    }
  }
  await ensure(() => get(modPath), checkModule, '/api/resource/Module%20Def', { module_name: targetModule, app_name: 'rig_platform', custom: 1 }, 'Rig Platform module');
  for (const meta of ordered) {
    const { name, fields, istable, is_submittable, engine, autoname, naming_rule, title_field, sort_field, sort_order, track_changes } = meta;
    const body = { name, fields, istable, is_submittable, engine, autoname, naming_rule, title_field, sort_field, sort_order, track_changes,
      module: targetModule, custom: 1, permissions: (meta.permissions ?? []).filter(p => p.role && !rigRoles.has(p.role)) };
    await ensure(() => readType(meta), r => valid(r.body?.data, meta), '/api/resource/DocType', body, name);
  }
  for (const meta of ordered) if (!valid((await readType(meta)).body?.data, meta)) throw Error(`Final verification failed at ${meta.name}.`);
  return { ready: true, checkedTypes: ordered.length, note: 'Schema only; does not restore records or switch the active link.' };
}
