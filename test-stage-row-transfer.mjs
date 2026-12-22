import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transferStageRow, removeExactStagedPayload } from './stage-row-transfer.mjs';

const staged = (id, doc = '{"example":true}') => ({ collection: 'test:fixture', id, doc });

function fixture(rows) {
  const data = new Map(rows.map(row => [`${row.collection}:${row.id}`, row.doc]));
  const calls = [];
  const conn = { async query(sql, [collection, id, exactCollection, exactId, payload]) {
    assert.equal(sql, 'DELETE FROM stage_docs WHERE collection = ? AND id = ? AND BINARY collection = BINARY ? AND BINARY id = BINARY ? AND BINARY doc = BINARY ?');
    assert.equal(exactCollection, collection);
    assert.equal(exactId, id);
    calls.push({ collection, id });
    const key = `${collection}:${id}`;
    const match = data.get(key) === payload;
    if (match) data.delete(key);
    return [{ affectedRows: +match }];
  } };
  return { data, calls, removeIfUnchanged: (...args) => removeExactStagedPayload(conn, ...args) };
}

test('a failed copy never deletes its row or stops a later confirmed copy from purging', async () => {
  const failed = staged('failed'), ok = staged('ok');
  const f = fixture([failed, ok]);
  const outcome = [];
  for (const row of [failed, ok]) outcome.push(await transferStageRow(row, { ...f, purge: true,
    copy: async () => { if (row === failed) throw Error('no commit'); } }));
  assert.deepEqual(outcome, [{ copied: false, cleanup: 'not_requested' }, { copied: true, cleanup: 'deleted' }]);
  assert.deepEqual(f.calls, [{ collection: ok.collection, id: ok.id }]);
  assert.equal(f.data.size, 1);
});

test('updates during a copy and other tenants remain staged, even for same record ID', async () => {
  const row = staged('same');
  const other = { ...row, collection: 'other:fixture' };
  const f = fixture([row, other]);
  const changed = await transferStageRow(row, { ...f, purge: true,
    copy: async () => f.data.set(`${row.collection}:${row.id}`, '{"example":false}') });
  assert.equal(changed.cleanup, 'changed_or_already_removed');
  assert.equal(f.data.get(`${row.collection}:${row.id}`), '{"example":false}');
  assert.equal(f.data.get(`${other.collection}:${other.id}`), other.doc);
});

test('cleanup failure is recorded distinctly and can be retried without losing the staged row', async () => {
  const row = staged('retry');
  const f = fixture([row]);
  let copies = 0;
  const copy = async () => { copies++; };
  const failure = await transferStageRow(row, { copy, purge: true, removeIfUnchanged: async () => { throw Error('offline'); } });
  assert.deepEqual(failure, { copied: true, cleanup: 'failed' });
  assert.equal(f.data.size, 1);
  assert.equal((await transferStageRow(row, { ...f, copy, purge: true })).cleanup, 'deleted');
  assert.equal(copies, 2);
});

test('dry runs never write or delete and copy-only runs never purge', async () => {
  const row = staged('preview');
  const f = fixture([row]);
  let copies = 0;
  const copy = async () => { copies++; };
  await transferStageRow(row, { ...f, copy, purge: true, dryRun: true });
  assert.equal(copies, 0);
  assert.equal((await transferStageRow(row, { ...f, copy, purge: false })).cleanup, 'not_requested');
  assert.equal(copies, 1);
  assert.equal(f.calls.length, 0);
});
