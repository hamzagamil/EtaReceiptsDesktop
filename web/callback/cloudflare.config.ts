import { bindings, defineConfig } from "cf/config";

// Worker الإشعارات: https://eta-callback.<حساب>.workers.dev
// بيتنشر بعد eta-receipts (لازم يكون فيه EtaNotifications). النشر: cd callback && npx cf deploy (أو GitHub Actions).
export default defineConfig({
	worker: {
		name: "eta-callback",
		compatibilityDate: "2026-12-01",
		entrypoint: "index.ts",
		observability: { enabled: true },
		workersDev: true,
		previewUrls: false,
		env: {
			// RPC للـWorker الأساسي (worker/callback.ts: EtaNotifications). من جوه Cloudflare، مش ورا Access.
			MAIN: bindings.worker({ worker: "eta-receipts", exportName: "EtaNotifications" }),
			// ETA_CALLBACK_KEY: secret بيتحط من لوحة Cloudflare (Workers & Pages ← eta-callback ← Settings ← Variables and Secrets).
		},
	},
});
