import crypto from 'node:crypto';
import { listSourceIds, isSourceDisabled } from './mariadb-sources.mjs';

const VNODES = Number(process.env.MARIADB_SHARD_VNODES || 256);
let ring = null;
let ringKey = '';

export function rebuildRing() {
  const ids = listSourceIds().slice().sort();
  const key = ids.join(',');
  if (ring && ringKey === key) return ring;
  const vnodes = [];
  for (const id of ids) {
    for (let i = 0; i < VNODES; i++) {
      const hash = crypto.createHash('sha1').update(id + '#' + i).digest('hex');
      vnodes.push({ hash, id });
    }
  }
  vnodes.sort((a, b) => a.hash.localeCompare(b.hash));
  ring = vnodes;
  ringKey = key;
  return ring;
}

export function pickShard(tenantOrCollection, collectionOrId, maybeId) {
  let tenant, collection, id;
  if (maybeId === undefined) {
    tenant = process.env.BRIDGE_TENANT || 'fiaid';
    collection = tenantOrCollection;
    id = collectionOrId;
  } else {
    tenant = tenantOrCollection;
    collection = collectionOrId;
    id = maybeId;
  }
  const r = rebuildRing();
  if (!r.length) throw new Error('no mariadb sources configured');
  const h = crypto.createHash('sha1').update(String(tenant) + ':' + String(collection) + ':' + String(id)).digest('hex');
  let lo = 0, hi = r.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (r[mid].hash < h) lo = mid + 1;
    else hi = mid;
  }
  if (r[lo].hash < h) lo = (lo + 1) % r.length;
  return r[lo].id;
}

export function pickShardWithFallback(tenantOrCollection, collectionOrId, maybeId) {
  let tenant, collection, id;
  if (maybeId === undefined) {
    tenant = process.env.BRIDGE_TENANT || 'fiaid';
    collection = tenantOrCollection;
    id = collectionOrId;
  } else {
    tenant = tenantOrCollection;
    collection = collectionOrId;
    id = maybeId;
  }
  const r = rebuildRing();
  if (!r.length) throw new Error('no mariadb sources configured');
  const h = crypto.createHash('sha1').update(String(tenant) + ':' + String(collection) + ':' + String(id)).digest('hex');

  let lo = 0, hi = r.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (r[mid].hash < h) lo = mid + 1;
    else hi = mid;
  }
  if (r[lo].hash < h) lo = (lo + 1) % r.length;

  for (let i = 0; i < r.length; i++) {
    const idx = (lo + i) % r.length;
    const shardId = r[idx].id;
    if (!isSourceDisabled(shardId)) return shardId;
  }
  return r[lo].id;
}

export function ringInfo() {
  const r = rebuildRing();
  const byId = {};
  for (const v of r) byId[v.id] = (byId[v.id] || 0) + 1;
  return { totalVnodes: r.length, sources: listSourceIds(), vnodesPerSource: byId };
}
