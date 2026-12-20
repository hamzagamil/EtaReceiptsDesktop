// OCR في المتصفح نفسه، والصورة ما بتخرجش من الجهاز:
//  - PaddleOCR (PP-OCRv4 بـonnxruntime-web) للأرقام والكلام اللاتيني: أدق بكتير في أسعار الفواتير.
//  - Tesseract.js (عربي + إنجليزي) لاتجاه الصورة وللنص العربي (اختيار الفاتورة)، ولو Paddle ما اشتغلش بيقرا كل حاجة زي الأول.
// الملفات بتتخدم من التطبيق (/ocr، شوف scripts/copy-ocr.mjs) وبتتحفظ في المتصفح بعد أول مرة.
import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import { mergeWords, wordsToRows, type OcrLine, type OcrWord } from "../core/invoiceMatch";
import { autoOrient, prepareForOcr, rgbaToGray, type Gray } from "../core/ocrImage";
import { charList, cleanPaddleWords, paddleRead, type RunModel } from "../core/paddle";

let worker: Promise<Worker> | null = null;
let onProgress: ((text: string) => void) | null = null;

const STATUS: Record<string, string> = {
  "loading tesseract core": "بحمّل محرك القراية",
  "initializing tesseract": "بجهّز المحرك",
  "loading language traineddata": "بحمّل بيانات العربي والإنجليزي (أول مرة بس)",
  "initializing api": "بجهّز القراية",
  "recognizing text": "بقرا الصورة",
};

function getWorker(): Promise<Worker> {
  worker ??= createWorker(["ara", "eng"], OEM.LSTM_ONLY, {
    workerPath: "/ocr/worker.min.js",
    corePath: "/ocr/core",
    langPath: "/ocr/lang",
    gzip: true,
    logger: m => onProgress?.(`${STATUS[m.status] ?? m.status}${m.progress ? ` ${Math.round(m.progress * 100)}٪` : ""}`),
  }).catch(e => { worker = null; throw e; });
  return worker;
}

let paddle: Promise<{ run: RunModel; chars: string[] }> | null = null;

/** موديلات PaddleOCR (~16 ميجا) ومحرك onnxruntime (~15 ميجا): أول مرة بس، وبعدين من كاش المتصفح. */
function getPaddle(): Promise<{ run: RunModel; chars: string[] }> {
  paddle ??= (async () => {
    const ort = await import("onnxruntime-web/wasm");
    ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
    const load = async (url: string) => {
      const r = await fetch(url, { cache: "force-cache" });
      if (!r.ok) throw new Error(`${url}: ${r.status}`);
      return new Uint8Array(await r.arrayBuffer());
    };
    const [det, rec, keys] = await Promise.all([
      load("/ocr/paddle/det.onnx").then(b => ort.InferenceSession.create(b)),
      load("/ocr/paddle/rec.onnx").then(b => ort.InferenceSession.create(b)),
      fetch("/ocr/paddle/keys.txt", { cache: "force-cache" }).then(r => r.text()),
    ]);
    const run: RunModel = async (m, t) => {
      const s = m === "det" ? det : rec;
      const out = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", t.data, t.dims as number[]) });
      const o = out[s.outputNames[0]];
      return { data: o.data as Float32Array, dims: o.dims };
    };
    return { run, chars: charList(keys) };
  })().catch(e => { paddle = null; throw e; });
  return paddle;
}

/**
 * الصورة بالاتجاه الصح وبحجم مناسب للقراية (~2400 بكسل أطول ضلع)، وبعدين (core/ocrImage):
 * أبيض وأسود بعتبة محلية (ضل الموبايل والإضاءة)، تعديل الميل، وشيل خطوط الجدول.
 */
