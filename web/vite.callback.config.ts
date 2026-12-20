// بناء Worker الإشعارات (callback/، اسمه eta-callback): من غير صفحات، الـWorker بس.
// npm run build:callback ← callback/.cloudflare/output، وبعدين من callback: npx cf deploy --prebuilt
import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({ root: "callback", plugins: [cloudflare()] });
