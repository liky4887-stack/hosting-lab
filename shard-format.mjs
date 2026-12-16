// Shared pure validation for request handling and the local checkpoint encoder.
const requested = Number(process.env.LAB_SHARD_COUNT) || 4;
const shardCount = Number.isInteger(requested) && requested >= 1 && requested <= 9 ? requested : 4;
export const DB_STORES = Object.freeze(Array.from({ length: shardCount }, (_, i) => `store-${i + 1}`));
export function validateRecords(data, store) {
  if (!data?.collections || Object.getPrototypeOf(data.collections) !== Object.prototype) throw new Error('invalid shard');
  for (const [name, docs] of Object.entries(data.collections)) {
    if (!Array.isArray(docs) || docs.some(d => !d || typeof d.id !== 'string' || routeStore(name, d.id) !== store) ||
      new Set(docs.map(d => d.id)).size !== docs.length) throw new Error('invalid shard records');
  }
}
export function routeStore(collection, id) {
  let h = 0;
  for (const ch of `${collection}:${id}`) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return DB_STORES[h % DB_STORES.length];
}
const monthOf = d => /^\d{4}-(0[1-9]|1[0-2])/.test(d.created_at ?? '') ? d.created_at.slice(0,7) : 'legacy';
export function partitionForDisk(data) {
  const partitions = Object.create(null);
  for (const [name, records] of Object.entries(data.collections)) {
    for (const d of records) {
      const month = monthOf(d);
      partitions[month] ??= Object.create(null);
      (partitions[month][name] ??= []).push(d);
    }
  }
  return { format: 2, partitions };
}
export function expandPartitions(raw, month) {
  // Legacy files and checked-in synthetic fixtures use the portable format.
  if (raw.format !== 2) {
    if (!month) return raw;
    return { collections: Object.fromEntries(Object.entries(raw.collections).map(([n, docs]) => [n, docs.filter(d=>monthOf(d)===month)])) };
  }
  if (!raw.partitions || Object.getPrototypeOf(raw.partitions) !== Object.prototype) throw new Error('invalid shard partitions');
  const collections = Object.create(null);
  for (const [key,bucket] of Object.entries(raw.partitions)) {
    if (month && key !== month) continue;
    if (!bucket || Object.getPrototypeOf(bucket) !== Object.prototype) throw new Error('invalid partition bucket');
    for (const [name, records] of Object.entries(bucket)) {
      if (!Array.isArray(records) || records.some(d=>monthOf(d)!==key)) throw new Error('record in wrong month');
      (collections[name] ??= []).push(...records);
    }
  }
  return { collections: { ...collections } };
}