function toCanvas(g: Gray): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = g.w; canvas.height = g.h;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(g.w, g.h);
  for (let p = 0, i = 0; p < g.data.length; p++, i += 4) { img.data[i] = img.data[i + 1] = img.data[i + 2] = g.data[p]; img.data[i + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

async function prepare(file: Blob, w: Worker): Promise<{ canvas: HTMLCanvasElement; gray: Gray; skewDeg: number; quarter: number }> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(3, 2400 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const gray = rgbaToGray(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
  // الصورة متصورة بالعرض أو مقلوبة: بنجرب الاتجاهات على نسخة صغيرة وناخد اللي بيتقري أحسن
  const o = await autoOrient(gray, async g => (await w.recognize(toCanvas(g))).data.confidence);
  const { image, skewDeg, gray: straight } = prepareForOcr(o.image);
  return { canvas: toCanvas(image), gray: straight, skewDeg, quarter: o.quarter };
}

export interface OcrResult {
  text: string; lines: OcrLine[]; confidence: number; skewDeg: number;
  /** paddle: الأرقام واللاتيني من PaddleOCR والعربي من Tesseract. tesseract: Tesseract لوحده (Paddle ما اشتغلش). */
  engine: "paddle" | "tesseract";
}

export async function readInvoiceImage(file: Blob, progress?: (text: string) => void): Promise<OcrResult> {
  onProgress = progress ?? null;
  try {
    const w = await getWorker();
    // جداول الفواتير: وضع "نص متفرق" بيلاقي الكلام جوه خانات الجدول (وضع البلوك الواحد بيسيب الجدول كله)،
    // وبعدين إحنا بنجمّع الكلمات في صفوف حسب مكانها
    await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: "1", tessedit_char_whitelist: "" });
    progress?.("بجهّز الصورة");
    const { canvas, gray, skewDeg } = await prepare(file, w);
    const toWords = (data: Awaited<ReturnType<Worker["recognize"]>>["data"]): OcrWord[] =>
      (data.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words)))
        .map(x => ({ text: x.text, x0: x.bbox.x0, x1: x.bbox.x1, y0: x.bbox.y0, y1: x.bbox.y1, conf: x.confidence }));
    const { data } = await w.recognize(canvas, {}, { text: true, blocks: true });
    // PaddleOCR للأرقام واللاتيني على الصورة الرمادي (نفس الاتجاه والميل)
    try {
      progress?.("بحمّل موديل قراية الأرقام (أول مرة بس)");
      const p = await getPaddle();
      progress?.("بقرا الأرقام والأسامي");
      const words = cleanPaddleWords(await paddleRead(gray, p.run, p.chars));
      if (words.some(x => /\d/.test(x.text))) {
        // الصفوف من Paddle بس (أدق للأسعار)، والنص فيه كمان قراية Tesseract (العربي) عشان اختيار الفاتورة بالاسم
        const lines = wordsToRows(words);
        return { text: [...lines.map(l => l.text), data.text].join("\n"), lines, confidence: data.confidence, skewDeg, engine: "paddle" };
      }
    } catch (e) {
      console.warn("PaddleOCR failed, using Tesseract only", e);
    }
    // pass تانية للأرقام بس: بتلقط الخانات الصغيرة (الكمية، سعر الجمهور) اللي الأولى سابتها
    progress?.("بقرا الأرقام تاني");
    let numbers: typeof data | null = null;
    try {
      await w.setParameters({ tessedit_char_whitelist: "0123456789.,%٠١٢٣٤٥٦٧٨٩٫٪" });
      numbers = (await w.recognize(canvas, {}, { blocks: true })).data;
    } finally { await w.setParameters({ tessedit_char_whitelist: "" }); }
    const lines: OcrLine[] = wordsToRows(mergeWords(toWords(data), toWords(numbers)));
    return { text: lines.map(l => l.text).join("\n"), lines, confidence: data.confidence, skewDeg, engine: "tesseract" };
  } finally { onProgress = null; }
}

/** فاتورة من كذا صفحة: كل صورة لوحدها، والسطور ورا بعض بنفس الترتيب. */
export async function readInvoiceImages(files: readonly Blob[], progress?: (text: string) => void): Promise<OcrResult> {
  const parts: OcrResult[] = [];
  for (const [i, f] of files.entries()) {
    const tag = files.length > 1 ? `صفحة ${i + 1} من ${files.length}: ` : "";
    parts.push(await readInvoiceImage(f, progress && (t => progress(tag + t))));
  }
  return {
    text: parts.map(p => p.text).join("\n"),
    lines: parts.flatMap(p => p.lines),
    confidence: parts.length ? parts.reduce((t, p) => t + p.confidence, 0) / parts.length : 0,
    skewDeg: parts[0]?.skewDeg ?? 0,
    engine: parts.every(p => p.engine === "paddle") ? "paddle" : "tesseract",
  };
}
