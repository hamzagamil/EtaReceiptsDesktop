// OCR في المتصفح نفسه بـTesseract.js (عربي + إنجليزي). الصورة ما بتخرجش من الجهاز.
// ملفات المحرك واللغات بتتخدم من التطبيق (/ocr، شوف scripts/copy-ocr.mjs) وبتتحفظ في المتصفح بعد أول مرة.
import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import { mergeWords, wordsToRows, type OcrLine, type OcrWord } from "../core/invoiceMatch";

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

/**
 * بيشيل خطوط الجدول: أي صف أو عمود بكسلات غامقة متصلة أطول من 35٪ من عرض/طول الصورة بيبقى أبيض.
 * Tesseract بيتلخبط من حدود الخانات وبيسيب الأرقام الصغيرة اللي جواها.
 */
function removeGridLines(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  const dark = (i: number) => d[i] < 128;
  const runH = Math.max(40, Math.round(w * 0.35)), runV = Math.max(40, Math.round(h * 0.35));
  const wipe = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x <= w; x++) {
      if (x < w && dark((y * w + x) * 4)) { run++; continue; }
      if (run >= runH) for (let k = x - run; k < x; k++) wipe[y * w + k] = 1;
      run = 0;
    }
  }
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y <= h; y++) {
      if (y < h && dark((y * w + x) * 4)) { run++; continue; }
      if (run >= runV) for (let k = y - run; k < y; k++) wipe[k * w + x] = 1;
      run = 0;
    }
  }
  for (let p = 0; p < w * h; p++) if (wipe[p]) { d[p * 4] = d[p * 4 + 1] = d[p * 4 + 2] = 255; }
  ctx.putImageData(img, 0, 0);
}

/** الصورة بالاتجاه الصح، وحجم مناسب للقراية (~2400 بكسل أطول ضلع)، رمادي وتباين أعلى، ومن غير خطوط الجدول. */
async function prepare(file: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(3, 2400 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.filter = "grayscale(1) contrast(1.35)";
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  ctx.filter = "none";
  removeGridLines(ctx, canvas.width, canvas.height);
  return canvas;
}

export interface OcrResult { text: string; lines: OcrLine[]; confidence: number }

export async function readInvoiceImage(file: Blob, progress?: (text: string) => void): Promise<OcrResult> {
  onProgress = progress ?? null;
  try {
    const w = await getWorker();
    // جداول الفواتير: وضع "نص متفرق" بيلاقي الكلام جوه خانات الجدول (وضع البلوك الواحد بيسيب الجدول كله)،
    // وبعدين إحنا بنجمّع الكلمات في صفوف حسب مكانها
    await w.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: "1" });
    progress?.("بجهّز الصورة");
    const canvas = await prepare(file);
    const toWords = (data: Awaited<ReturnType<Worker["recognize"]>>["data"]): OcrWord[] =>
      (data.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words)))
        .map(x => ({ text: x.text, x0: x.bbox.x0, x1: x.bbox.x1, y0: x.bbox.y0, y1: x.bbox.y1, conf: x.confidence }));
    const { data } = await w.recognize(canvas, {}, { text: true, blocks: true });
    // pass تانية للأرقام بس: بتلقط الخانات الصغيرة (الكمية، سعر الجمهور) اللي الأولى سابتها
    progress?.("بقرا الأرقام تاني");
    await w.setParameters({ tessedit_char_whitelist: "0123456789.,%٠١٢٣٤٥٦٧٨٩٫" });
    const numbers = await w.recognize(canvas, {}, { blocks: true });
    await w.setParameters({ tessedit_char_whitelist: "" });
    const lines: OcrLine[] = wordsToRows(mergeWords(toWords(data), toWords(numbers.data)));
    return { text: lines.map(l => l.text).join("\n"), lines, confidence: data.confidence };
  } finally { onProgress = null; }
}
