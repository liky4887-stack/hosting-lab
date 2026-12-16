// Original Hosting Lab implementation. Fieldday screen names identify reference
// layouts only; the runtime has no Fieldday code, imagery, fonts or demo data.
// id | reference | Arabic title | layout | Hosting Lab data/action keys
const codes = `
today|Today|نظرة عامة|overview|data,alerts,pipeline
schedule|Schedule|مواعيد الانتهاء|calendar|expiry
jobs|Jobs board|لوحة التشغيل|board|stages,pipeline
job-detail|Job detail|تفاصيل التشغيل|detail|stages,services
new-job|New job|إضافة شركة|wizard|add
quote|Quote builder|مقارنة السعة|choices|capacity,scaling
estimates|Estimates|جاهزية الخدمات|list|services
map|Live map|خريطة مسار البيانات|network|data,slots
customers|Customers|الشركات المستضافة|directory|companies,add
profile|Customer profile|ملف الشركة|profile|services,archive,backups
messages|Messages|تفاصيل التنبيهات|inbox|alerts,expiry
plans|Maintenance plans|خيارات الاستمرارية|plans|scaling,continuity
invoices|Invoices|سجل نقاط الحفظ|ledger|backups,continuity
invoice-editor|Invoice editor|حزمة حفظ الشركة|document|archive,slots
payments|Payments|حالة الاسترجاع|transfer|continuity
price-book|Price book|دليل الخدمات|catalog|services,catalog
team|Team & vans|مكوّنات الاستضافة|tiles|slots
hours|Timesheets|زمن الاستجابة|analytics|data
stock|Van stock|استخدام الموارد|inventory|expiry,usage
reports|Reports|تقرير مسار البيانات|report|data,usage
activity|Activity|النشاط والتنبيهات|activity|alerts,stages
settings|Settings|خريطة الربط والإعدادات|settings|binding,provider,scaling
sign-in|Sign in|الدخول إلى المختبر|login|auth
onboarding|Onboarding|تهيئة شركة تجريبية|onboarding|add,pipeline
booking|Book online|اختيار خدمة محلية|booking|catalog,pipeline
pay|Pay invoice|تنزيل نقطة الحفظ|export|archive
tracking|Live tracking|متابعة مسار الموقع|tracking|topology,data
my-day|My day|ملخص التشغيل|mobile-home|alerts,services
route|Route|مسار البيانات|mobile-route|topology,data
mobile-job|Job|عملية التوفير|mobile-job|stages,pipeline
parts|Parts & photos|أجزاء البيانات|mobile-parts|slots
finish|Finish & sign|نتيجة آخر تشغيل|mobile-finish|stages
clock|Clock in|زمن آخر قراءة|mobile-clock|data
chat|Chat|موجز التنبيهات|mobile-chat|alerts
scan|Scan part|فحص معرّف الخانة|mobile-scan|slots
mobile-quote|On-site quote|اختيار سعة محاكاة|mobile-options|capacity,scaling`;
export const screens = codes.trim().split('\n').map(line => {
  const [id, ref, title, layout, keys] = line.split('|');
  return { id, ref, title, layout, keys: keys.split(',') };
});
export const groups = [
  ['التشغيل', ['today','schedule','jobs','job-detail','new-job','quote','estimates','map']],
  ['الشركات', ['customers','profile','messages','plans']],
  ['الحفظ والاسترجاع', ['invoices','invoice-editor','payments','price-book']],
  ['المختبر', ['team','hours','stock','reports','activity','settings']],
  ['الدخول والتهيئة', ['sign-in','onboarding','booking','pay']],
  ['شاشات الهاتف', ['tracking','my-day','route','mobile-job','parts','finish','clock','chat','scan','mobile-quote']],
];
export const notes = {
  today: 'خمس خانات للبنية التحتية، مع بيانات من آخر حالة محلية متاحة.',
  schedule: 'مواعيد انتهاء الفترات المجانية المحاكاة. لا حجز ولا جدولة تلقائية.',
  jobs: 'عرض مراحل خط التوفير بالترتيب. نقل البطاقات لا يغيّر حالة الخادم.',
  'job-detail': 'نتيجة آخر تشغيل محفوظ، لا سجل تدقيق تاريخي كامل.',
  'new-job': 'شركة وهمية واحدة وموقع محلي مستقل. لا حسابات عملاء أو استضافة فعلية.',
  quote: 'مقارنة حدود المحاكاة. لا أسعار ولا سعة فعلية. يوجد وضعان فقط.',
  estimates: 'حالة خدمات الشركة الحالية، وليست عروض أسعار أو توقعات.',
  map: 'رسم محلي لمسار الطلب. لا موقع جغرافي ولا تتبع مباشر.',
  customers: 'شركات المختبر فقط؛ لا استيراد لجهات اتصال.',
  profile: 'الموقع والخدمات ونقاط الحفظ للشركة المختارة.',
  messages: 'تنبيهات محلية للقراءة فقط. لا رسائل ولا محادثات فعلية.',
  plans: 'حدود القراءة والكاش ونقاط الحفظ. لا اشتراك أو خطة مدفوعة.',
  invoices: 'لقطات الموقع ونقاط الحفظ المحلية، بدون فواتير.',
  'invoice-editor': 'معاينة حزمة الشركة المضغوطة. لا تعديل للحزمة من المتصفح.',
  payments: 'آخر نقطة حفظ وجيل كل مخزن. لا دفعات ولا تاريخ تحويلات.',
  'price-book': 'تعريف بالخدمات المحلية المتاحة، لا قائمة أسعار.',
  team: 'مضيف موقع وأربع قواعد بيانات محاكاة، لا موظفين أو مركبات.',
  hours: 'آخر زمن قراءة محلي فقط. لا تُسجل سلسلة زمنية أو أوقات عمل.',
  stock: 'نسب RAM والتخزين في المحاكاة وليست قياسات مزوّد فعلي.',
  reports: 'لقطة عدّادات من العملية الحالية، لا تقرير تاريخي.',
  activity: 'التنبيهات الحالية وآخر خط توفير، لا إشعارات خارجية.',
  settings: 'التعديل يقبل عناوين sim:// الوهمية فقط. لا تكتب بيانات دخول.',
  'sign-in': 'شاشة عرض فقط بلا حقول دخول. في الخادم المحلي يتم الدخول الفعلي عبر /session/login بمفتاح LAB_ACCESS_FILE؛ أما المعاينة العامة فبلا تسجيل دخول.',
  onboarding: 'إضافة الشركة ثم إنشاء المخازن والذاكرة المؤقتة، داخل المختبر فقط.',
  booking: 'اختر من الخدمات المحلية. لا يحجز النموذج موعدا أو موردا خارجيا.',
  pay: 'تنزيل حزمة البيانات عند توفرها. لا طلب دفع أو إدخال بطاقة.',
  tracking: 'رسم لمسار موقع تجريبي، لا تتبع للأشخاص أو للمواقع الجغرافية.',
  'my-day': 'نظرة سريعة على خدمات الشركة والتنبيهات المحلية.',
  route: 'الموقع والموزّع وأربع قواعد وكاش. الرسم ليس خريطة جغرافية.',
  'mobile-job': 'آخر إجراء توفير وخطواته، وليس مهمة ميدانية.',
  parts: 'خانات الربط الخمس، لا صور أو جرد قطع.',
  finish: 'يعرض النتيجة الفعلية أو غيابها. لا توقيع أو تأكيد إرسال.',
  clock: 'آخر زمن مقاس إن وجد، لا مؤقت دوام.',
  chat: 'عرض التنبيهات فقط. لا إرسال أو استقبال رسائل.',
  scan: 'مرجع بصري لمعرّفات الخانات. لا كاميرا ولا فحص تلقائي ولا رفع ملفات.',
  'mobile-quote': 'خياران فعليان في المحاكاة فقط. الخيار الثالث غير متاح.',
};
