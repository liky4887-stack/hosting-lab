import { ensureShardSchema, loadShardData, saveShardData, insertShardRecord, shardStamp, isShardConfigured, closeShardPools } from './db.mjs';

for (const n of [1, 2, 3, 4, 5]) {
  if (!isShardConfigured(n)) {
    console.log(`store-${n}: NOT configured (using local JSON fallback)`);
    continue;
  }
  await ensureShardSchema(n, { reset: true });
  await saveShardData(n, 'tenant-test', 1, { collections: {} });
  await insertShardRecord(n, 'tenant-test', 1, 'test', { id: 'ping', ok: true, at: new Date().toISOString() });
  const data = await loadShardData(n, 'tenant-test', 1);
  const stamp = await shardStamp(n, 'tenant-test', 1);
  console.log(`store-${n}: OK`, JSON.stringify(data), 'stamp=', stamp);
}
await closeShardPools();
