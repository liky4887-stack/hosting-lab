import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COVERAGE_DOCTYPE, COVERAGE_COLLECTION, privateCollection, privateRigReferenceDefinition, buildPrivateRigReference, syncSelectedPrivateReference } from './rig-private-coverage.mjs';

test('readable, private, canonical projections use verified fields only and do not copy user secrets or file URLs', () => {
  const invoice = buildPrivateRigReference('Sales Invoice', 'test-invoice', { doctype: 'Sales Invoice', name: 'test-invoice',
    company: 'test-company', syntheticSecret: 'never', items: [{ item_code: 'test-item', qty: 2, random: 9 }] });
  assert.deepEqual(JSON.parse(invoice.snapshot), { company: 'test-company', items: [{ item_code: 'test-item', qty: 2 }] });
  assert.deepEqual(JSON.parse(buildPrivateRigReference('User', 'test-user', { doctype: 'User', name: 'test-user',
    enabled: 1, api_secret: 'never', password: 'never', roles: [{ role: 'test-role', reset_password_key: 'never' }] }).snapshot),
  { enabled: 1, roles: [{ role: 'test-role' }] });
  assert.deepEqual(JSON.parse(buildPrivateRigReference('Version', 'test-log', { doctype: 'Version', name: 'test-log',
    ref_doctype: 'File', docname: 'fake-ref', data: 'never' }).snapshot), { ref_doctype: 'File', docname: 'fake-ref' });
  assert.deepEqual(JSON.parse(buildPrivateRigReference('File', 'test-file', { doctype: 'File', name: 'test-file',
    is_private: 1, file_url: 'never', content: 'never' }).snapshot), { is_private: 1 });
  assert.ok(privateCollection(COVERAGE_COLLECTION));
  assert.ok(privateCollection(COVERAGE_COLLECTION.toUpperCase()));
  assert.deepEqual(privateRigReferenceDefinition().permissions.map(x => x.role), ['System Manager']);
});

test('unsupported records, identity changes or partial child payloads fail before creating a reference', () => {
  assert.throws(() => buildPrivateRigReference('Password', 'x', {}));
  assert.throws(() => buildPrivateRigReference('Customer', 'x', { doctype: 'Customer', name: 'y' }));
  assert.throws(() => buildPrivateRigReference('Sales Invoice', 'x', { doctype: 'Sales Invoice', name: 'x' }), /child/);
});

test('projection dry run and unverified connections never write', async () => {
  const calls = [];
  const request = async (method, path) => { calls.push({ method, path }); return { status: 200, data: { doctype: 'Item', name: 'test', item_name: 'test fixture' } }; };
  const mirror = async () => { throw new Error('unexpected mirror'); };
  assert.equal((await syncSelectedPrivateReference({ request, mirror, type: 'Item', name: 'test' })).written, false);
  await assert.rejects(syncSelectedPrivateReference({ request, mirror, type: 'Item', name: 'test', apply: true }), /verified/);
  assert.ok(calls.every(c => c.method === 'GET'));
});

test('approved exact projection verifies ERP readback before sending only to the private mirror', async () => {
  const native = { doctype: 'Item', name: 'test', item_name: 'test fixture' };
  const calls = [];
  let reference;
  const request = async (method, path, body) => {
    calls.push([method, path]);
    if (path === '/api/resource/Item/test') return { status: 200, data: native };
    if (method === 'POST') { reference = { ...body, name: body.record_key }; return { status: 200 }; }
    return reference ? { status: 200, data: reference } : { status: 404 };
  };
  const mirror = async (collection, record) => {
    assert.equal(collection, COVERAGE_COLLECTION);
    assert.equal(record.source_name, 'test');
    assert.equal(calls.at(-1)[0], 'GET');
    assert.equal(record.doctype, COVERAGE_DOCTYPE);
  };
  const run = { request, mirror, type: 'Item', name: 'test', apply: true, boundaryVerified: true };
  assert.equal((await syncSelectedPrivateReference(run)).mirrored, true);
  assert.equal((await syncSelectedPrivateReference(run)).mirrored, true);
  assert.equal(calls.filter(([method]) => method === 'POST').length, 1);
});
