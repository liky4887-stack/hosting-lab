import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { RIG_DOCTYPES } from './rig-doctypes.mjs';

const children = ['Daily Report Activity', 'Daily Report Crew'];
const types = [...RIG_DOCTYPES.map(({ doctype }) => doctype), ...children];
const pageSize = 100;
const maxRows = 10000;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}
const sum = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

function schema(doc) {
  const strips = new Set(['name', 'idx', 'doctype', 'parent', 'parentfield', 'parenttype', 'owner', 'creation', 'modified', 'modified_by']);
  const child = list => list.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !strips.has(key))));
  return { module: doc.module, custom: doc.custom, istable: doc.istable, naming_rule: doc.naming_rule,
    autoname: doc.autoname, is_submittable: doc.is_submittable, track_changes: doc.track_changes,
    fields: child(doc.fields), permissions: child(doc.permissions) };
}

function connect(base, key, secret, fetchImpl) {
  const origin = new URL(base);
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error('Each endpoint must be an HTTPS origin without a path or credentials.');
  }
  if (!key || !secret || /[\s:]/.test(key) || /[\s:]/.test(secret)) throw new Error('Each endpoint needs its own token credentials.');
  return { origin: origin.origin, async get(path, query = {}) {
    const url = new URL(path, origin);
    url.search = new URLSearchParams(query);
    try {
      const result = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { accept: 'application/json', authorization: `token ${key}:${secret}` } });
      if (!result.ok) throw new Error();
      return await result.json();
    } catch { throw new Error('ERP read failed.'); }
  } };
}

async function readType(site, type) {
  const dt = encodeURIComponent(type);
  const { data: meta } = await site.get(`/api/resource/DocType/${dt}`);
  if (meta?.name !== type || !Number(meta.custom) || Boolean(Number(meta.istable)) !== children.includes(type) ||
      !Array.isArray(meta.fields) || !Array.isArray(meta.permissions)) throw new Error();
  if (children.includes(type)) return { schema: sum(schema(meta)), rows: null };
  const rows = new Map();
  for (let start = 0; start <= maxRows;) {
    const { data: page } = await site.get(`/api/resource/${dt}`, { fields: '["name"]', limit_page_length: String(pageSize),
      limit_start: String(start), order_by: 'name asc' });
    if (!Array.isArray(page) || page.length > pageSize || start + page.length > maxRows) throw new Error();
    for (const { name } of page) {
      if (typeof name !== 'string' || !name || rows.has(name)) throw new Error();
      const { data: doc } = await site.get(`/api/resource/${dt}/${encodeURIComponent(name)}`);
      if (doc?.name !== name || doc.doctype !== type) throw new Error();
      if (type === 'Daily Report' && !['activities', 'crew'].every(key => Array.isArray(doc[key]))) throw new Error();
      rows.set(name, sum(doc));
    }
    if (!page.length) return { schema: sum(schema(meta)), rows };
    start += page.length;
  }
  throw new Error();
}

export async function verifyReplacement({ current, replacement, fetchImpl = fetch }) {
  const sites = [current, replacement].map(({ url, key, secret }) => connect(url, key, secret, fetchImpl));
  if (sites[0].origin === sites[1].origin) throw new Error('Current and replacement must be distinct origins.');
  const auth = await Promise.all(sites.map(async site => {
    try {
      const { message } = await site.get('/api/method/frappe.auth.get_logged_user');
      return typeof message === 'string' && !!message.trim() && message !== 'Guest';
    } catch { return false; }
  }));
  if (!auth.every(Boolean)) return { ok: false, siteAuth: auth, types: [] };
  const reports = [];
  for (const doctype of types) {
    const [old, next] = await Promise.all(sites.map(site => readType(site, doctype).catch(() => null)));
    if (!old || !next) {
      reports.push({ doctype, ok: false, currentReadable: !!old, replacementReadable: !!next });
      continue;
    }
    const schemaMatches = old.schema === next.schema;
    const recordsMatch = old.rows === null ? next.rows === null : next.rows !== null &&
      old.rows.size === next.rows.size && [...old.rows].every(([name, digest]) => digest === next.rows.get(name));
    reports.push({ doctype, ok: schemaMatches && recordsMatch, schemaMatches, recordsMatch,
      currentCount: old.rows?.size ?? null, replacementCount: next.rows?.size ?? null });
  }
  return { ok: reports.every(x => x.ok), siteAuth: auth, types: reports };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = prefix => ({ url: process.env[`${prefix}_URL`], key: process.env[`${prefix}_API_KEY`], secret: process.env[`${prefix}_API_SECRET`] });
  try {
    const report = await verifyReplacement({ current: config('ERP_CURRENT'), replacement: config('ERP_REPLACEMENT') });
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } catch {
    console.error('ERP replacement preflight could not run. Check both distinct HTTPS endpoints and token inputs.');
    process.exitCode = 1;
  }
}
