import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig(ctx => ({
	worker: {
		name: "eta-receipts",
		compatibilityDate: "2026-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "worker/index.ts",
		observability: { enabled: true },
		// العنوان https://eta-receipts.<حساب>.workers.dev، ومن غير عناوين preview (كلها ورا Cloudflare Access).
		workersDev: true,
		previewUrls: false,
		assets: { notFoundHandling: "single-page-application" },
		// كل 10 دقايق: الإيصالات المستنية أكواد، طلبات الأكواد الآلية، الإرسال الآلي للمصلحة، ومتابعة الحالة (worker/index.ts: periodic)
		triggers: [triggers.scheduled({ schedule: "*/10 * * * *" })],
		// RPC لـWorker الإشعارات (callback/، اسمه eta-callback) بس؛ ما لوش عنوان على النت (worker/callback.ts)
		exports: { EtaNotifications: exports.worker() },
		env: {
			// الإعدادات والأصناف والإيصالات. الجداول بتتعمل لوحدها أول مرة (worker/db.ts).
			DB: bindings.d1({ name: "eta-receipts" }),
			// "development" بس مع vite dev محلياً. أي حاجة تانية = لازم Cloudflare Access (worker/access.ts).
			APP_MODE: bindings.text(ctx.mode === "development" ? "development" : "production"),
			// Secrets بتتحط بـcf workers secrets update (مش متعرّفة هنا عشان الـdeploy ما يطلبهاش):
			//  - ETA_CLIENT_ID و ETA_CLIENT_SECRET: حساب الـERP عند المصلحة (worker/eta-api.ts).
			//  - ACCESS_TEAM_DOMAIN و ACCESS_AUD: Cloudflare Access.
			// مش متعرّفين هنا عشان الـdeploy ما يطلبهمش قبل ما Access يتعمل؛ ولو مش موجودين الـAPI مقفول (worker/access.ts).
		},
	},
}));
