// Synthetic checks use their own temporary state and never touch the dashboard's data.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { gzipSync, gunzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = await fs.mkdtemp(path.join(os.tmpdir(), 'hosting-lab-tests-'));
const testKey = 'A'.repeat(43); // synthetic fixture only
const accessFile = path.join(DATA,'test-accounts.json');
await fs.writeFile(accessFile, JSON.stringify([{role:'owner',sha256:createHash('sha256').update(testKey).digest('hex')}]),{mode:0o600});
const fetch = (url, opts={}) => {
  const headers = new Headers(opts.headers);
  if (new URL(url).hostname !== '127.0.0.1') throw new Error('Unexpected test request target');
  headers.set('Authorization', `Bearer ${testKey}`);
  return globalThis.fetch(url, {...opts, headers});
};
const PORT = 7391;
const base = `http://127.0.0.1:${PORT}`;
const start = (dir=DATA, port=PORT, env={}) => spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT, env: { ...process.env, PORT: String(port), LAB_DATA_DIR: dir, LAB_TEST_FIXTURES: '1', LAB_ACCESS_FILE: accessFile, ...env },
  stdio: ['ignore', 'pipe', 'inherit'],
});
const ready = async (proc) => {
  const timer = setTimeout(() => proc.kill(), 6000);
  try { await Promise.race([once(proc.stdout, 'data'), once(proc,'exit').then(() => { throw new Error('test server exited before startup'); })]); }
  finally { clearTimeout(timer); }
};
let child = start();
const request = (url, body) => fetch(`${base}${url}`, {
  method: 'POST', headers: { accept: 'application/json', 'content-type':'application/json' },
  ...(body ? {body: JSON.stringify(body)} : {}),
});
const slotOp = (slot, op, suffix = '') => request(`/provider/slots/${slot}/${op}${suffix}`);
const checkIds = ['nour','madar'];
const stores = [1,2,3,4].map(n=>`store-${n}`);
const dbFile = (cid, slot, g=1) => path.join(DATA,'db',cid,g===1 ? `${slot}.json` : `${slot}.g${g}.json`);
function records(raw) {
  const obj=JSON.parse(raw);
  if (obj.format!==2) return obj.collections;
  const out={};
  for (const bucket of Object.values(obj.partitions)) for (const [n,docs] of Object.entries(bucket)) (out[n]??=[]).push(...docs);
  return out;
}
const readProvider = async () => JSON.parse(await fs.readFile(path.join(DATA,'provider.json'),'utf8'));
const liveRead = async (cid,slot,p) => fs.readFile(dbFile(cid,slot,p.slots[slot].generation),'utf8');
const siteApi = cid => `/services/${cid}/db/api/محتوى_الموقع`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0, failed = 0;
const names = [];

