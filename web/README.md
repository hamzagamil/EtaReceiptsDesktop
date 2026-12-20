# الإيصال الإلكتروني - نسخة الويب (Cloudflare Workers + React)

نسخة TypeScript من التطبيق بتشتغل على Cloudflare: Worker واحد بيخدم الصفحات (React + Vite) والـAPI (Hono).
تطبيق الديسكتوب (Avalonia) لسه موجود ومش متأثر.

## الحالة
- [x] المرحلة 1: الحسابات وبناء الإيصال والـUUID والـZIP واستيراد إيصال والفواتير المستلمة والمخزون، متنقولة من C# لـTypeScript في `src/core`.
  `test/fixtures/golden-receipts.json` فيه 40 إيصال اتعملوا بكود الـC#، والاختبارات بتتأكد إن نسخة الـTypeScript بتطلّع نفس المستند ونفس الـUUID حرف بحرف.
- [ ] المرحلة 2: قاعدة بيانات D1 والصفحات (الإعدادات، الأصناف، إيصال جديد، الإيصالات، ZIP).
- [ ] المرحلة 3: البوابة بـBrowser Rendering (Playwright): الدخول مع إظهار الـcaptcha والكود في الصفحة، والفواتير المستلمة.
- [ ] المرحلة 4: الصوت بـWorkers AI (Whisper)، والنشر وCloudflare Access.

## التشغيل
```
npm install
npm test        # الاختبارات
npm run dev     # http://localhost:5173 (الصفحات والـAPI مع بعض على workerd محلياً)
npm run build
npm run deploy  # محتاج حساب Cloudflare (cf login)
```
الإعدادات في `cloudflare.config.ts`. على ويندوز، السكريبتات بتعدي على `scripts/fixcase.mjs` لأن Vite/Vitest بيقعوا لو الفولدر مفتوح بـ`c:\` صغيرة.

## الأماكن
- `src/core/` المنطق المشترك بين الصفحات والـWorker (من غير أي I/O).
- `worker/` الـAPI.
- `src/main.tsx` الصفحات.
- `test/` الاختبارات (Vitest).
