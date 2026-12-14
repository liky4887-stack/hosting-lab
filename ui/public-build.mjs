import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { renderScreen } from './view.mjs';
import { screens } from './screens.mjs';
import { emptyFixture, sampleFixture } from './public-fixture.mjs';

if (process.argv.length !== 3) throw new Error('Usage: node ui/public-build.mjs NEW_DIRECTORY');
const out = resolve(process.argv[2]);
await mkdir(out); // Only write to a new directory; never overwrite another site or repository.
for (const demo of [false,true]) {
  const folder=demo ? join(out,'sample') : out;
  if (demo) await mkdir(folder);
  const prefix=demo ? '../' : './';
  const href=id=>id==='today'?'./index.html':`./${id}.html`;
  for (const screen of screens) {
    const state=demo ? sampleFixture : emptyFixture;
    const html=renderScreen({screen,state,href,publicMode:true,assets:{css:`${prefix}ui.css`,storefront:`${prefix}storefront.html`,sample:demo?null:'./sample/index.html'},embedded:screen.id==='settings'?bindingMap(prefix):''});
    await writeFile(join(folder, screen.id==='today'?'index.html':`${screen.id}.html`),html);
  }
}
for (const name of ['lab.css','demo.js']) await writeFile(join(out,name==='lab.css'?'ui.css':name),await readFile(new URL(name,import.meta.url)));

function bindingMap(prefix){
  const slots=emptyFixture.slots.map(({id,label})=>`<tr data-slot="${id}"><th scope="row">${label}</th><td><output dir="ltr">sim://example.invalid/${id}</output></td><td><span data-generation>١</span></td><td><form method="dialog" class="binding-form"><label class="sr" for="demo-${id}">عنوان الربط التجريبي: ${label}</label><input required id="demo-${id}" maxlength="100" dir="ltr" placeholder="sim://example.invalid/${id}-next" spellcheck="false" autocomplete="off"><button type="submit" class="btn btn-alt">تبديل تجريبي</button></form></td></tr>`).join('');
  return `<dialog class="demo-dialog" open aria-label="محاكاة استبدال الربط"><section class="card"><h2>تجربة استبدال الربط</h2><p>أدخل عنوان sim:// وهمياً فقط. لا تكتب مفاتيح أو كلمات سر. لا تُرسل الحقول ولا تُحفظ التغييرات.</p><label><input type="checkbox" data-fail> محاكاة فشل التحقق (لقواعد البيانات فقط)</label><div class="table-scroll"><table><thead><tr><th>الخانة</th><th>الربط الحالي</th><th>الجيل</th><th>الربط التجريبي الجديد</th></tr></thead><tbody>${slots}</tbody></table></div><p data-result role="status" aria-live="polite">جاهز للتجربة.</p><noscript><p>تتطلب هذه المحاكاة JavaScript.</p></noscript></section></dialog><script defer src="${prefix}demo.js"></script>`;
}
