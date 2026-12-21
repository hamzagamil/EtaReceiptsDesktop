# الإيصال الإلكتروني - نسخة الويب (Cloudflare Workers + React)

نسخة TypeScript من التطبيق بتشتغل على Cloudflare: Worker واحد بيخدم الصفحات (React + Vite) والـAPI (Hono).
تطبيق الديسكتوب (Avalonia) لسه موجود ومش متأثر.

## الحالة
- [x] المرحلة 1: الحسابات وبناء الإيصال والـUUID والـZIP واستيراد إيصال والفواتير المستلمة والمخزون، متنقولة من C# لـTypeScript في `src/core`.
  `test/fixtures/golden-receipts.json` فيه 40 إيصال اتعملوا بكود الـC#، والاختبارات بتتأكد إن نسخة الـTypeScript بتطلّع نفس المستند ونفس الـUUID حرف بحرف.
- [x] المرحلة 2: قاعدة بيانات D1 والصفحات: الإعدادات (واستيراد إيصال قديم)، الأصناف، إيصال جديد، الإيصالات (وفحص السلسلة)، ZIP (تنزيل ورجوع لقايمة الانتظار).
  الجداول بتتعمل لوحدها أول مرة (`worker/db.ts`). الإيصال ورقم الإيصال الجاي بيتكتبوا في batch واحد، ورقم الإيصال UNIQUE، فالسلسلة ما تتفرعش لو إيصالين اتصدروا مع بعض.
  ملفات الـZIP مش متخزنة: بتتبني من جديد من الإيصالات اللي اتسجلت فيها، بنفس المحتوى.
- [x] المرحلة 3: المشتريات والمخزون بالـAPI الرسمي بتاع المصلحة (حساب ERP: client ID و client secret)، من غير متصفح.
  - الدخول بالمتصفح (Browser Run) اتشال: جدار الحماية بتاع البوابة رفض تسجيل الدخول من متصفح آلي (صفحة supportID).
  - `worker/eta-api.ts`: توكن من `https://id.eta.gov.eg/connect/token` (Basic + client_credentials + scope InvoicingAPI)، صالح ساعة،
    محفوظ في الذاكرة وفي D1، وبيتجدد مع 401. الطلبات على `https://api.invoicing.eta.gov.eg`، ومع 429 بيستنى ويعيد.
  - `worker/sync.ts`: Search documents (Received، 30 يوم، طلب كل ثانيتين)، ولو فشل Recent documents، وبعدين /raw (أو /details) لكل فاتورة، وبعدها الأصناف.
    403 معناه غالباً إن الحساب عليه «B2B Deny ERP Document Retrieval».
  - تبويب «المشتريات والمخزون» فيه «اختبر الاتصال»، والرصيد جنب كل صنف.
- [x] استيراد بيانات تطبيق الديسكتوب (الإعدادات): settings.json و items.json و receipts.json و received.json.
  التحويل في المتصفح (`src/core/desktop.ts`) والرفع على دفعات (`worker/importer.ts`). كل UUID بيتراجع على مستنده، والسلسلة لازم تكمّل
  آخر إيصال في الويب أو الويب يكون فاضي، والإيصالات اللي اتحطت في ZIP على الديسكتوب بتفضل كده. الاستيراد التاني بيتعدّى اللي موجود.
