import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { gzipSync } from 'node:zlib';
import { createHash, webcrypto } from 'node:crypto';
import { DB_STORES, expandPartitions, validateRecords } from './shard-format.mjs';

export const MAX_CHECKPOINT_BYTES = 64 * 1024 * 1024;
export const checkpointDigest = async bytes => Buffer.from(await webcrypto.subtle.digest('SHA-256',bytes)).toString('hex');

if (!isMainThread) {
  const { header, raw } = workerData;
  const shards = Object.fromEntries(DB_STORES.map((slot,i) => {
    const parsed = expandPartitions(JSON.parse(Buffer.from(raw[i]).toString('utf8')));
    validateRecords(parsed,slot);
    return [slot,parsed];
  }));
  const serialized = Buffer.from(JSON.stringify({ ...header, shards }));
  if (serialized.length > MAX_CHECKPOINT_BYTES) parentPort.postMessage({ tooLarge: true });
  else {
    // A compact local checkpoint without level-9 CPU cost. Compress on the
    // worker thread, separate from both HTTP and file snapshot locks.
    const bytes = gzipSync(serialized,{level: 3});
    parentPort.postMessage({bytes,sha256:createHash('sha256').update(bytes).digest('hex'),checkpointAt:header.created_at,
      checkpointId:header.checkpoint_id,destination:header.destination});
  }
}

export function encodeCheckpoint(snapshot) {
  return new Promise((resolve,reject) => {
    const worker = new Worker(new URL(import.meta.url),{workerData:snapshot, resourceLimits:{maxOldGenerationSizeMb:256}});
    worker.once('message', result => {
      if (result.tooLarge) return reject(Object.assign(new Error('الحزمة أكبر من حد المختبر'),{status:413}));
      resolve({...result,bytes:Buffer.from(result.bytes)});
    });
    worker.once('error',reject);
    worker.once('exit', code => reject(new Error(`Checkpoint worker exited without output (${code})`)));
  });
}
