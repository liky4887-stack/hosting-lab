import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stateEnabled, stateLoad, stateSave } from './state-store.mjs';
import { boundTenant, statelessMode, statelessRuntime } from './stateless-runtime.mjs';

const COLLECTION = 'apikeys';
const FILE_PATH = path.join(process.env.HOME || process.cwd(), '.hosting-lab-apikeys.json');

function hashKey(raw) { return crypto.createHash('sha256').update(raw).digest('hex'); }

async function loadStore() {
  if (stateEnabled()) {
    try { const d = await stateLoad(COLLECTION); if (d && Array.isArray(d.keys)) return d; return { keys: [] }; }
    catch { if (statelessMode()) throw new Error('Remote API key metadata is unavailable.'); }
  }
  try {
    if (fs.existsSync(FILE_PATH)) {
      const d = JSON.parse(fs.readFileSync(FILE_PATH, 'utf8'));
      if (d && Array.isArray(d.keys)) return d;
    }
  } catch {}
  return { keys: [] };
}

async function saveStore(store) {
  if (stateEnabled()) {
    try { await stateSave(COLLECTION, store); return; }
    catch (e) { if (statelessMode()) throw new Error('Remote API key metadata write failed.'); console.error('apikeys state save failed:', e.message); }
  }
  try { fs.writeFileSync(FILE_PATH, JSON.stringify(store, null, 2)); try { fs.chmodSync(FILE_PATH, 0o600); } catch {} }
  catch (e) { console.error('apikeys file save failed:', e.message); }
}

export async function createApiKey({ cid, label, scopes }) {
  boundTenant(cid);
  if (!cid || !/^[a-z][a-z0-9-]{1,30}$/.test(cid)) throw new Error('invalid cid');
  const raw = 'hl_' + crypto.randomBytes(24).toString('base64url');
  const valid = ['read', 'write', 'admin'];
  const given = Array.isArray(scopes) ? scopes.filter(s => valid.includes(s)) : [];
  const finalScopes = given.length ? given : ['read', 'write'];
  const key = {
    id: 'key_' + crypto.randomBytes(8).toString('hex'),
    cid, label: String(label || 'unnamed').slice(0, 120),
    hash: hashKey(raw), scopes: finalScopes,
    createdAt: new Date().toISOString(), lastUsedAt: null, revokedAt: null,
  };
  const store = await loadStore(); store.keys.push(key); await saveStore(store);
  const { hash, ...safe } = key;
  return { raw, key: safe };
}

export async function verifyApiKey(raw) {
  if (!raw || !/^hl_[A-Za-z0-9_-]{20,}$/.test(raw)) return null;
  const h = hashKey(raw);
  const store = await loadStore();
  const key = store.keys.find(k => k.hash === h && !k.revokedAt);
  if (!key || (statelessRuntime() && key.cid !== statelessRuntime().tenant)) return null;
  key.lastUsedAt = new Date().toISOString();
  await saveStore(store);
  return { id: key.id, cid: key.cid, label: key.label, scopes: key.scopes };
}

export async function listApiKeys(cid) {
  if (statelessRuntime()) { cid ??= statelessRuntime().tenant; boundTenant(cid); }
  const store = await loadStore();
  return store.keys.filter(k => !k.revokedAt && (!cid || k.cid === cid))
    .map(k => ({ id: k.id, cid: k.cid, label: k.label, scopes: k.scopes, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt }));
}

export async function revokeApiKey(id) {
  const store = await loadStore();
  const k = store.keys.find(x => x.id === id);
  if (!k || (statelessRuntime() && k.cid !== statelessRuntime().tenant)) return false;
  k.revokedAt = new Date().toISOString();
  await saveStore(store);
  return true;
}
