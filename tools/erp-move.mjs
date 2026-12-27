// erp-move.mjs - copy DocType definitions from one Frappe site to another.
// Usage: node erp-move.mjs list | export | import | verify
// Config: ~/erp-old.json and ~/erp-new.json  {"url":"https://..","key":"..","secret":".."}
// Records are NOT copied. Nothing is ever deleted or updated.
import fs from 'node:fs';
import os from 'node:os';

const home = os.homedir(), store = home + '/erp-schema.json';
const cfg = n => JSON.parse(fs.readFileSync(`${home}/erp-${n}.json`, 'utf8'));
const enc = encodeURIComponent;

async function api(c, path, body) {
  const r = await fetch(c.url.replace(/\/+$/, '') + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `token ${c.key}:${c.secret}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body && JSON.stringify(body), redirect: 'error' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status} ${j.exc_type || ''}`), { status: r.status });
  return j.data;
}

// custom DocTypes, plus any names listed in ~/erp-doctypes.txt (one per line)
async function names(c) {
  const q = `/api/resource/DocType?filters=${enc('[["custom","=",1]]')}&limit_page_length=0`;
  const set = new Set((await api(c, q)).map(d => d.name));
  const extra = home + '/erp-doctypes.txt';
  if (fs.existsSync(extra)) fs.readFileSync(extra, 'utf8').split('\n').map(s => s.trim()).filter(Boolean).forEach(n => set.add(n));
  return [...set].sort();
}

const DROP = ['creation', 'modified', 'modified_by', 'owner', 'parent', 'parentfield', 'parenttype', 'idx', 'docstatus', 'migration_hash'];
const clean = (o, child) => Array.isArray(o) ? o.map(x => clean(x, true)) :
  o && typeof o === 'object' ? Object.fromEntries(Object.entries(o)
    .filter(([k]) => !DROP.includes(k) && !(child && k === 'name')).map(([k, v]) => [k, clean(v, true)])) : o;

async function exists(c, type, name) {
  try { await api(c, `/api/resource/${type}/${enc(name)}`); return true; }
  catch (e) { if (e.status === 404) return false; throw e; }
}

const cmd = process.argv[2];
try {
  if (cmd === 'list') {
    const n = await names(cfg('old'));
    n.forEach(x => console.log(' ', x));
    console.log('TOTAL', n.length);
  } else if (cmd === 'export') {
    const c = cfg('old'), out = [];
    for (const n of await names(c)) out.push(clean(await api(c, `/api/resource/DocType/${enc(n)}`), false));
    fs.writeFileSync(store, JSON.stringify(out, null, 1), { mode: 0o600 });
    console.log('EXPORTED', out.length, '->', store);
  } else if (cmd === 'import') {
    const c = cfg('new');
    if (c.url === cfg('old').url) throw new Error('old and new url are the same');
    let todo = JSON.parse(fs.readFileSync(store, 'utf8'));
    for (const role of new Set(todo.flatMap(d => (d.permissions || []).map(p => p.role))))
      if (!await exists(c, 'Role', role)) await api(c, '/api/resource/Role', { role_name: role, desk_access: 1 });
    todo.sort((a, b) => (b.istable || 0) - (a.istable || 0));
    let errors = {};
    for (let progress = true; progress && todo.length;) {   // retry while linked types appear
      progress = false; const rest = [];
      for (const d of todo) {
        try {
          if (await exists(c, 'DocType', d.name)) console.log('SKIP (exists)', d.name);
          else { await api(c, '/api/resource/DocType', { ...d, custom: 1, module: 'Custom' }); console.log('CREATED', d.name); }
          progress = true;
        } catch (e) { errors[d.name] = e.message; rest.push(d); }
      }
      todo = rest;
    }
    todo.forEach(d => console.log('FAILED', d.name, errors[d.name]));
    console.log(todo.length ? 'IMPORT_INCOMPLETE' : 'IMPORT_DONE');
    if (todo.length) process.exitCode = 1;
  } else if (cmd === 'verify') {
    const c = cfg('new'); let bad = 0;
    const src = JSON.parse(fs.readFileSync(store, 'utf8'));
    for (const d of src) {
      if (!await exists(c, 'DocType', d.name)) { console.log('MISSING', d.name); bad++; continue; }
      const t = await api(c, `/api/resource/DocType/${enc(d.name)}`);
      const have = new Set(t.fields.map(f => `${f.fieldname}:${f.fieldtype}:${f.options || ''}`));
      const miss = d.fields.filter(f => !have.has(`${f.fieldname}:${f.fieldtype}:${f.options || ''}`));
      if (miss.length) { console.log('DIFF', d.name, miss.map(f => f.fieldname).join(',')); bad++; }
    }
    console.log(bad ? 'VERIFY_FAILED ' + bad : 'VERIFY_OK ' + src.length);
    if (bad) process.exitCode = 1;
  } else console.log('use: list | export | import | verify');
} catch (e) { console.log('ERROR', e.message); process.exitCode = 1; }