- [x] أسعار البيع من صورة فاتورة المورد (تبويب «أسعار من الفواتير»): OCR في المتصفح، والصورة ما بتخرجش من الجهاز.
  - الأرقام والأسامي اللاتيني بـPaddleOCR (PP-OCRv4، ONNX من `@gutenye/ocr-models`) على `onnxruntime-web` (`src/core/paddle.ts`).
    على 5 فواتير حقيقية: 31 سعر جمهور صح من 38، مقابل 17 لـTesseract لوحده. حوالي 20–27 ثانية للصورة على المتصفح.
  - Tesseract.js (عربي وإنجليزي) لاتجاه الصورة وللنص العربي اللي بيتختار بيه الفاتورة، ولو Paddle ما اشتغلش بيقرا كل حاجة لوحده.
  - `src/core/ocrImage.ts`: أبيض وأسود بعتبة محلية (ضل الموبايل)، تعديل الميل، وشيل خطوط الجدول قبل القراية.
  - `src/core/invoiceMatch.ts`: بيلاقي الفاتورة الإلكترونية، ويطابق كل سطر بسعر الشراء والكود والاسم والكمية، ويقرا سعر الجمهور،
    ويراجعه بالخصم المطبوع (سعر الجمهور × (1 − الخصم) = سعر الشراء)؛ لو مش مطابق بيقترح المحسوب ويطلب مراجعة.
  - الفاتورة ممكن تبقى كذا صورة (صفحات). ما بيتغيرش سعر غير بعد المراجعة ودوسة «حدّث الأسعار».
  - ملفات Tesseract واللغات وموديلات Paddle (~40MB) بتتنسخ من node_modules لـ`public/ocr` مع dev و build (`scripts/copy-ocr.mjs`) ومش بتترفع على git؛
    محرك onnxruntime (~15MB wasm) Vite بيطلّعه مع الـbuild. كله بيتحمّل أول مرة بس.
- [x] إيصال لأصناف لسه كودها عند المصلحة: «احفظه لحد ما الأكواد تتقبل» (src/core/held.ts). كل نص ساعة (Cron Trigger) أو بـ«افحص دلوقتي»،
  التطبيق بيسأل المصلحة عن طلبات الأكواد، يربط الكود المعتمد بالصنف، ويصدر الإيصال بوقت إصداره الفعلي (المصلحة بتقبل الرفع لحد 24 ساعة من وقت الإصدار،
  ووقت الإصدار ما ينفعش يبقى في المستقبل). كود اترفض = الإيصال بيقف ويستناك (المصلحة مش بتبعت سبب الرفض في الـAPI).
- [x] «إرسال للمصلحة» (صفحة ZIP والرفع): الإيصالات بتتبعت مباشرة بالـe-Receipt API كنقطة بيع (worker/eta-receipts.ts، src/core/submission.ts)،
  بالترتيب على دفعات، وكل إيصال بيتابَع لحد Valid أو Invalid بأسباب المصلحة (كل نص ساعة وبزرار «حدّث الحالة»)، و«ابعته تاني» للي اترفض.
  حساب الـERP (ETA_CLIENT_ID و ETA_CLIENT_SECRET) بسيريال الجهاز كفاية: اتجرب على المصلحة الحقيقية في 20 ديسمبر 2026 والإيصالات اتقبلت (Valid).
  بيانات نقطة البيع اختيارية، لو حبيت تستخدمها بدل الـERP: ETA_POS_CLIENT_ID و ETA_POS_CLIENT_SECRET و ETA_POS_PRESHARED_KEY (اختياري ETA_POS_OS_VERSION و ETA_POS_MODEL_FRAMEWORK)،
  والسيريال من الإعدادات. الـZIP فاضل بديل.
- [x] المخزون من يوم (الإعدادات، افتراضي 20 ديسمبر 2026): فواتير الشراء والمرتجعات والإيصالات اللي قبله ما بتتحسبش في المخزون (بتفضل للأسعار).
  المرتجع بيتخصم بس بقد اللي دخل من اليوم ده، وعمره ما ينزّل المخزون تحت كده.
- [x] الشغل الدوري كل 10 دقايق (Cron، worker/index.ts: periodic): الإيصالات المستنية أكواد، طلبات الأكواد الآلية، الإرسال الآلي للمصلحة، ومتابعة الحالة.
  - الكود المسموح (src/core/autocodes.ts): EGS برقم تسجيلك، أو GS1 مسجل استخدامه ليك (طلب استخدام اتوافق عليه، أو اتباع في إيصال اتقبل).
  - من غيره: طلب استخدام الكود من مصدره (PUT codeusages): GS1 للباركود، أو كود EGS بتاع المورد نفسه للصنف اللي ليه كود EGS عند المورد بس. كود EGS جديد بيتطلب بس بإيدك من صفحة الأصناف.
  - «ابدأ الدورة» في صفحة الأصناف: نفس الطلبات لكل الأصناف اللي كودها مش مسموح لك (10 طلبات في النداء لحد ما تخلص).
    ملخص كل يوم في صفحة الأصناف. الإيصال اللي فيه كود مش مسموح بيستنى ويتصدر ويتبعت لوحده لما الكود يتقبل.
  - صنف عليه «قيد صرف» (علامة على الصنف): الإيصال اللي فيه ما بيتبعتش لوحده، بيستنى «وافق وابعت» في صفحة الرفع.
