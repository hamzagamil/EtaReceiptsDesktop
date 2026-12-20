// بينسخ ملفات Tesseract.js (المحرك وبيانات العربي والإنجليزي) في public/ocr عشان تتخدم من التطبيق نفسه
// ومن غير CDN خارجي. الملفات دي مش بتترفع على git (بتتنسخ من node_modules مع dev و build).
import { copyFileSync, mkdirSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const out = "public/ocr";
const files = [
  ["node_modules/tesseract.js/dist/worker.min.js", "worker.min.js"],
  // بنستخدم LSTM بس؛ المتصفح بيختار أسرع نسخة يقدر يشغّلها
  ["node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js", "core/tesseract-core-lstm.wasm.js"],
  ["node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js", "core/tesseract-core-simd-lstm.wasm.js"],
  ["node_modules/tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js", "core/tesseract-core-relaxedsimd-lstm.wasm.js"],
  ["node_modules/@tesseract.js-data/ara/4.0.0_best_int/ara.traineddata.gz", "lang/ara.traineddata.gz"],
  ["node_modules/@tesseract.js-data/eng/4.0.0/eng.traineddata.gz", "lang/eng.traineddata.gz"],
];
let bytes = 0;
for (const [from, to] of files) {
  if (!existsSync(from)) throw new Error(`OCR file missing: ${from} (npm install?)`);
  const dest = join(out, to);
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(from, dest);
  bytes += statSync(dest).size;
}
console.log(`OCR files copied to ${out} (${(bytes / 1e6).toFixed(1)} MB)`);
