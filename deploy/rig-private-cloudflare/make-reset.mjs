import { createHash, createHmac, randomBytes, scrypt as scryptCb } from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const scrypt = promisify(scryptCb);
const profile = { N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024 };
const outDir = path.join(process.env.HOME, 'rig-diag');
const codes = JSON.parse(fs.readFileSync(path.join(outDir, 'codes.json'), 'utf8'));

const roles = [
  { code: '001', identity: 'operation-manager',     scope: 'fleet',    domains: ['task-analytics'] },
  { code: '002', identity: 'superintendent',        scope: 'fleet',    domains: ['rig-identity','rig-status','task-analytics','drilling','mechanical','electrical','hse','rig-stores'] },
  { code: '003', identity: 'safety-director',       scope: 'fleet',    domains: ['hse'] },
  { code: '004', identity: 'safety-officer',        scope: 'own',      domains: ['hse'] },
  { code: '005', identity: 'mechanical-supervisor', scope: 'fleet',    domains: ['mechanical'] },
  { code: '006', identity: 'electrical-supervisor', scope: 'fleet',    domains: ['electrical'] },
  { code: '007', identity: 'mechanic',              scope: 'assigned', domains: ['mechanical'] },
  { code: '008', identity: 'electrician',           scope: 'assigned', domains: ['electrical'] },
  { code: '009', identity: 'tool-pusher',           scope: 'own',      domains: ['drilling'] },
  { code: '010', identity: 'night-pusher',          scope: 'own',      domains: ['drilling'] },
  { code: '011', identity: 'driller',               scope: 'own',      domains: ['driller-record'] },
  { code: '012', identity: 'rig-storeman',          scope: 'own',      domains: ['rig-stores'] },
];

const pointDomain = {
  p01: 'rig-identity',
  p02: 'rig-status',
  p03: 'driller-record',
  p04: 'driller-record',
  p06: 'drilling',
  p07: 'mechanical',
  p08: 'electrical',
  p09: 'mechanical',
  p11: 'rig-stores',
  p12: 'drilling',
  p14: 'hse',
  p15: 'hse',
  p16: 'hse',
  p18: 'task-analytics',
};

const points = Object.keys(pointDomain);
const slotName = 'Rig 01';

const members = roles.map((r) => {
  const rolePoints = points.filter((p) => r.domains.includes(pointDomain[p]));
  const items = rolePoints.map((p) => ({ point: p, name: slotName, view: true, edit: false }));
  return {
    identity: r.identity,
    viewOnly: true,
    grants: [{ slot: 1, points: rolePoints, writePoints: [], artwork: null, items }],
  };
});

const profiles = roles.map((r) => ({
  identity: r.identity,
  role: r.identity,
  assignedSlots: (r.scope === 'own' || r.scope === 'assigned') ? [1] : [],
}));

const classifications = points.map((p) => ({
  slot: 1, point: p, name: slotName, domain: pointDomain[p],
}));

const cfg = {
  tenant: 'fiaid',
  manifest: {
    slots: [{ slot: 1, status: 'linked', rig: slotName, points,
      records: Object.fromEntries(points.map((p) => [p, slotName])) }],
    members,
    artwork: {},
  },
  profiles,
  classifications,
};

const seedFile = path.join(outDir, 'reset-v3-seed.txt');
let seed;
if (fs.existsSync(seedFile)) {
  seed = fs.readFileSync(seedFile, 'utf8').trim();
  console.log('REUSING existing seed');
} else {
  seed = randomBytes(32).toString('hex');
  fs.writeFileSync(seedFile, seed + '\n');
  fs.chmodSync(seedFile, 0o600);
  console.log('WROTE new seed');
}

const indexKey = createHash('sha256').update(JSON.stringify(['rig-registry-index-seed/v1', seed])).digest();

const records = [];
for (const r of roles) {
  const code = codes[r.code];
  const saltBuf = randomBytes(16);
  const salt = saltBuf.toString('hex');
  const digest = (await scrypt(code, saltBuf, 32, profile)).toString('hex');
  const revision = randomBytes(16).toString('hex');
  const codeIndex = createHmac('sha256', indexKey).update(JSON.stringify(['rig-personal', 'fiaid', code])).digest('hex');
  records.push({ tenant: 'fiaid', identity: r.identity, scheme: 'rig-app-code-v1', active: true, revision, codeIndex, salt, digest });
}

fs.writeFileSync(path.join(outDir, 'reset-v3-manifest.json'), JSON.stringify(cfg));
fs.writeFileSync(path.join(outDir, 'reset-v3-records.json'), JSON.stringify(records, null, 2));
fs.chmodSync(path.join(outDir, 'reset-v3-records.json'), 0o600);
console.log('WROTE manifest + records');

const modPath = path.join(process.env.HOME, 'hosting-lab', 'rig-role-envelopes.mjs');
const mod = await import(pathToFileURL(modPath).href);
console.log('DIAG approvedIdentity("Rig 01"):', mod.approvedIdentity('Rig 01'));
console.log('DIAG classifications:', classifications.length,
  'unique:', new Set(classifications.map(x => `${x.slot}|${x.point}|${x.name}`)).size);

for (const m of members) {
  const c = m.grants[0] ? m.grants[0].points.length : 0;
  console.log('  member', m.identity.padEnd(24), '→ points:', c);
}

try {
  const res = mod.checkRigEnrollmentManifest(cfg);
  console.log('✅ CHECK_OK:', JSON.stringify(res));
} catch (e) {
  console.log('❌ CHECK_ERROR:', e.message);
  process.exit(1);
}
