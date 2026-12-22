import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { stageRegistrationPool } from './pool-db.mjs';
import { stateChange, stateEnabled, stateLoad } from './state-store.mjs';
import { statelessRuntime } from './stateless-runtime.mjs';

const initial = () => ({ companies: {} });
function validated(doc) {
  if (!doc?.companies || typeof doc.companies !== 'object' || Array.isArray(doc.companies)) throw new Error('Invalid company registry.');
  return doc;
}
async function readFileRegistry(directory) {
  try { return validated(JSON.parse(await fs.readFile(path.join(directory, 'registry.json'), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return initial(); throw error; }
}
export async function readCompanyRegistry(directory) {
  if (statelessRuntime()) return statelessRuntime().registry;
  if (stateEnabled()) return validated((await stateLoad('registry')) ?? initial());
  return readFileRegistry(directory);
}

async function publishFile(directory, doc) {
  await fs.mkdir(directory, { recursive: true });
  const temp = path.join(directory, `.registry-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temp, JSON.stringify(doc, null, 2), { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, path.join(directory, 'registry.json'));
  } finally { await fs.unlink(temp).catch(() => {}); }
}

let queue = Promise.resolve();
export function changeCompany(directory, id, change) {
  const work = queue.then(async () => {
    if (statelessRuntime()) throw new Error('Stateless registry is read-only.');
    let undoBinding;
    const db = stateEnabled();
    const mutate = (document) => {
      const doc = validated(document);
      const existing = Object.hasOwn(doc.companies, id) ? doc.companies[id] : null;
      const next = change(existing);
      if (!next) return { changed: false, value: null };
      if (!existing) undoBinding = stageRegistrationPool(id);
      doc.companies[id] = next;
      return { changed: true, value: next };
    };
    try {
      if (db) return await stateChange('registry', initial(), mutate);
      const doc = await readFileRegistry(directory);
      const result = mutate(doc);
      if (result.changed) await publishFile(directory, doc);
      return result.value;
    } catch (error) {
      if (undoBinding) {
        try {
          // A PostgreSQL connection can drop after commit. Preserve the pool
          // when the result cannot be confirmed, never remove a visible binding.
          const registry = await readCompanyRegistry(directory);
          if (!Object.hasOwn(registry.companies, id)) undoBinding();
        } catch { console.error('Company registration requires binding reconciliation.'); }
      }
      throw error;
    }
  });
  queue = work.catch(() => {});
  return work;
}