async function check(name, fn) {
  names.push(name);
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${name}: ${e.message}`);
  }
}

const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

try {
  await ready(child);

  await check('dashboard loads with demo banner', async () => {
    const r = await fetch(`${base}/`);
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('نموذج محلي تجريبي'), 'missing local-demo banner');
    expect(t.includes('لا توجد شركات مستضافة بعد') && !t.includes('شركة النور للتجارة') && !t.includes('شركة المدار التقنية'), 'dashboard is not empty');
  });

  await check('empty lab reports no configured targets, not false health', async () => {
    let status;
    for (let i = 0; i < 40 && !status?.last_completed; i++) {
      status = await fetch(`${base}/controller/status`).then(r => r.json());
      if (!status.last_completed) await wait(25);
    }
    expect(status.last_completed?.results.length === 5 && status.last_completed.results.every(r => r.health === 'not_configured' && r.checked === 0), 'empty slots cannot report OK');
  });

  await check('provider placeholders are visible and disconnected', async () => {
    const r = await fetch(`${base}/`);
    const t = await r.text();
    expect(t.includes('أماكن حسابات المزوّد'), 'placeholder card missing');
    const count = t.split('غير متصل').length - 1;
    expect(count === 5, `expected 5 disconnected placeholders, found ${count}`);
  });

  await check('read-only infrastructure mirrors five disconnected dashboard slots with no fabricated account or expiry', async () => {
    const r=await fetch(`${base}/infrastructure`,{headers:{accept:'application/json'}});
    const slots=await r.json();
    expect(slots.length===5 && new Set(slots.map(s=>s.id)).size===5 && slots.every(s=>s.account===null && s.link===null && s.expiry===null && s.status==='غير متصل'),'status page fabricates an assignment');
    const dashboard=await (await fetch(`${base}/`)).text();
    const details=await (await fetch(`${base}/infrastructure`)).text();
    expect(slots.every(s=>dashboard.includes(s.label) && details.includes(s.label)), 'dashboard and status page differ');
    expect((await request('/infrastructure', {id:'site-host'})).status===405,'status page allows changes');
  });
  await check('five simulated infrastructure accounts include site RAM and DB expiry alerts', async () => {
    const r = await fetch(`${base}/alerts`, {headers:{accept:'application/json'}});
    const alerts = await r.json();
    expect(alerts.some(a=>a.slot==='site-host' && a.kind==='resource' && a.text.includes('RAM')), 'no website RAM warning');
    expect(alerts.some(a=>a.slot==='store-1' && a.kind==='expiry'), 'no DB expiry warning');
    const page = await (await fetch(`${base}/alerts`)).text();
    expect(page.includes('الحسابات الخمسة للمختبر'), 'five-account details missing');
  });
  await check('two fictional companies can be added concurrently', async () => {
    const results = await Promise.all([request('/tenants/add',{id:'nour',name:'شركة النور للتجارة',siteTitle:'النور للتجارة'}),
      request('/tenants/add',{id:'madar',name:'شركة المدار التقنية',siteTitle:'المدار التقنية'})]);
    expect(results.every(r=>r.status===201), `add status ${results.map(r=>r.status)}`);
    const page = await (await fetch(`${base}/`)).text();
    expect(page.includes('شركة النور للتجارة') && page.includes('شركة المدار التقنية'), 'one company lost from registry');
  });

  await check('hosted site serves the static page before db exists', async () => {
    const r = await fetch(`${base}/sites/nour/`);
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('النور للتجارة'), 'missing site title');
    expect(!t.includes('المصدر:'), 'data-path badge shown before db exists');
  });

  await check('backup creation registers a snapshot', async () => {
    const r = await fetch(`${base}/backup?account=nour`, { method: 'POST', redirect: 'follow' });
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('لقطة محلية'), 'snapshot not listed after creation');
  });

  await check('initially only the site service is listed', async () => {
    const r = await fetch(`${base}/?account=nour`);
    const t = await r.text();
    expect(t.includes('>موقع ثابت<'), 'missing site service');
    expect(!t.includes('>مخازن بيانات (٤)<'), 'db service listed before pipeline');
  });

  await check('db pipeline provisions four named stores', async () => {
    const r = await fetch(`${base}/pipeline/run?account=nour&kind=db`, { method: 'POST', redirect: 'follow' });
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('مخازن بيانات (٤)'), 'db service not listed after pipeline');
    expect(t.includes('/services/nour/db'), 'db link missing from portal');
    expect(t.includes('الفحص'), 'pipeline stages not shown');
    const v = await fetch(`${base}/services/nour/db`);
    const vt = await v.text();
    for (const label of ['مخزن-١', 'مخزن-٢', 'مخزن-٣', 'مخزن-٤']) {
      expect(vt.includes(label), `viewer missing ${label}`);
    }
  });

  await check('db round-trip aggregates records across shard placement', async () => {
    const w = await fetch(`${base}/services/nour/db/api/طلبات`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ صنف: 'قهوة', عدد: 3 }),
    });
    expect(w.status === 201, `write status ${w.status}`);
    const stored = await w.json();
    expect(/^store-[1-4]$/.test(stored.store), `unexpected store ${stored.store}`);
    const w2 = await fetch(`${base}/services/nour/db/api/طلبات`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ صنف: 'شاي', عدد: 1 }),
    });
    const stored2 = await w2.json();
    expect(stored.id !== stored2.id, 'records do not have individual keys');
    const r = await fetch(`${base}/services/nour/db/api/طلبات`);
    const data = await r.json();
    expect(r.status === 200, `read status ${r.status}`);
    expect(data.shards.length === 4 && data.docs.length === 2, 'read did not aggregate all four shards');
    expect(data.docs.some((d) => d.صنف === 'قهوة' && d.عدد === 3), 'stored doc not found');
  });

  await check('cache pipeline provisions and registers the service', async () => {
    const r = await fetch(`${base}/pipeline/run?account=nour&kind=cache`, { method: 'POST', redirect: 'follow' });
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('ذاكرة مؤقتة وتنسيق'), 'cache service not listed after pipeline');
    expect(t.includes('/services/nour/cache'), 'cache link missing from portal');
  });

  await check('cache set/get and coordination counter work', async () => {
    const s = await fetch(`${base}/services/nour/cache/api/set`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'جلسة', value: { مستخدم: 'تجريبي' }, ttl_ms: 60000 }),
    });
    expect(s.status === 200, `set status ${s.status}`);
    const g = await fetch(`${base}/services/nour/cache/api/get/جلسة`);
    const got = await g.json();
    expect(got.hit === true && got.value.مستخدم === 'تجريبي', 'cache value mismatch');
    const c = await fetch(`${base}/services/nour/cache/api/counter/طلبات`, {
      method: 'POST',
      headers: { accept: 'application/json' },
    });
    const counter = await c.json();
    expect(counter.value === 1, `counter value ${counter.value}`);
  });

  let siteStore, savedFile;
  await check('site reads content via distributor (miss) then cache (hit)', async () => {
    const first = await fetch(`${base}/sites/nour/`);
    const t1 = await first.text();
    expect(t1.includes('إعلان النور للتجارة التجريبي'), 'seeded site content missing');
    expect(t1.includes('المصدر: قاعدة البيانات'), 'first load not served from db');
    const second = await fetch(`${base}/sites/nour/`);
    const t2 = await second.text();
    expect(t2.includes('المصدر: الذاكرة المؤقتة'), 'second load not served from cache');
    const m = await (await fetch(`${base}/services/nour/metrics`)).json();
    expect(m.requests === 2 && m.cache_misses === 1 && m.cache_hits === 1 && m.db_reads === 4,
      `unexpected metrics ${JSON.stringify(m)}`);
    expect(Object.values(m.routes).reduce((a, b) => a + b, 0) === 8, 'routes not recorded');
  });

  await check('writing site content invalidates cache and bumps the coordination counter', async () => {
    const w = await fetch(`${base}/services/nour/db/api/محتوى_الموقع`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ عنوان: 'تحديث تجريبي', نص: 'سجل وهمي أضافه الاختبار' }),
    });
    expect(w.status === 201, `write status ${w.status}`);
    siteStore = (await w.json()).store;
    const r = await fetch(`${base}/sites/nour/`);
    const t = await r.text();
    expect(t.includes('تحديث تجريبي'), 'new content missing from site');
    expect(t.includes('المصدر: قاعدة البيانات'), 'post-write load not served from db');
    const cachePage = await (await fetch(`${base}/services/nour/cache`)).text();
    expect(cachePage.includes('تحديثات_الموقع</code></td><td>1'), 'update counter not bumped');
  });

  await check('store failure degrades the site safely without touching other stores', async () => {
    savedFile = await fs.readFile(dbFile('nour',siteStore),'utf8');
    await fs.writeFile(dbFile('nour',siteStore), 'not json', 'utf8');
    const r = await fetch(`${base}/sites/nour/`);
    const t = await r.text();
    expect(r.status === 200, `status ${r.status}`);
    expect(t.includes('متعذر'), 'degraded notice missing');
    expect(t.includes('المحتوى الاحتياطي'), 'fallback notice missing');
    expect(!t.includes('تحديث تجريبي'), 'stale cache served despite store failure');
    const m = await (await fetch(`${base}/services/nour/metrics`)).json();
    expect((m.failures[siteStore] ?? 0) >= 1, 'failure not recorded in metrics');
    const incomplete = await fetch(`${base}/services/nour/db/api/طلبات`);
    expect(incomplete.status === 503, 'incomplete collection was served as healthy');
    const healthy = stores.find(s=>s!==siteStore);
    expect(records(await fs.readFile(dbFile('nour',healthy),'utf8')), 'another shard was damaged');
    await fs.writeFile(dbFile('nour',siteStore), savedFile, 'utf8');
  });

  await check('stores, cache and metrics are isolated per account', async () => {
    const before = await fetch(`${base}/sites/madar/`);
    const bt = await before.text();
    expect(!bt.includes('تحديث تجريبي'), 'madar static site shows nour content');
    expect(!bt.includes('المصدر:'), 'madar wired before its pipeline ran');
    const [d, c] = await Promise.all([request('/pipeline/run?account=madar&kind=db'),request('/pipeline/run?account=nour&kind=cache')]);
    expect(d.status===200 && c.status===409 && (await d.json()).stages.length===5, 'parallel pipeline response or stage count wrong');
    await fetch(`${base}/pipeline/run?account=madar&kind=cache`, { method: 'POST' });
    await fetch(`${base}/services/madar/db/api/محتوى_الموقع`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ عنوان: 'محتوى المدار التجريبي', نص: 'سجل وهمي لحساب المدار' }),
    });
    const r = await fetch(`${base}/sites/madar/`);
    const t = await r.text();
    expect(t.includes('محتوى المدار التجريبي'), 'madar content missing');
    expect(!t.includes('تحديث تجريبي'), 'madar site shows nour content');
    const orders = await (await fetch(`${base}/services/madar/db/api/طلبات`)).json();
    expect(orders.docs.length === 0, 'madar sees nour collection docs');
    const nourM = await (await fetch(`${base}/services/nour/metrics`)).json();
    const madarM = await (await fetch(`${base}/services/madar/metrics`)).json();
    expect(nourM.requests === 4, `nour requests ${nourM.requests}`);
    expect(madarM.requests === 1, `madar requests ${madarM.requests}`);
  });

  await check('re-running the same pipeline is rejected as a conflict', async () => {
    const r = await fetch(`${base}/pipeline/run?account=nour&kind=db`, { method: 'POST' });
    expect(r.status === 409, `status ${r.status}`);
  });

  await check('pipeline rejects unknown kind and unknown account', async () => {
    const bad = await fetch(`${base}/pipeline/run?account=nour&kind=rocket`, { method: 'POST' });
    expect(bad.status === 400, `kind status ${bad.status}`);
    const ghost = await fetch(`${base}/pipeline/run?account=ghost&kind=db`, { method: 'POST' });
    expect(ghost.status === 404, `account status ${ghost.status}`);
  });

  await check('unknown account and unknown site are rejected', async () => {
    const a = await fetch(`${base}/backup?account=ghost`, { method: 'POST' });
    expect(a.status === 404, `status ${a.status}`);
    const s = await fetch(`${base}/sites/ghost/`);
    expect(s.status === 404, `status ${s.status}`);
  });

  await check('cache entries expire after their TTL', async () => {
    await fetch(`${base}/services/nour/cache/api/set`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'مؤقت', value: 1, ttl_ms: 40 }),
    });
    await wait(80);
    const got = await (await fetch(`${base}/services/nour/cache/api/get/مؤقت`)).json();
    expect(got.hit === false && got.expired === true, `expected expired miss, got ${JSON.stringify(got)}`);
  });

  await check('dashboard shows the data-path card with routing state', async () => {
    const r = await fetch(`${base}/?account=nour`);
    const t = await r.text();
    expect(t.includes('مسار بيانات الموقع'), 'data-path card missing');
    expect(t.includes('التوجيهات'), 'routing table missing');
    expect(t.includes('من الذاكرة المؤقتة'), 'cache-hit counter missing');
  });
  await check('parallel tenant writes spread across all four shards without live duplication, then render on one cached page', async () => {
    for (const cid of checkIds) expect((await request(`/scaling/${cid}/capacity?tier=boosted`)).ok,'could not set simulated cache capacity');
    const placed = Object.fromEntries(checkIds.map(cid=>[cid,new Map()]));
    for (let batch=0;batch<16 && checkIds.some(cid=>new Set(placed[cid].values()).size<4);batch++) {
      await Promise.all(checkIds.flatMap(cid=>Array.from({length:8},async (_,i)=> {
        const r = await request(siteApi(cid), {عنوان:`row-${cid}-${batch}-${i}`});
        expect(r.status===201, `parallel write ${r.status}`);
        const d=await r.json(); placed[cid].set(d.id,d.store);
      })));
    }
    const p = await readProvider();
    await Promise.all(checkIds.map(async cid => {
      expect(new Set(placed[cid].values()).size===4, 'all shards did not receive records');
      const seen = new Set();
      for (const slot of stores) {
        const shardDocs = records(await liveRead(cid,slot,p))['محتوى_الموقع'] ?? [];
        for (const d of shardDocs) {
          expect(!seen.has(d.id), 'duplicate live record'); seen.add(d.id);
          if (placed[cid].has(d.id)) expect(placed[cid].get(d.id)===slot, 'wrong shard');
        }
      }
      expect([...placed[cid].keys()].every(id=>seen.has(id)), 'write lost under concurrency');
      const [site,api] = await Promise.all([fetch(`${base}/sites/${cid}/`).then(r=>r.text()),fetch(`${base}${siteApi(cid)}`).then(r=>r.json())]);
      expect(api.docs.filter(d=>d.عنوان.startsWith(`row-${cid}-`)).length===placed[cid].size, 'fan-in missing rows');
      expect(!api.docs.some(d=>d.عنوان.startsWith(`row-${cid==='nour'?'madar':'nour'}-`)), 'tenant leak');
      expect(api.docs.filter(d=>d.عنوان.startsWith('row-')).every(d=>site.includes(d.عنوان)), 'single page does not render all rows');
      expect((await (await fetch(`${base}/sites/${cid}/`)).text()).includes('المصدر: الذاكرة المؤقتة'), 'cache did not serve aggregate');
    }));
  });

  await check('missing checkpoint rejects a swap without changing the live shard', async () => {
    const p = await readProvider();
    const response = await slotOp('store-1', 'replace');
    expect(response.status===409 && (await readProvider()).slots['store-1'].generation===p.slots['store-1'].generation,'unsafe swap');
  });

  await check('local checkpoint survives shard damage and restores the prior saved records', async () => {
    const slot='store-1'; const initial=await readProvider();
    const before=await Promise.all(checkIds.map(cid=>liveRead(cid,slot,initial)));
    const cp=await slotOp(slot,'checkpoint'); expect(cp.ok,'local checkpoint failed');
    const id=(await cp.json()).checkpoint_id;
    await fs.rm(dbFile('nour',slot,initial.slots[slot].generation));
    const restore=await slotOp(slot,'replace'); expect(restore.ok,`local restore ${restore.status}`);
    expect((await restore.json()).checkpoint_id===id,'did not use prior checkpoint');
    const after=await readProvider();
    const actual=await Promise.all(checkIds.map(cid=>liveRead(cid,slot,after)));
    expect(JSON.stringify(before.map(records))===JSON.stringify(actual.map(records)),'local restore changed records');
  });

  await check('failed validation keeps all previous simulated bindings', async () => {
    const slot='store-3';
    const cp=await slotOp(slot,'checkpoint'); expect(cp.ok,'checkpoint setup failed');
    const {checkpoint_id}=await cp.json();
    const state=await readProvider();
    const file=path.join(DATA,'checkpoints',slot,`${checkpoint_id}.json`);
    const invalid=JSON.parse(await fs.readFile(file)); invalid.tenants.nour.collections={missing:'invalid'};
    await fs.writeFile(file,JSON.stringify(invalid));
    expect(!(await slotOp(slot,'replace')).ok,'invalid checkpoint activated');
    expect(JSON.stringify(await readProvider())===JSON.stringify(state),'failed restore changed provider mapping');
  });
  for (const slot of stores) await check(`replace ${slot} independently using checked-in checkpoint`, async () => {
    const before=await readProvider();
    const others=stores.filter(x=>x!==slot);
    const originals=await Promise.all(others.flatMap(s=>checkIds.map(cid=>liveRead(cid,s,before))));
    await Promise.all(checkIds.map(cid=>fs.rm(dbFile(cid,slot,before.slots[slot].generation))));
    const r=await slotOp(slot,'replace','?fixture=1'); expect(r.ok,`fixture restore ${r.status}`);
    const output=await r.json(); expect(output.checkpoint_id===`fixture-v1-${slot}` && output.source==='versioned-fixture','wrong checkpoint provenance');
    const after=await readProvider();
    expect(after.slots[slot].generation===before.slots[slot].generation+1,'generation not advanced');
    expect(others.every(s=>after.slots[s].generation===before.slots[s].generation),'other slots changed generation');
    expect(after.slots[slot].fixture_binding!==before.slots[slot].fixture_binding && others.every(s=>after.slots[s].fixture_binding===before.slots[s].fixture_binding),'bindings not isolated or old binding was reused');
    expect(JSON.stringify(after.site_origins)===JSON.stringify(before.site_origins),'web host mapping changed during DB swap');
    const mapping=await (await fetch(`${base}/infrastructure`)).text();
    expect(mapping.includes(`<code>${slot}</code>`) && mapping.includes('<code>site-host</code>'),'stable routing IDs absent');
    expect(!mapping.includes(after.slots[slot].fixture_binding) && !JSON.stringify(output).includes(after.slots[slot].fixture_binding),'simulated binding value leaked');
    expect(JSON.stringify(await Promise.all(others.flatMap(s=>checkIds.map(cid=>liveRead(cid,s,after)))))===JSON.stringify(originals),'other slots changed bytes');
    const fixture=JSON.parse(await fs.readFile(path.join(ROOT,'fixtures','checkpoints',`${slot}.json`),'utf8'));
    for (const cid of checkIds) expect(JSON.stringify(JSON.parse(await liveRead(cid,slot,after)))===JSON.stringify(fixture.tenants[cid]),'partition did not restore exact records');
  });

  await check('binding map shows five editable synthetic addresses and hides internal markers', async () => {
    const p = await readProvider();
    const page = await (await fetch(`${base}/infrastructure`)).text();
    for (const id of ['site-host', ...stores]) {
      const address = id === 'site-host' ? p.site_host.binding.address : p.slots[id].binding.address;
      expect(/^sim:\/\/accounts\.botkeep\.invalid\//.test(address), `default address for ${id} not synthetic`);
      expect(page.includes(address), `mapping for ${id} not visible`);
      expect(page.includes(`action="/provider/${id === 'site-host' ? 'site-host' : `slots/${id}`}/binding"`), `edit form for ${id} missing`);
    }
    for (const slot of stores) expect(!page.includes(p.slots[slot].fixture_binding), 'internal binding marker leaked');
  });

  await check('binding edit rejects non-synthetic or reused addresses without state change', async () => {
    const state = JSON.stringify(await readProvider());
    for (const bad of ['https://db.example.com/x', 'sim://host/a b', 'sim://user:pass@host/name', 'sim://host/', 'not-a-url', '']) {
      const r = await request('/provider/slots/store-2/binding', { address: bad });
      expect(r.status === 400, `accepted ${JSON.stringify(bad)} with ${r.status}`);
    }
    const current = (await readProvider()).slots['store-2'].binding.address;
    expect((await request('/provider/slots/store-2/binding', { address: current })).status === 400, 'reused current address');
    expect(JSON.stringify(await readProvider()) === state, 'rejected edit changed state');
  });

  await check('database binding replacement requires a checkpoint, then switches only that slot after verified restore', async () => {
    const slot = 'store-2';
    const before = await readProvider();
    expect(before.slots[slot].checkpoints.length === 0, 'test slot unexpectedly has checkpoints');
    expect((await request(`/provider/slots/${slot}/binding`, { address: 'sim://accounts.botkeep.invalid/store-2-new01' })).status === 409, 'activated without checkpoint');
    expect((await slotOp(slot, 'checkpoint')).ok, 'checkpoint failed');
    const originals = await Promise.all(checkIds.map((cid) => liveRead(cid, slot, before)));
    const next = 'sim://accounts.botkeep.invalid/store-2-new01';
    const r = await request(`/provider/slots/${slot}/binding`, { address: next });
    expect(r.ok, `binding swap ${r.status}`);
    const output = await r.json();
    expect(output.binding_address === next, 'result did not confirm the new address');
    const after = await readProvider();
    expect(after.slots[slot].binding.address === next && after.slots[slot].generation === before.slots[slot].generation + 1, 'binding or generation not advanced');
    expect(after.slots[slot].fixture_binding !== before.slots[slot].fixture_binding, 'old internal marker reused');
    for (const s of stores.filter((x) => x !== slot)) {
      expect(after.slots[s].binding.address === before.slots[s].binding.address && after.slots[s].generation === before.slots[s].generation && after.slots[s].fixture_binding === before.slots[s].fixture_binding, `slot ${s} changed`);
    }
    expect(after.site_host.binding.address === before.site_host.binding.address, 'site host binding changed during DB swap');
    expect(JSON.stringify(after.site_origins) === JSON.stringify(before.site_origins), 'site origins changed during DB swap');
    expect(JSON.stringify((await Promise.all(checkIds.map((cid) => liveRead(cid, slot, after)))).map(records)) === JSON.stringify(originals.map(records)), 'records changed during binding swap');
  });

  await check('failed restore rolls back the pending binding edit', async () => {
    const slot = 'store-3';
    const cp = await slotOp(slot, 'checkpoint');
    const { checkpoint_id } = await cp.json();
    const state = JSON.stringify(await readProvider());
    const file = path.join(DATA, 'checkpoints', slot, `${checkpoint_id}.json`);
    const invalid = JSON.parse(await fs.readFile(file, 'utf8'));
    invalid.tenants.madar.collections = { missing: 'x' };
    await fs.writeFile(file, JSON.stringify(invalid));
    const r = await request(`/provider/slots/${slot}/binding`, { address: 'sim://accounts.botkeep.invalid/store-3-new99' });
    expect(!r.ok, `invalid restore activated binding (${r.status})`);
    const after = await readProvider();
    expect(JSON.stringify(after) === state, 'failed binding swap changed state');
    expect(after.slots[slot].binding.address === JSON.parse(state).slots[slot].binding.address, 'binding address changed on failure');
  });

  await check('an expired database slot keeps its mapping until the binding is replaced after a verified restore', async () => {
    const slot = 'store-1';
    const p = await readProvider();
    p.slots[slot].started_at = new Date(Date.now() - 40 * 86400000).toISOString();
    await fs.writeFile(path.join(DATA, 'provider.json'), JSON.stringify(p));
    const before = await readProvider();
    const map = await (await fetch(`${base}/infrastructure`)).text();
    expect(map.includes('منتهي'), 'expired state not shown on the map');
    expect((await slotOp(slot, 'checkpoint')).ok, 'checkpoint failed');
    const next = 'sim://accounts.botkeep.invalid/store-1-new01';
    const r = await request(`/provider/slots/${slot}/binding`, { address: next });
    expect(r.ok, `expired slot swap ${r.status}`);
    const after = await readProvider();
    expect(after.slots[slot].binding.address === next, 'binding not replaced');
    expect(Date.parse(after.slots[slot].started_at) > Date.now() - 60000, 'replacement did not start the new account period');
    for (const s of stores.filter((x) => x !== slot)) expect(after.slots[s].binding.address === before.slots[s].binding.address, `slot ${s} changed`);
    const page = await (await fetch(`${base}/sites/nour/`)).text();
    expect(stores.every((_, i) => page.includes(`استرجاع nour · مخزن ${i + 1}`)), 'site degraded after expired slot swap');
  });

  await check('site host binding swap keeps all four database mappings and the same site URL', async () => {
    const before = await readProvider();
    const url = `${base}/sites/nour/`;
    const a = await fetch(url);
    expect(a.ok, 'site down before host swap');
    const next = 'sim://accounts.botkeep.invalid/site-host-new1';
    const r = await request('/provider/site-host/binding', { address: next });
    expect(r.ok, `host swap ${r.status}`);
    const after = await readProvider();
    expect(after.site_host.binding.address === next, 'host binding not updated');
    expect(JSON.stringify(after.slots) === JSON.stringify(before.slots), 'database mappings changed during host swap');
    expect(JSON.stringify(after.site_origins) === JSON.stringify(before.site_origins), 'site origins changed during host swap');
    const b = await fetch(url);
    expect(b.ok && b.headers.get('x-lab-origin') === a.headers.get('x-lab-origin'), 'site URL or origin changed');
    const map = await (await fetch(`${base}/infrastructure`)).text();
    expect(map.includes(next), 'new host address not shown on the map');
  });

  await check('exported company checkpoint carries data, not binding addresses or internal markers', async () => {
    const p = await readProvider();
    const r = await fetch(`${base}/checkpoints/nour.json.gz`);
    expect(r.ok, 'archive download failed');
    const text = gunzipSync(Buffer.from(await r.arrayBuffer())).toString('utf8');
    expect(!text.includes('sim://') && !text.includes('fixture_binding') && !text.includes('binding'), 'archive leaked binding metadata');
    for (const slot of stores) expect(!text.includes(p.slots[slot].fixture_binding) && !text.includes(p.slots[slot].binding.address), 'archive leaked a binding value');
    expect(!text.includes(p.site_host.binding.address), 'archive leaked the host binding');
  });

  await check('switch one site origin behind an unchanged local URL and persist it across restart', async () => {
    const url=`${base}/sites/nour/`;
    const a=await fetch(url); const b=await fetch(`${base}/sites/madar/`);
    expect(a.headers.get('x-lab-origin')==='origin-1' && b.headers.get('x-lab-origin')==='origin-1','wrong initial origins');
    const swap=await request('/provider/site-origin/switch?account=nour'); expect(swap.ok,'origin swap failed');
    const stopped=once(child,'exit'); child.kill(); await stopped;
    child=start(); await ready(child);
    const c=await fetch(url); const d=await fetch(`${base}/sites/madar/`);
    expect(c.url===url && c.ok && c.headers.get('x-lab-origin')==='origin-2' && d.headers.get('x-lab-origin')==='origin-1','site routing not persisted or other site changed');
    const page=await c.text(); expect(stores.every((s,i)=>page.includes(`استرجاع nour · مخزن ${i+1}`)) && !page.includes('استرجاع madar'),'restored site content not composed across four shards');
  });
  await check('monthly partitions stay inside each shard and month reads exclude other months', async () => {
    const entries = await Promise.all(checkIds.flatMap(cid=> ['2026-01','2026-02'].map(async month=> {
      const r=await request(`/services/${cid}/db/api/monthly`,{title: `${cid}:${month}`,created_at: `${month}-05T00:00:00Z`});
      expect(r.status===201,'monthly write failed'); return {cid,month,doc:await r.json()};
    })));
    const p=await readProvider();
    for (const {cid,month,doc} of entries) {
      const data=JSON.parse(await liveRead(cid,doc.store,p));
      expect(data.partitions[month].monthly.some(d=>d.id===doc.id),'wrong on-disk bucket');
      const exact=await (await fetch(`${base}/services/${cid}/db/api/monthly?month=${month}`)).json();
      expect(exact.docs.length===1 && exact.docs[0].id===doc.id,'month query returned wrong records');
    }
  });
  await check('read replica lags and converges after a primary write without crossing tenants', async () => {
    const endpoint=`${base}/scaling/nour/replica`;
    const start=await request('/scaling/nour/replica'); expect(start.status===202,'replica not accepted');
    const waitMs=(await start.json()).lag_ms;
    expect((await fetch(endpoint)).status===503,'initial lag not modeled');
    await wait(waitMs+25);
    expect((await fetch(endpoint)).ok,'initial replica did not become ready');
    expect((await request(siteApi('nour'),{عنوان:'only-on-primary-for-a-moment'})).ok,'primary write failed');
    const old=await (await fetch(endpoint)).json();
    expect(old.primary_version>old.source_version && !old.docs.some(d=>d.عنوان==='only-on-primary-for-a-moment'),'replica did not lag');
    const primary=await (await fetch(`${base}${siteApi('nour')}`)).json();
    expect(primary.docs.some(d=>d.عنوان==='only-on-primary-for-a-moment'),'primary not current');
    await wait(waitMs+25);
    const synced=await (await fetch(endpoint)).json();
    expect(synced.primary_version===synced.source_version && synced.docs.some(d=>d.عنوان==='only-on-primary-for-a-moment') && !synced.docs.some(d=>d.عنوان?.includes('madar')),'replica did not isolate or converge');
    expect((await fetch(`${base}/scaling/madar/replica`)).status===503,'other tenant replica unexpectedly running');
  });
  await check('simulated capacity changes tenant cache ceiling and concurrency without changing another tenant', async () => {
    const details=cid=>fetch(`${base}/scaling/${cid}/capacity`).then(r=>r.json());
    const madar=await details('madar');
    await request(siteApi('nour'),{عنوان:'fat record',نص:'ز'.repeat(1800)});
    const load=()=>fetch(`${base}/sites/nour/`).then(r=>r.text());
    await request('/scaling/nour/capacity?tier=base');
    for (const t of await Promise.all([load(),load(),load(),load()])) expect(t.includes('المصدر: قاعدة البيانات'),'base cache exceeded its ceiling');
    expect((await details('nour')).peak===1,'base worker gate not applied');
    await request('/scaling/nour/capacity?tier=boosted');
    await Promise.all([load(),load(),load(),load()]);
    expect((await details('nour')).peak===2,'boosted gate not applied');
    expect((await load()).includes('المصدر: الذاكرة المؤقتة'),'boosted cache did not keep the larger page');
    expect(JSON.stringify(madar)===JSON.stringify(await details('madar')),'other tenant capacity changed');
  });
  await check('tenant configuration rejects a shared repo and invalid branch', async () => {
    expect((await request('/tenants/add',{id:'third',name:'تجربة',repo:'DEMO-LAB/NOUR'})).status===409,'accepted repo assigned to another company');
    expect((await request('/tenants/add',{id:'third',name:'تجربة',repo:'demo-lab/third',branch:'main'})).status===400,'accepted source branch for checkpoint storage');
  });
  const controllerStatus = async () => (await fetch(`${base}/controller/status`)).json();
  const waitForController = async (predicate) => {
    for (let i = 0; i < 200; i++) {
      const status = await controllerStatus();
      if (predicate(status)) return status;
      await wait(25);
    }
    throw new Error('controller did not reach expected state');
  };
  const stop = async () => { const stopped = once(child, 'exit'); child.kill('SIGKILL'); await stopped; };
  const slowMonitor = { LAB_TEST_MONITOR_STEP_MS: '300', LAB_TEST_MONITOR_INTERVAL_MS: '100' };
  await check('controller reads all five local slots and dashboard shows last verified sweep', async () => {
    const previous = (await controllerStatus()).completed_count;
    await stop();
    child = start(); await ready(child);
    const status = await waitForController(s => s.completed_count > previous && s.last_completed?.results.every(r => r.health === 'ok' && r.checked === 2));
    expect(JSON.stringify(status.last_completed.results.map(r => r.slot)) === JSON.stringify(['site-host', ...stores]), 'missing slot');
    expect(!/sim:\/\/|fixture_binding|"topology"|nour|madar/.test(JSON.stringify(status)), 'controller exposes internal topology or tenant info');
    expect((await request('/controller/status')).status === 405, 'controller status is writable');
    for (const path of ['/', '/infrastructure']) {
      const page = await fetch(`${base}${path}`).then(r => r.text());
      expect(page.includes('مراقب الخدمات المحلي') && page.includes('آخر جولة محفوظة') && page.includes('سليم محلياً'), 'dashboard not showing completed sweep');
    }
  });
  await check('controller resumes the same sweep after a forced process kill, isolating a failing shard', async () => {
    await stop();
    const provider = await readProvider();
    const shard = dbFile('madar', 'store-4', provider.slots['store-4'].generation);
    const original = await fs.readFile(shard);
    await fs.writeFile(shard, '{broken-json');
    try {
      child = start(DATA, PORT, slowMonitor); await ready(child);
      const during = await waitForController(s => s.current_scan?.results.length === 2);
      expect(during.last_completed.results.every(r => r.health === 'ok'), 'previous completed sweep was lost');
      expect(during.current_scan.results[1].generation === provider.slots['store-1'].generation, 'controller looked at inactive generation');
      await stop();
      child = start(DATA, PORT, slowMonitor); await ready(child);
      const resumed = await waitForController(s => s.completed_count > during.completed_count);
      expect(resumed.resumed_from === 2 && resumed.completed_count === during.completed_count + 1, 'sweep count/cursor did not resume');
      expect(resumed.last_completed.started_at === during.current_scan.started_at, 'scan restarted from scratch');
      expect(JSON.stringify(resumed.last_completed.results.slice(0,2)) === JSON.stringify(during.current_scan.results), 'first two probes were not preserved');
      expect(resumed.last_completed.results.slice(0,4).every(r => r.health === 'ok'), 'failure escaped affected slot');
      const failed = resumed.last_completed.results[4];
      expect(failed.slot === 'store-4' && failed.health === 'degraded' && failed.checked === 2 && failed.failed === 1, 'corrupt shard was not found');
      expect(JSON.stringify(await readProvider()) === JSON.stringify(provider), 'controller modified a binding');
    } finally { await fs.writeFile(shard, original); }
  });
  await check('controller discards interrupted sweep if site origin changes and rechecks the repaired shard', async () => {
    const during = await waitForController(s => s.current_scan?.results.length === 1);
    await stop();
    const provider = await readProvider();
    const prev = provider.site_origins.nour;
    provider.site_origins.nour = provider.site_origins.madar;
    expect(prev !== provider.site_origins.nour, 'test did not change topology');
    await fs.writeFile(path.join(DATA,'provider.json'), JSON.stringify(provider));
    child = start(DATA, PORT, slowMonitor); await ready(child);
    const next = await waitForController(s => s.completed_count > during.completed_count);
    expect(next.resumed_from === null && next.last_completed.started_at !== during.current_scan.started_at, 'stale topology was resumed');
    expect(next.last_completed.results.every(r => r.health === 'ok'), 'repaired shard not rechecked');
  });

  await check('two Git data branches keep latest complete compressed checkpoints separate; clean host recovers when old host is offline', async () => {
    const git = (cwd, args, input) => {
      const run=spawnSync('git',args,{cwd,input, env:{...process.env,GIT_AUTHOR_NAME:'Lab Test',GIT_AUTHOR_EMAIL:'lab@example.invalid',GIT_COMMITTER_NAME:'Lab Test',GIT_COMMITTER_EMAIL:'lab@example.invalid'}});
      if(run.status!==0) throw new Error(run.stderr?.toString() ?? 'git failed');
      return run.stdout;
    };
    const bundles = {};
    for (const cid of checkIds) {
      const repo=path.join(DATA,`git-${cid}`); await fs.mkdir(repo);
      git(repo,['init','-b','data-checkpoints']);
      for (const why of ['first','latest']) {
        if (why==='latest') expect((await request(siteApi(cid),{عنوان:`latest-only-${cid}`})).ok,'test write failed');
        const resp=await fetch(`${base}/checkpoints/${cid}.json.gz`);
        expect(resp.ok,'checkpoint download failed');
        const archive=Buffer.from(await resp.arrayBuffer());
        const decoded=JSON.parse(gunzipSync(archive));
        expect(Object.keys(decoded.shards).length===4 && decoded.destination.repo===`demo-lab/${cid}`,'wrong checkpoint identity');
        await fs.writeFile(path.join(repo,'latest.json.gz'),archive);
        git(repo,['add','latest.json.gz']); git(repo,['commit','-m',why]);
      }
      const fresh=path.join(DATA,`checkout-${cid}`);
      git(DATA,['clone','--no-local','--single-branch','--branch','data-checkpoints',repo,fresh]);
      bundles[cid]=path.join(fresh,'latest.json.gz');
    }
    const stopped=once(child,'exit'); child.kill(); await stopped;
    const clean=path.join(DATA,'clean-server');
    const restore = (src,tenant,repo,branch='data-checkpoints') => spawnSync(process.execPath,['server.mjs','restore',src,tenant,repo,branch],{cwd:ROOT, env:{...process.env,LAB_DATA_DIR:clean},encoding:'utf8'});
    expect(restore(bundles.madar,'nour','demo-lab/nour').status!==0,'restored another tenant archive');
    expect(restore(bundles.nour,'nour','demo-lab/nour','data-other').status!==0,'restored from unexpected data branch');
    const broken=JSON.parse(gunzipSync(await fs.readFile(bundles.nour))); delete broken.shards['store-1'];
    const partial=path.join(DATA,'partial.gz'); await fs.writeFile(partial,gzipSync(JSON.stringify(broken)));
    expect(restore(partial,'nour','demo-lab/nour').status!==0,'accepted incomplete checkpoint');
    expect(!(await fs.readdir(DATA)).includes('clean-server'),'rejected archive created a partial host');
    const ok=restore(bundles.nour,'nour','demo-lab/nour'); expect(ok.status===0,ok.stderr);
    child=start(clean); await ready(child);
    const resp=await fetch(`${base}/sites/nour/`); const page=await resp.text();
    expect(resp.ok && page.includes('latest-only-nour') && !page.includes('latest-only-madar') && stores.every((slot,i)=>page.includes(`استرجاع nour · مخزن ${i+1}`)), 'fresh host did not serve latest complete, isolated content');
    expect((await fetch(`${base}/sites/madar/`)).status===404,'clean host restored an unrequested tenant');
  });
} finally {
  if (child.exitCode===null && child.signalCode===null) { const stopped=once(child,'exit'); child.kill(); await stopped; }
  await fs.rm(DATA, {recursive:true, force:true});
}

if (process.env.LAB_TEST_RESULTS_PATH) await fs.writeFile(process.env.LAB_TEST_RESULTS_PATH, JSON.stringify({
  node: process.version,
  processes: 1,
  accounts: ['nour', 'madar'],
  serviceKinds: ['site', 'db', 'cache'],
  storesPerAccount: 4,
  checks: names,
  passed,
  failed,
  note: 'All local and synthetic: no external provisioning, no provider accounts, no real data. Pipeline stages are simulated; stores are local JSON files, cache is in-process and volatile; data-path numbers are local measurements on this machine only.',
}, null, 2) + '\n', 'utf8');

console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
