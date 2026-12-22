import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rigSchemaNames, replacementCredentials, orderRigSchemas, installMimicWithSupport } from './erp-replacement-support.mjs';
const schemas = rigSchemaNames.map(name => ({ name, istable: Number(name === 'Daily Report Activity' || name === 'Daily Report Crew'), fields: [], permissions: [] }));
const doc = name => ({ ...schemas.find(d => d.name === name), module: 'Rig Platform', custom: 1 });
const fake = ({ onWrite = () => null } = {}) => {
  const rows = new Map();
  let module = false;
  const result = (status, body = {}) => ({ status, body });
  const posted = [];
  const request = async (method, path, body) => {
    const name = decodeURIComponent(path.split('/').at(-1));
    if (method === 'GET') {
      if (name === 'frappe.auth.get_logged_user') return result(200, { message: 'fixture' });
      if (name === 'Rig Platform') return module ? result(200, { data: { name, custom: 1 } }) : result(404);
      return rows.has(name) ? result(200, { data: rows.get(name) }) : result(404);
    }
    posted.push(body?.name ?? 'module');
    if (name === 'Module Def') { module = true; return result(200); }
    const write = onWrite(body, rows, posted);
    if (write) return write;
    rows.set(body.name, doc(body.name));
    return result(200);
  };
  return { request, posted, rows };
};

test('automatic credentials are exact-origin and manual is explicit; the active host is refused', () => {
  const base = { active: 'https://old.invalid', target: 'https://new.invalid', automatic: { 'https://new.invalid': { key: 'a', secret: 'b' } }, manual: { key: 'c', secret: 'd' } };
  assert.equal(replacementCredentials(base).key, 'a');
  assert.equal(replacementCredentials({ ...base, mode: 'manual' }).key, 'c');
  assert.throws(() => replacementCredentials({ ...base, automatic: {} }));
  assert.throws(() => replacementCredentials({ ...base, target: 'https://old.invalid:444' }));
  assert.throws(() => replacementCredentials({ ...base, target: 'https://new.invalid/changed' }));
});

test('dry run lists the missing types without writes; dependency cycles refuse the plan', async () => {
  const { request, posted } = fake();
  const preview = await installMimicWithSupport({ schemas, request });
  assert.equal(preview.missing.length, 22);
  assert.equal(preview.ready, false);
  assert.deepEqual(posted, []);
  const cycle = schemas.map(d => ({ ...d }));
  for (const [a,b] of [[0,1],[1,0]]) cycle[a].fields = [{ fieldtype: 'Link', options: cycle[b].name }];
  assert.throws(() => orderRigSchemas(cycle), /Cyclic/);
});

test('a transient create failure is retried; a lost successful reply is verified not duplicated', async () => {
  const { request, posted } = fake({ onWrite(body, rows, calls) {
    if (body.name === 'Rig' && calls.filter(x => x === 'Rig').length === 1) return { status: 503 };
    if (body.name === 'Daily Report') { rows.set(body.name, doc(body.name)); return { status: 0 }; }
  } });
  const result = await installMimicWithSupport({ schemas, request, wait: async () => {}, apply: true });
  assert.equal(result.checkedTypes, 22);
  assert.equal(posted.filter(x => x === 'Rig').length, 2);
  assert.equal(posted.filter(x => x === 'Daily Report').length, 1);
});

test('a permanent or partial failure is not reported as ready', async () => {
  const { request, rows } = fake({ onWrite(body) { if (body.name === 'Rig') return { status: 403 }; } });
  await assert.rejects(installMimicWithSupport({ schemas, request, apply: true }), /not ready/);
  assert.ok(rows.size > 0 && rows.size < 22);
});
