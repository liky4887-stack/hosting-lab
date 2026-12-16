const ar = n => new Intl.NumberFormat('ar-EG', {maximumFractionDigits:2}).format(n);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const components = Object.freeze({ balancer:'موازن الحمل', site:'الموقع', distributor:'موزّع البيانات', 'db-1':'قاعدة ١', 'db-2':'قاعدة ٢', 'db-3':'قاعدة ٣', 'db-4':'قاعدة ٤', 'bot-1':'بوت ١', 'bot-2':'بوت ٢', 'bot-3':'بوت ٣', 'bot-4':'بوت ٤' });
const labels = {ok:'سليم محلياً', degraded:'متعذّر', not_configured:'غير مهيّأ', not_tested:'لم يُفحص', failover:'المصدر الاحتياطي', hit:'من الكاش', miss:'لم تُستخدم نسخة محفوظة', bypass:'تخطّي الكاش', disabled:'غير مهيّأ'};
const providerLabels = { operational:'سليم', degraded:'متدهور', unavailable:'غير متاح', unknown:'غير مؤكد', no_data:'لا توجد بيانات', stale:'بيانات قديمة' };
const providerPill = { operational:'selected', degraded:'warning', unavailable:'critical', unknown:'warning', no_data:'', stale:'warning' };
// Provider component rows say explicitly that the health is Botkeep's own
// report, never a local measurement.
const providerComponentLabels = { operational:'سليم · بلاغ المزوّد', degraded:'متدهور · بلاغ المزوّد', unavailable:'غير متاح · بلاغ المزوّد', unknown:'غير مؤكد لدى المصدر' };
const providerComponentPill = { operational:'selected', degraded:'warning', unavailable:'critical', unknown:'' };
const pout = (status, title, detail='') => `<article class="op-step"><strong>${esc(title)}</strong><span class="pill ${providerComponentPill[status] ?? ''}">${esc(providerComponentLabels[status] ?? status)}</span>${detail ? `<small>${esc(detail)}</small>` : ''}</article>`;
const agoMinutes = ms => ms === null ? '' : ms < 60_000 ? 'قبل أقل من دقيقة' : `قبل ${ar(Math.floor(ms/60_000))} دقيقة`;
// Public provider status: the JSON document Botkeep publishes for everyone at
// status.botkeep.cloud. No login or key is used. Account-level data (bot state,
// plan, usage, logs, backups) is NOT in this feed and stays marked unavailable
// until an authorized read-only API grant exists.
function providerStatusCard(p, owner) {
  if (!p || p.state === 'no_data') {
    return card('Botkeep · الحالة العامة المباشرة', `<p>لم تصل بيانات الحالة العامة بعد في هذه العملية. المصدر العام: <bdi dir="ltr">status.botkeep.cloud</bdi> (بدون حساب).</p>`, 'dark');
  }
  const platform = p.components.filter(c => c.scope !== 'wings');
  const nodes = p.components.filter(c => c.scope === 'wings' && c.status !== 'retired');
  const nodesOk = nodes.filter(c => c.status === 'operational').length;
  const rows = platform.filter(c => c.status !== 'retired')
    .map(c => pout(c.status, c.name, c.latencyMs === null ? '' : `${ar(c.latencyMs)} ms`)).join('');
  const staleNote = p.state === 'stale' ? `<p role="status">الوثيقة أقدم من عمرها المعلن، فتُعرض كبيانات قديمة لا كحالة سليمة.</p>` : '';
  const fetchNote = p.lastFetchOk === false && p.state !== 'stale' ? `<p role="status">تعذّر تحديث الحالة الآن؛ المعروض آخر وثيقة صالحة (${esc(agoMinutes(p.snapshotAgeMs))}).</p>` : '';
  const pubNote = p.publicationFresh === false ? `<p>تحديثات الفريق على صفحة الحالة قديمة حسب إعلان المصدر نفسه؛ تفاصيل البلاغات قد لا تكون حديثة.</p>` : '';
  const storageNote = p.storageError ? `<p role="status">تعذّر حفظ آخر لقطة حالة محلياً (provider-status.json)؛ قد لا تصمد بعد إعادة التشغيل.</p>` : '';
  return card('Botkeep · الحالة العامة المباشرة', `
    <p>مصدر عام بدون حساب: <bdi dir="ltr">status.botkeep.cloud</bdi>. آخر وثيقة: <time dir="ltr" datetime="${esc(p.generatedAt ?? '')}">${esc(p.generatedAt ?? 'غير معروف')}</time> (${esc(agoMinutes(p.snapshotAgeMs))}).
    <span class="pill ${providerPill[p.state] ?? ''}">${esc(providerLabels[p.state] ?? p.state)}</span></p>
    ${staleNote}${fetchNote}${pubNote}${storageNote}
    <div class="op-route">${rows}${pout(nodesOk === nodes.length ? 'operational' : 'degraded', `عقد الاستضافة`, `${ar(nodesOk)} من ${ar(nodes.length)} سليمة حسب بلاغ المزوّد`)}</div>
    ${p.unverified ? `<p>خانات بلا بيانات مؤكدة لدى المصدر: ${ar(p.unverified)} — لا تُحسب سليمة ولا تعطّل التقييم العام.</p>` : ''}
    ${p.incidents.length ? `<p>بلاغات نشطة معلنة: ${ar(p.incidents.length)} — ${p.incidents.map(i => esc(i.title)).join('، ')}</p>` : '<p>لا بلاغات نشطة معلنة في آخر وثيقة.</p>'}
    ${owner ? `<form method="post" action="/operations/provider-status/refresh"><button class="button">تحديث الحالة الآن</button></form>` : ''}
    <p><small>هذه حالة منصة المزوّد العامة، لا حسابات الشركات. حالة البوتات والخطة والاستخدام والسجلات والنسخ الاحتياطية لكل شركة تبقى «غير متاحة» حتى يوجد إذن API قراءة فقط موثّق وممنوح لكل شركة (سياسة الخصوصية لدى Botkeep تصف مفاتيح شخصية محدودة الصلاحية؛ لا يوجد توثيق عام للنقاط بعد).</small></p>`, 'dark');
}
const out = (state, title, detail='') => `<article class="op-step"><strong>${esc(title)}</strong><span class="pill ${state==='ok' || state==='hit'?'selected':state==='degraded'?'critical':state==='failover'?'warning':''}">${esc(labels[state] ?? state)}</span>${detail ? `<small>${esc(detail)}</small>`:''}</article>`;
const btn = (title, url, extra='') => `<a class="button ${extra}" href="${esc(url)}">${esc(title)}</a>`;
const card = (title,content,kind='') => `<section class="card ${kind}"><h2>${esc(title)}</h2>${content}</section>`;
const layout = (title, detail, actions, body) => `<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} | مختبر الاستضافة</title><link rel="stylesheet" href="/lab-ui.css"><link rel="stylesheet" href="/operations.css"><main class="surface"><div class="open-page ops"><header class="pagehead"><div><div class="brand"><span class="mark" aria-hidden="true">H</span>مختبر الاستضافة</div><h1>${esc(title)}</h1><p>${esc(detail)}</p></div><div class="op-actions">${actions}</div></header>${body}</div></main></html>`;
export function loginPage(message) {
  return layout('الدخول إلى المختبر','لوحة محلية خاصة، ببيانات تجريبية فقط.','',card('مفتاح الحساب المحلي',`${message ? `<p role="status">${esc(message)}</p>`:''}<form class="op-login" action="/session/login" method="post"><label>مفتاح الدخول <input type="password" name="key" minlength="43" maxlength="128" required autocomplete="current-password" dir="ltr"></label><button class="button primary">دخول</button></form>`,'op-login-card'));
}
function recoveryCard(cid,recovery) {
  const {job,lastVerified,busy,journalError,available} = recovery;
  const state = journalError ? 'تعذّر فتح سجل المهام' : ({queued:'في الانتظار',running:'استعادة تجريبية جارية',verified:'نجحت الاستعادة التجريبية',failed:'لم تنجح المهمة'})[job?.status] ?? 'لا توجد مهمة بعد';
  const date = value => `<time dir="ltr" datetime="${esc(value)}">${esc(value.replace('T',' ').replace(/\.\d{3}Z$/,' UTC'))}</time>`;
  const evidence = lastVerified ? `<div class="op-route"><article class="op-step"><strong>وقت نقطة الحفظ</strong>${date(lastVerified.checkpointAt)}</article><article class="op-step"><strong>وقت التحقق</strong>${date(lastVerified.verifiedAt)}</article>
    <article class="op-step"><strong>مدة تجربة الاستعادة</strong><bdi dir="ltr">${ar(lastVerified.restoreMs)} ms</bdi></article><article class="op-step"><strong>حجم الحزمة</strong><bdi dir="ltr">${ar(lastVerified.bytes/1024)} KiB</bdi></article></div>` : '';
  const run = available && !busy && !journalError ? `<form method="post" action="/recovery/${cid}"><button class="button primary">أنشئ نسخة وجرّب استعادتها</button></form>` : '';
  return card('النسخ والاستعادة',`<p>عامل محلي يحفظ بيانات الشركة في حزمة، ثم يستعيدها في مجلد فارغ ويتحقق من المخازن الأربعة والموقع قبل إتاحة التنزيل.</p><p role="status"><strong>${esc(state)}</strong>${job?.status==='failed' && lastVerified ? ' · آخر حزمة ناجحة لا تزال متاحة.' : ''}${busy && !['running','queued'].includes(job?.status) ? ' · العامل مشغول حالياً.' : ''}${!available ? ' · شغّل المخازن أولاً.' : ''}</p>${evidence}<div class="op-actions">${run}${busy?btn('حدّث الصفحة',`/operations?account=${cid}`):''}${lastVerified?btn('نزّل آخر حزمة مجرّبة',`/recovery/${cid}/latest.json.gz`):''}</div><small>محلي فقط. لا جدولة ولا نسخة خارج الجهاز، ولا تتضمن الحزمة الحسابات أو مراجع الربط.</small>`);
}
function performanceCard(samples) {
  const categories = {hit:'من الكاش',miss:'قراءة جديدة',bypass:'تخطّي الكاش',degraded:'رد متدهور',disabled:'بدون مخازن'};
  const rows=Object.entries(categories).filter(([key])=>samples[key]).map(([key,title])=>{
    const s=samples[key];
    return `<article class="op-step"> <strong>${title}</strong><small>${ar(s.count)} عينة</small><bdi dir="ltr">p50 ${ar(s.p50Ms)} ms · p95 ${ar(s.p95Ms)} ms</bdi><small>انتظار العمل p95: <bdi dir="ltr">${ar(s.queueP95Ms)} ms</bdi></small></article>`;
  }).join('');
  return card('قياس تأخير الموقع',`<p>حتى ١٢٠ طلباً حديثاً لكل مسار. ‏p95 هو زمن لم تتجاوزه ٩٥٪ من هذه الطلبات. القياس محلي داخل الخادم ويبدأ من جديد عند إعادة التشغيل.</p>${rows ? `<div class="op-route">${rows}</div>` : '<small>لا توجد عينات بعد. افتح الموقع لتسجيل أول طلب.</small>'}`);
}
function adaptersCard(adapters) {
  if (!adapters?.slots?.length) return '';
  const modeLabel = m => ({ 'local-json': 'JSON محلي', 'local-files': 'ملفات محلية', 'env-http': 'HTTP من البيئة' })[m] ?? m;
  const rows = adapters.slots.map(s => `<article class="op-step"><strong>${esc(s.slot === 'site-host' ? 'استضافة الموقع' : components[s.slot.replace('store-', 'db-')] ?? s.slot)}</strong><span class="pill ${s.mode === 'env-http' ? 'selected' : ''}">${esc(modeLabel(s.mode))}</span><small>${s.originHost ? `مضيف: <bdi dir="ltr">${esc(s.originHost)}</bdi>` : 'تشغيل محلي افتراضي'}${s.mode === 'env-http' ? ` · مفتاح: ${s.authConfigured ? 'مضبوط بالبيئة' : 'غير مضبوط'}` : ''}</small></article>`).join('');
  return card('محوّلات الاتصال (بلا أسرار)', `<p>وضع قواعد البيانات: <bdi dir="ltr">${esc(adapters.dbMode)}</bdi> · وضع الاستضافة: <bdi dir="ltr">${esc(adapters.hostMode)}</bdi>. تُقرأ العناوين والمفاتيح من متغيرات البيئة فقط ولا تُعرض أو تُحفظ في الملفات.</p><div class="op-route">${rows}</div>`);
}
export function operationsPage({company, companies, owner, state}) {
  const cid = company?.id;
  const picker = owner ? `<form class="op-actions" method="get" action="/operations"><label>الشركة <select name="account" required>${companies.map(c=>`<option value="${esc(c.id)}" ${cid===c.id?'selected':''}>${esc(c.name)}</option>`).join('')}</select></label><button class="button">عرض</button></form>${btn('لوحة المالك', `/${cid ? `?account=${cid}`:''}`)}`:'<span class="pill">حساب شركة · قراءة فقط</span>';
  const actions = picker + `<form method="post" action="/session/logout"><button class="button">خروج</button></form>`;
  const title = cid ? `التشغيل: ${company.name}` : 'مركز التشغيل';
  const detail = 'مختبر محلي مع مراقبة الحالة العامة لـ Botkeep (بدون حساب). لا اتصال بموارد إنتاج أو بيانات حسابات.';
  if (!cid) return layout(title,detail,actions,card('لا توجد شركات بعد', btn('إضافة شركة تجريبية','/lab/new-job','primary')));
  const {last, checks, bindings, monitor} = state;
  const content = card('مسار الطلب',`<p>موازن المصدر المحلي ← الموقع ← الكاش. عند تعذّر الكاش أو تخطّيه، يجمع موزّع البيانات القراءة من المخازن الأربعة.</p><div class="op-route">${out(last?.routing ?? 'not_tested', 'موازن الحمل', 'اختيار مصدر محلي، ليس موازن شبكة')}${out(checks.origin, 'المصدر النشط',`الاحتياطي: ${labels[checks.standby]}`)}${out(last?.cache ?? 'not_tested','الكاش', 'النتيجة الأخيرة، لا يتم تخزين الردود الخاصة في المتصفح')}${out(last?.distributor ?? 'not_tested','موزّع البيانات','يقرأ أربع خانات في مسار البيانات')}</div><div class="op-actions">${btn('فتح الموقع',`/sites/${cid}/`,'primary')}${owner?btn('فحص الموقع دون الكاش',`/sites/${cid}/?cache=bypass`):''}</div>${last ? `<small>آخر طلب محلي: <time dir="ltr" datetime="${esc(last.at)}">${esc(last.at)}</time> · <bdi dir="ltr">${esc(last.origin ?? 'بلا مصدر')}</bdi> · <bdi dir="ltr">${ar(last.ms)} ms</bdi> · <bdi dir="ltr">HTTP ${last.status}</bdi></small>`:'<small>لم يمر طلب موقع في هذه العملية بعد.</small>'}`);
  const stores = card('المخازن الأربعة',`<p>قراءة تحقق محلية عند فتح اللوحة. ملفات المختبر ليست قواعد بيانات متصلة.</p><div class="op-route">${checks.stores.map((s,i)=>out(s,components[`db-${i+1}`])).join('')}</div>${owner ? `<small>فحص مستقل للمصادر والمخازن في الخلفية: <bdi>${esc(monitor)}</bdi></small>`:''}`);
  const rows = Object.entries(components).map(([slot,label])=>`<div class="op-binding"><label${owner?` for="ref-${slot}"`:''}>${label}</label>${owner ? `<form class="op-actions" method="post" action="/operations/bindings/${cid}/${slot}"><input id="ref-${slot}" name="reference" maxlength="56" dir="ltr" value="${esc(bindings[slot] ?? '')}" placeholder="sim://fixture/example"><button class="button">حفظ</button></form>` : `<code>${esc(bindings[slot] ?? 'غير مربوط')}</code>`}</div>`).join('');
  const inventory = card('خريطة الربط للشركة',`<p>٤ بوتات · ٤ قواعد · موقع · موزّع · موازن. مراجع وهمية للتوثيق فقط، لا تشغّل أو تغيّر أي خدمة.${owner?' الحقل الفارغ يزيل المرجع.':''}</p><div class="op-bindings">${rows}</div>`);
  const provider = providerStatusCard(state.provider, owner);
  const adaptersSection = owner ? adaptersCard(state.adapters) : '';
  return layout(title,detail,actions,content+(owner ? recoveryCard(cid,state.recovery)+performanceCard(state.performance) : '')+stores+inventory+adaptersSection+provider);
}
