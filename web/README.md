# الإيصال الإلكتروني - نسخة الويب (Cloudflare Workers + React)

نسخة TypeScript من التطبيق بتشتغل على Cloudflare: Worker واحد بيخدم الصفحات (React + Vite) والـAPI (Hono).
تطبيق الديسكتوب (Avalonia) لسه موجود ومش متأثر.

## الحالة
- [x] المرحلة 1: الحسابات وبناء الإيصال والـUUID والـZIP واستيراد إيصال والفواتير المستلمة والمخزون، متنقولة من C# لـTypeScript في `src/core`.
  `test/fixtures/golden-receipts.json` فيه 40 إيصال اتعملوا بكود الـC#، والاختبارات بتتأكد إن نسخة الـTypeScript بتطلّع نفس المستند ونفس الـUUID حرف بحرف.
- [x] المرحلة 2: قاعدة بيانات D1 والصفحات: الإعدادات (واستيراد إيصال قديم)، الأصناف، إيصال جديد، الإيصالات (وفحص السلسلة)، ZIP (تنزيل ورجوع لقايمة الانتظار).
  الجداول بتتعمل لوحدها أول مرة (`worker/db.ts`). الإيصال ورقم الإيصال الجاي بيتكتبوا في batch واحد، ورقم الإيصال UNIQUE، فالسلسلة ما تتفرعش لو إيصالين اتصدروا مع بعض.
  ملفات الـZIP مش متخزنة: بتتبني من جديد من الإيصالات اللي اتسجلت فيها، بنفس المحتوى.
- [~] المرحلة 3: البوابة بـBrowser Run (Playwright) والمشتريات والمخزون. اتعملت واتجربت لحد صفحة الدخول؛ الدخول نفسه وجلب الفواتير لسه محتاجين تجربة بحساب حقيقي.
  - `worker/portal.ts`: متصفح Browser Run (keep_alive 10 دقايق) بيفتح البوابة. التطبيق بيعرض صورة الصفحة وخاناتها وزرايرها،
    انت بتملا وتختار والـWorker بيعمل نفس الحاجة، فالدخول والـcaptcha والكود بيعدوا من غير تخمين لشكل الصفحة. الباسورد ما بيتحفظش.
    الصلاحية (Bearer) بتتاخد من طلبات البوابة أو من الـstorage بتاعها. طلبات الـAPI بتتبعت من الـWorker، ولو اترفضت من جوه المتصفح.
  - `worker/sync.ts`: جلب المستندات المستلمة على خطوات (Search 30 يوم، أو Recent لو فشل)، وبعدها سطور كل فاتورة، وبعدها الأصناف.
  - تبويب «المشتريات والمخزون»، والرصيد جنب كل صنف.
- [ ] المرحلة 4: الصوت بـWorkers AI (Whisper)، والنشر وCloudflare Access.

## التشغيل
```
npm install
npm test        # الاختبارات
npm run dev     # http://localhost:5173 (الصفحات والـAPI وقاعدة D1 محلية في .cloudflare/state)
npm run build
npm run deploy  # محتاج حساب Cloudflare (cf login)
```
الإعدادات في `cloudflare.config.ts`. على ويندوز، السكريبتات بتعدي على `scripts/fixcase.mjs` لأن Vite/Vitest بيقعوا لو الفولدر مفتوح بـ`c:\` صغيرة.

## النشر على Cloudflare
منشور على https://eta-receipts.hamzagamil.workers.dev ورا Cloudflare Access (إيميل صاحب الحساب بس).
التطبيق فيه إيصالاتك وصلاحية البوابة، فالـAPI مقفول من غير Access مرتين:
Access نفسه بيوقف أي طلب قبل ما يوصل للـWorker، والـWorker بيتأكد من توكن Access بنفسه (`worker/access.ts`)،
ولو ACCESS_TEAM_DOMAIN أو ACCESS_AUD مش موجودين بيرفض كل حاجة.

النشر العادي بعد أي تعديل: `npm run deploy` (الـsecrets بتفضل زي ما هي).

اللي اتعمل أول مرة (للرجوع ليه):
1. `npx cf login`
2. `npm run deploy`: قاعدة D1 "eta-receipts" اتعملت لوحدها.
3. Access application نوع `self_hosted` بـdestination `{ "type": "worker", "worker_id": <id من cf workers get eta-receipts> }`
   وسياسة allow لإيميل واحد: `cf zero-trust access applications create --body …`
4. `cf workers secrets update ACCESS_TEAM_DOMAIN --worker eta-receipts --type secret_text --text https://<team>.cloudflareaccess.com`
   (الـauth_domain من `cf zero-trust organization get`) و`ACCESS_AUD` (الـaud بتاع التطبيق اللي اتعمل).
   الاتنين مش متعرّفين في cloudflare.config.ts عشان أول deploy ما يطلبهمش قبل ما Access يتعمل.

## الأماكن
- `src/core/` المنطق المشترك بين الصفحات والـWorker (من غير أي I/O).
- `worker/` الـAPI (`index.ts`) والتخزين في D1 (`db.ts`).
- `src/ui/` الصفحات.
- `src/main.tsx` التبويبات.
- `test/` الاختبارات (Vitest).
