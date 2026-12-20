import { bindings, defineConfig } from "cf/config";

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
		env: {
			// الإعدادات والأصناف والإيصالات. الجداول بتتعمل لوحدها أول مرة (worker/db.ts).
			DB: bindings.d1({ name: "eta-receipts" }),
			// متصفح Browser Run للبوابة (الدخول وجلب الفواتير المستلمة)
			BROWSER: bindings.browser(),
			// "development" بس مع vite dev محلياً. أي حاجة تانية = لازم Cloudflare Access (worker/access.ts).
			APP_MODE: bindings.text(ctx.mode === "development" ? "development" : "production"),
			// ACCESS_TEAM_DOMAIN و ACCESS_AUD بيتحطوا secrets بعد أول deploy (cf workers secrets update).
			// مش متعرّفين هنا عشان الـdeploy ما يطلبهمش قبل ما Access يتعمل؛ ولو مش موجودين الـAPI مقفول (worker/access.ts).
		},
	},
}));
