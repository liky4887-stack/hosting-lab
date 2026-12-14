// Browser-only public simulation. It doesn't send, fetch or persist data.
const demo = document.querySelector('.demo-dialog');
if (demo) {
  const result = demo.querySelector('[data-result]');
  demo.addEventListener('submit', event => {
    event.preventDefault();
    const row = event.target.closest('[data-slot]');
    if (!row) return;
    const value = event.target.querySelector('input').value.trim();
    const output = row.querySelector('output');
    if (!/^sim:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.invalid\/[a-z0-9][a-z0-9/_-]*$/i.test(value) || value === output.textContent) {
      result.textContent = 'اكتب عنواناً وهمياً جديداً بصيغة sim:// وينتهي نطاقه بـ .invalid.';
      return;
    }
    const host = row.dataset.slot === 'site-host';
    if (!host && demo.querySelector('[data-fail]').checked) {
      result.textContent = 'نقطة حفظ ← استرجاع ← فشل التحقق. بقي الربط والجيل السابقان.';
      return;
    }
    output.textContent = value;
    const generation = row.querySelector('[data-generation]');
    generation.dataset.gen = Number(generation.dataset.gen || 1) + 1;
    generation.textContent = Number(generation.dataset.gen).toLocaleString('ar-EG');
    result.textContent = host ? 'تبدّل ربط الموقع فقط. لم تتغير خانات قواعد البيانات الأربع.' : 'نقطة حفظ ← استرجاع ← تحقق ← تفعيل في هذه الخانة فقط.';
  });
}
