import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyReplacement } from './erp-replacement-preflight.mjs';

const current = { url: 'https://old.example', key: 'old-key', secret: 'old-secret' };
const replacement = { url: 'https://new.example', key: 'new-key', secret: 'new-secret' };
const mock = (change = () => null) => async (url, init) => {
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  const next = url.origin === replacement.url;
  assert.equal(init.headers.authorization, next ? 'token new-key:new-secret' : 'token old-key:old-secret');
  const pieces = url.pathname.split('/').slice(1).map(decodeURIComponent);
  const [, , type, id] = pieces;
  const response = change({ next, type, id, url });
  if (response) return response;
  if (type === 'frappe.auth.get_logged_user') return Response.json({ message: next ? 'new-api' : 'old-api' });
  if (type === 'DocType') return Response.json({ data: { name: id, custom: 1, istable: /^Daily Report (Activity|Crew)$/.test(id) ? 1 : 0,
    fields: [{ fieldname: 'title', fieldtype: 'Data' }], permissions: [] } });
  if (!id) return Response.json({ data: type === 'Daily Report' && url.searchParams.get('limit_start') === '0' ? [{ name: 'DD-1' }] : [] });
  return Response.json({ data: { name: id, doctype: type, activities: [{ code: 'fake' }], crew: [] } });
};

test('read-only parity requires all 22 custom schemas and exact record and child contents', async () => {
  const result = await verifyReplacement({ current, replacement, fetchImpl: mock() });
  assert.equal(result.ok, true);
  assert.equal(result.types.length, 22);
  assert.equal(result.types.find(x => x.doctype === 'Daily Report').currentCount, 1);
  assert.equal(result.types.find(x => x.doctype === 'Daily Report Activity').currentCount, null);
  assert.doesNotMatch(JSON.stringify(result), /DD-1|fake|old-api|new-api/);
});

test('a blank replacement, schema gap, changed row or unavailable site never passes', async () => {
  const variants = [
    ({ next, type, id }) => next && type === 'Daily Report' && !id && Response.json({ data: [] }),
    ({ next, type, id }) => next && type === 'DocType' && id === 'Rig' && new Response('missing', { status: 404 }),
    ({ next, type, id }) => next && type === 'Daily Report' && id && Response.json({ data: { name: id, doctype: type, activities: [{ code: 'other' }], crew: [] } }),
    ({ next, type }) => next && type === 'frappe.auth.get_logged_user' && Response.json({ message: 'Guest' }),
  ];
  for (const change of variants) assert.equal((await verifyReplacement({ current, replacement, fetchImpl: mock(change) })).ok, false);
});

test('same site, malformed origins, or missing tokens cannot issue any network requests', async () => {
  let calls = 0;
  const fetchImpl = () => { calls++; throw Error('not expected'); };
  for (const candidate of [current, { ...replacement, url: 'http://new.example' }, { ...replacement, url: 'https://new.example/path' }, { ...replacement, secret: '' }]) {
    await assert.rejects(verifyReplacement({ current, replacement: candidate, fetchImpl }));
  }
  assert.equal(calls, 0);
});

test('pagination repeats or truncated child documents fail rather than silently passing', async () => {
  for (const change of [
    ({ next, type, id }) => next && type === 'Daily Report' && !id && Response.json({ data: Array.from({ length: 100 }, () => ({ name: 'DD-1' })) }),
    ({ next, type, id }) => next && type === 'Daily Report' && id && Response.json({ data: { name: id, doctype: type } }),
  ]) assert.equal((await verifyReplacement({ current, replacement, fetchImpl: mock(change) })).ok, false);
});
