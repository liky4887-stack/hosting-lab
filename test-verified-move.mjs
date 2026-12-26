import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
let rows = [], saved = new Map(), mode = 'ok';
const after = (r, p) => r.collection > p[0] || (r.collection === p[0] && r.id > p[1]);
const same = (r, p) => r.collection === p[0] && r.id === p[1] && r.doc === p[2];
const conn = {query: async (sql, p) => {
  if (sql.startsWith('SHOW')) return [[1]];
  if (sql.startsWith('SELECT COUNT')) return [[{n: rows.length}]];
  if (sql.startsWith('SELECT collection')) return [rows.filter(r => after(r, p)).map(r => ({...r}))];
  if (sql.startsWith('DELETE')) {
    const before = rows.length;
    rows = rows.filter(r => !same(r, p));
    return [{affectedRows: before - rows.length}];
  }
  throw Error('unexpected ' + sql);
}};
mock.module('./mariadb-sources.mjs', {namedExports: {
  withSource: async (_, f) => f(conn), listSourceIds: () => ['a'], getSource: () => ({})}});
mock.module('./shard-format.mjs', {namedExports: {
  DB_STORES: ['store-1'], routeStore: () => 'store-1'}});
mock.module('./pool-db.mjs', {namedExports: {
  isShardConfigured: () => true,
  loadShardData: async () => ({}),
  insertShardRecord: async (n, t, g, c, {id, ...d}) => {
    saved.set(id, mode === 'corrupt' ? {} : d);
    if (mode === 'edit') rows[0].doc = '{"v":2}';
    if (mode === 'new') rows.push({collection: 't:c', id: '0', doc: '{"v":9}'});
  },
  readShardRecord: async (n, t, g, c, id) => saved.get(id) ?? null}});
const {pushSource} = await import('./mariadb-bridge.mjs');
const cases = [['ok', 0, 0], ['corrupt', 1, 1], ['edit', 1, 0], ['new', 1, 0]];
for (const [m, left, failed] of cases) {
  test(m, async () => {
    mode = m;
    saved = new Map();
    rows = [{collection: 't:c', id: '1', doc: '{"v":1}'}];
    const r = await pushSource('a', {wipe: true});
    assert.equal(rows.length, left);
    assert.equal(r.failed, failed);
  });
}
