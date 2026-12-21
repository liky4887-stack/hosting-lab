import fs from 'node:fs';
import path from 'node:path';
import { getErpLink, erpRequest } from './erp.mjs';

const CID = 'fiaid';
const DOCTYPE_ROOT = process.env.RIG_DOCTYPE_ROOT || path.join(process.env.HOME, 'rig-platform-cloud-app/rig_platform/rig_platform/doctype');

const link = await getErpLink(CID);
if (!link) throw new Error('no erp_link for ' + CID);

const roles = new Set();
for (const name of fs.readdirSync(DOCTYPE_ROOT)) {
  const dir = path.join(DOCTYPE_ROOT, name);
  if (!fs.statSync(dir).isDirectory()) continue;
  const jsonFile = fs.readdirSync(dir).find(f => f.endsWith('.json'));
  if (!jsonFile) continue;
  const meta = JSON.parse(fs.readFileSync(path.join(dir, jsonFile), 'utf8'));
  for (const p of (meta.permissions || [])) {
    if (p && p.role) roles.add(p.role);
  }
}

const sorted = [...roles].sort();
console.log('roles referenced:', sorted.join(', '));

let created = 0, existed = 0, failed = 0;
for (const role of sorted) {
  try {
    try {
      await erpRequest(link, `/api/resource/Role/${encodeURIComponent(role)}`);
      console.log('  exists:', role); existed++;
      continue;
    } catch { /* 404 → create */ }
    await erpRequest(link, '/api/resource/Role', {
      method: 'POST',
      body: { role_name: role, desk_access: 1, is_custom: 1 },
    });
    console.log('  created:', role); created++;
  } catch (e) {
    console.log('  failed:', role, '->', String(e.message).slice(0, 180)); failed++;
  }
}
console.log(`\nsummary: created=${created} existed=${existed} failed=${failed}`);