- [ ] المرحلة 4: الصوت بـWorkers AI (Whisper). (النشر وCloudflare Access خلصوا.)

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

النشر بيحصل لوحده مع كل push على main فيه تغيير في web/ (`.github/workflows/deploy-web.yml`):
اختبارات، typecheck، build، وبعدين `cf deploy --prebuilt` لو كله عدّى. محتاج repo secrets بس:
`CLOUDFLARE_API_TOKEN` (توكن بصلاحيات Workers Scripts و D1 و Account Settings قراءة، على الحساب ده بس) و`CLOUDFLARE_ACCOUNT_ID`.
النشر من الجهاز لسه شغال: `npm run deploy` (الـsecrets بتفضل زي ما هي في الحالتين).

### إشعارات المصلحة (Callback URL)
المصلحة بتنادي Worker صغير لوحده اسمه `eta-callback` (`callback/`) على `https://eta-callback.hamzagamil.workers.dev`
(وبتزود عليه `/ping` و`/notifications/receipts` و`/notifications/documents`) أول ما حالة إيصال أو فاتورة مستلمة تتغير.
المتابعة كل 10 دقايق فاضلة برضه.
- `eta-callback` مش ورا Access، والحماية بالمفتاح اللي بيتكتب في البوابة (API Key)، وعليه كـsecret اسمه `ETA_CALLBACK_KEY`
  (من اللوحة: Workers & Pages ← eta-callback ← Settings ← Variables and Secrets). من غيره كل النداءات بترجع 503.
- بعد المفتاح بيكلم التطبيق بالـRPC من جوه Cloudflare (`EtaNotifications` في `worker/callback.ts`)، فالتطبيق نفسه فاضل كله ورا Access
  ومفيش فيه أي عنوان مفتوح. ما ينفعش نستثني path من Access هنا، لأن Access متربط بالـWorker كله.
- نفس الإشعار ممكن ييجي أكتر من مرة: `deliveryId` بيتسجل في `eta_deliveries` والمكرر بيترد عليه 200 وبس.
- الفواتير المستلمة الجديدة الـValid بتتجاب بسطورها وتدخل الأصناف والمخزون لوحدها (`eta_new_docs`، والباقي في الشغل الدوري).
- النشر: مع GitHub Actions بعد التطبيق، أو بإيدك `npm run deploy` وبعدين `npm run deploy:callback`.

حساب الـERP بتاع المصلحة (مرة واحدة، من الترمينال في فولدر web، والقيمة بتتكتب في الترمينال بس):
```
npx cf workers secrets update ETA_CLIENT_ID --worker eta-receipts --type secret_text --text "<client id>"
npx cf workers secrets update ETA_CLIENT_SECRET --worker eta-receipts --type secret_text --text "<client secret>"
# اختياري: نقطة البيع (الإرسال المباشر شغال بحساب الـERP من غيرها)
npx cf workers secrets update ETA_POS_CLIENT_ID --worker eta-receipts --type secret_text --text "<pos client id>"
npx cf workers secrets update ETA_POS_CLIENT_SECRET --worker eta-receipts --type secret_text --text "<pos client secret>"
npx cf workers secrets update ETA_POS_PRESHARED_KEY --worker eta-receipts --type secret_text --text "<pre-shared key>"
```
للتجربة محلياً: ملف `.dev.vars` (مش بيترفع) فيه `ETA_CLIENT_ID=…` و `ETA_CLIENT_SECRET=…`.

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
