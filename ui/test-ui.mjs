import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { screens } from './screens.mjs';
import { renderScreen } from './view.mjs';
import { emptyFixture } from './public-fixture.mjs';

const out = await mkdtemp(join(tmpdir(),'hosting-lab-ui-'));
const site = join(out,'site');
const mobile = screens.filter(screen => screen.layout.startsWith('mobile-') || screen.layout==='tracking');
assert.equal(screens.length,36); assert.equal(mobile.length,10);
assert.equal(new Set(screens.map(s=>s.layout)).size,36);
try {
  const build = spawnSync(process.execPath,[new URL('./public-build.mjs',import.meta.url).pathname, site],{encoding:'utf8'});
  assert.equal(build.status,0,build.stderr);
  const labels=new Set();
  for (const dir of [site,join(site,'sample')]) {
    const pages = (await readdir(dir)).filter(p=>p.endsWith('.html'));
    assert.equal(pages.length,36);
    for (const p of pages) {
      const h=await readFile(join(dir,p),'utf8');
      assert.match(h,/<html lang="ar" dir="rtl">/);
      assert.equal((h.match(/<h1>/g)||[]).length,1);
      const links=[...h.matchAll(/href="(\.\/[^#"]*\.html)"/g)].map(m=>m[1]);
      for (const url of links) if (url!=='./storefront.html') assert.ok(await readFile(join(dir,url)));
      assert.doesNotMatch(h, /<(?:iframe|object|embed)\b|https?:\/\/|fixture_binding|\/(?:provider|pipeline|services|controller|tenants)\//i);
      const forms=(h.match(/<form\b[^>]*>/g)||[]);
      if (p==='settings.html') { assert.equal(forms.length,5); assert.ok(forms.every(f=>f.includes('method="dialog"')&&!f.includes('action='))); }
      else assert.equal(forms.length,0);
      if(dir===site) labels.add(h.match(/<h1>([^<]+)<\/h1>/)[1]);
    }
  }
  assert.equal(labels.size,36);
  assert.match(await readFile(join(site,'index.html'),'utf8'),/عرض شركة وهمية/);
  assert.doesNotMatch(await readFile(join(site,'index.html'),'utf8'),/شركة المثال/);
  assert.match(await readFile(join(site,'sample/index.html'),'utf8'),/شركة المثال/);
  const client=await readFile(join(site,'demo.js'),'utf8');
  assert.doesNotMatch(client,/\b(?:fetch|XMLHttpRequest|localStorage|sessionStorage|WebSocket|sendBeacon)\s*[.(]/);
  assert.match(client,/output\.textContent = value/);
  const hostile=renderScreen({screen:screens[0],state:{...emptyFixture,tenant:{id:'fixture',name:'<strong onload=escape()>"name"</strong>'}},assets:{css:'./ui.css'},href:k=>`./${k}.html`});
  assert.match(hostile,/&lt;strong onload=escape\(\)&gt;/); assert.doesNotMatch(hostile,/<strong onload=/);
  console.log('36 distinct layouts; all 72 generated pages and internal routes checked; escaped data, empty/sample split and no public server references confirmed.');
} finally { await rm(out,{recursive:true,force:true}); }
