import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "eta-receipts",
		compatibilityDate: "2026-12-01",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint: "worker/index.ts",
		observability: { enabled: true },
		assets: { notFoundHandling: "single-page-application" },
		env: {
			// الإعدادات والأصناف والإيصالات. الجداول بتتعمل لوحدها أول مرة (worker/db.ts).
			DB: bindings.d1({ name: "eta-receipts" }),
			// متصفح Browser Run للبوابة (الدخول وجلب الفواتير المستلمة)
			BROWSER: bindings.browser(),
		},
	},
});
