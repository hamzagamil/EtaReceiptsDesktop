// قراية الأرقام والكلام اللاتيني بموديل PaddleOCR (PP-OCRv4، ONNX). أدق بكتير من Tesseract في أرقام الفواتير
// (الكمية، السعر، سعر الجمهور) وأسامي الأصناف بالإنجليزي، بس ما بيقراش عربي: نص Tesseract بيفضل لاختيار الفاتورة.
// هنا الحسابات بس (تجهيز الصورة، استخراج أماكن الكلام، فك الحروف)؛ تشغيل الموديل بيتبعت من بره
// (onnxruntime-web في المتصفح، ونفس الكود في الاختبارات على Node).
import type { OcrWord } from "./invoiceMatch";
import type { Gray } from "./ocrImage";

export interface Tensor { data: Float32Array; dims: readonly number[] }
export type RunModel = (model: "det" | "rec", input: Tensor) => Promise<Tensor>;

export interface PaddleOptions {
  /** أطول ضلع للصورة اللي بتدخل موديل الأماكن (مضاعفات 32). */
  detMaxSide?: number;
  /** عتبة البكسل وعتبة متوسط الصندوق (زي إعدادات PaddleOCR الافتراضية). */
  thresh?: number;
  boxThresh?: number;
  /** توسيع الصندوق حوالين الكلام (unclip). */
  unclip?: number;
  /** أقل ثقة لكلمة نقبلها (0–1). */
  minScore?: number;
}

const DEF: Required<PaddleOptions> = { detMaxSide: 2048, thresh: 0.3, boxThresh: 0.5, unclip: 1.6, minScore: 0.5 };

/** قايمة الحروف من ppocr_keys_v1.txt: 0 = blank (CTC)، وآخر واحد مسافة. */
export function charList(keysText: string): string[] {
  const keys = keysText.replace(/\r/g, "").split("\n");
  if (keys.at(-1) === "") keys.pop();
  return ["", ...keys, " "];
}

/** صندوق كلام في إحداثيات الصورة الأصلية. */
export interface Box { x0: number; y0: number; x1: number; y1: number; score: number }

/** الصورة الرمادي → مدخل موديل الأماكن: RGB متكرر، normalize بتاع ImageNet، أبعاد مضاعفات 32. */
export function detInput(img: Gray, maxSide = DEF.detMaxSide): { tensor: Tensor; sx: number; sy: number } {
  const s = Math.min(1, maxSide / Math.max(img.w, img.h));
  const w = Math.max(32, Math.round((img.w * s) / 32) * 32), h = Math.max(32, Math.round((img.h * s) / 32) * 32);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  const out = new Float32Array(3 * w * h);
  const fx = img.w / w, fy = img.h / h;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const v = sampleBox(img, x * fx, y * fy, fx, fy) / 255;
      for (let c = 0; c < 3; c++) out[c * w * h + y * w + x] = (v - mean[c]) / std[c];
    }
  }
  return { tensor: { data: out, dims: [1, 3, h, w] }, sx: fx, sy: fy };
}

/** متوسط البكسلات في المربع (للتصغير من غير ما الخطوط الرفيعة تضيع). */
function sampleBox(img: Gray, x: number, y: number, fw: number, fh: number): number {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(img.w, Math.max(x0 + 1, Math.floor(x + fw))), y1 = Math.min(img.h, Math.max(y0 + 1, Math.floor(y + fh)));
  let t = 0, n = 0;
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { t += img.data[yy * img.w + xx]; n++; }
  return n ? t / n : 255;
}

/**
 * خريطة الاحتمالات (مخرج موديل الأماكن) → صناديق: البكسلات فوق العتبة، كل مجموعة متصلة صندوق،
 * بنسيب الصناديق اللي متوسطها ضعيف، وبنوسّع الصندوق زي PaddleOCR (المساحة × unclip ÷ المحيط).
 * الصورة متعدّل ميلها قبل كده، فالصناديق أفقية.
 */
export function detBoxes(prob: Tensor, sx: number, sy: number, opt: PaddleOptions = {}): Box[] {
  const o = { ...DEF, ...opt };
  const h = prob.dims[2], w = prob.dims[3], p = prob.data;
  const label = new Int32Array(w * h).fill(-1);
  const boxes: Box[] = [];
  const stack: number[] = [];
  for (let start = 0; start < w * h; start++) {
    if (label[start] !== -1 || p[start] <= o.thresh) continue;
    let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
    label[start] = boxes.length;
    stack.push(start);
    while (stack.length) {
      const q = stack.pop()!;
      const x = q % w, y = (q - x) / w;
      n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const r of [x > 0 ? q - 1 : -1, x < w - 1 ? q + 1 : -1, y > 0 ? q - w : -1, y < h - 1 ? q + w : -1]) {
        if (r >= 0 && label[r] === -1 && p[r] > o.thresh) { label[r] = boxes.length; stack.push(r); }
      }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (Math.min(bw, bh) < 3 || n < 10) { boxes.push({ x0: 0, y0: 0, x1: -1, y1: -1, score: 0 }); continue; }
    // متوسط الاحتمال جوه الصندوق (box score بتاع PaddleOCR)
    let t = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) t += p[y * w + x];
    const score = t / (bw * bh);
    const d = (bw * bh * o.unclip) / (2 * (bw + bh));
    boxes.push({ x0: (x0 - d) * sx, y0: (y0 - d) * sy, x1: (x1 + 1 + d) * sx, y1: (y1 + 1 + d) * sy, score });
  }
  return boxes.filter(b => b.x1 > b.x0 && b.score >= o.boxThresh);
}

const REC_H = 48;

/** قص صندوق من الصورة وتكبيره/تصغيره لارتفاع 48، وبعدين normalize (x/127.5 − 1). العرض بيتملي أبيض لحد width. */
export function recCrop(img: Gray, b: Box, width: number, out: Float32Array, offset: number): number {
  const x0 = Math.max(0, b.x0), y0 = Math.max(0, b.y0), x1 = Math.min(img.w, b.x1), y1 = Math.min(img.h, b.y1);
  const bh = Math.max(1, y1 - y0), bw = Math.max(1, x1 - x0);
  const cw = Math.min(width, Math.max(1, Math.round((REC_H * bw) / bh)));
  const plane = REC_H * width;
  for (let y = 0; y < REC_H; y++) {
    const sy = y0 + ((y + 0.5) * bh) / REC_H - 0.5;
    for (let x = 0; x < width; x++) {
      const v = x < cw ? bilinear(img, x0 + ((x + 0.5) * bw) / cw - 0.5, sy) : 255;
      const n = v / 127.5 - 1;
      out[offset + y * width + x] = n; out[offset + plane + y * width + x] = n; out[offset + 2 * plane + y * width + x] = n;
    }
  }
  return cw;
}

function bilinear(img: Gray, x: number, y: number): number {
  const cx = Math.min(img.w - 1, Math.max(0, x)), cy = Math.min(img.h - 1, Math.max(0, y));
  const xa = Math.floor(cx), ya = Math.floor(cy), xb = Math.min(img.w - 1, xa + 1), yb = Math.min(img.h - 1, ya + 1);
  const fx = cx - xa, fy = cy - ya, d = img.data, w = img.w;
  return (d[ya * w + xa] * (1 - fx) + d[ya * w + xb] * fx) * (1 - fy) + (d[yb * w + xa] * (1 - fx) + d[yb * w + xb] * fx) * fy;
}

/** حرف اتقرا ومكانه (بالنسبة لعرض الصورة اللي دخلت الموديل، 0–1). */
export interface RecChar { ch: string; at: number; p: number }

/** فك CTC: أعلى احتمال في كل خطوة، بنشيل التكرار والـblank. */
export function ctcDecode(probs: Float32Array, steps: number, classes: number, chars: readonly string[], offset = 0): RecChar[] {
  const out: RecChar[] = [];
  let prev = -1;
  for (let t = 0; t < steps; t++) {
    let best = 0, bp = -1;
    const base = offset + t * classes;
    for (let c = 0; c < classes; c++) if (probs[base + c] > bp) { bp = probs[base + c]; best = c; }
    if (best !== 0 && best !== prev) out.push({ ch: chars[best] ?? "", at: (t + 0.5) / steps, p: bp });
    prev = best;
  }
  return out;
}

/** حروف السطر → كلمات (بالمسافات) بأماكنها الحقيقية في الصورة، من مكان كل حرف في الصندوق. */
export function charsToWords(chars: readonly RecChar[], b: Box, usedFrac: number): OcrWord[] {
  const words: OcrWord[] = [];
  const bw = b.x1 - b.x0, step = (bw / Math.max(1, chars.length)) * 0.5;
  let cur: RecChar[] = [];
  const flush = () => {
    if (!cur.length) return;
    const xs = cur.map(c => b.x0 + (c.at / usedFrac) * bw);
    const conf = (100 * cur.reduce((t, c) => t + c.p, 0)) / cur.length;
    words.push({ text: cur.map(c => c.ch).join(""), x0: Math.max(b.x0, Math.min(...xs) - step), x1: Math.min(b.x1, Math.max(...xs) + step), y0: b.y0, y1: b.y1, conf });
    cur = [];
  };
  for (const c of chars) { if (c.ch === " ") flush(); else cur.push(c); }
  flush();
  return words;
}

/**
 * القراية كلها: الأماكن، وبعدين كل صندوق بيتقري (دفعات بعرض متقارب).
 * بيرجع كلمات بإحداثيات الصورة اللي دخلت، زي كلمات Tesseract بالظبط.
 */
export async function paddleRead(img: Gray, run: RunModel, chars: readonly string[], opt: PaddleOptions = {}): Promise<OcrWord[]> {
  const o = { ...DEF, ...opt };
  const det = detInput(img, o.detMaxSide);
  const boxes = detBoxes(await run("det", det.tensor), det.sx, det.sy, o)
    // صناديق رأسية (ختم، كلام مكتوب بالطول) مش بتاعتنا
    .filter(b => b.x1 - b.x0 >= 0.6 * (b.y1 - b.y0));
  const ratio = (b: Box) => (b.x1 - b.x0) / Math.max(1, b.y1 - b.y0);
  const order = boxes.map((_, i) => i).sort((a, b) => ratio(boxes[a]) - ratio(boxes[b]));
  const words: OcrWord[] = [];
  const BATCH = 8;
  for (let s = 0; s < order.length; s += BATCH) {
    const idx = order.slice(s, s + BATCH);
    const width = Math.min(2400, Math.max(REC_H * 4, Math.ceil((REC_H * Math.max(...idx.map(i => ratio(boxes[i])))) / 8) * 8));
    const plane = 3 * REC_H * width;
    const input = new Float32Array(idx.length * plane);
    const used = idx.map((i, k) => recCrop(img, boxes[i], width, input, k * plane) / width);
    const outp = await run("rec", { data: input, dims: [idx.length, 3, REC_H, width] });
    const [, steps, classes] = outp.dims;
    idx.forEach((i, k) => {
      const cs = ctcDecode(outp.data, steps, classes, chars, k * steps * classes);
      if (!cs.length) return;
      const score = cs.reduce((t, c) => t + c.p, 0) / cs.length;
      if (score < o.minScore) return;
      words.push(...charsToWords(cs, boxes[i], used[k]));
    });
  }
  return words;
}

/**
 * Paddle بيطلّع حروف صيني لما يشوف كلام عربي: بنشيلها ونسيب الأرقام واللاتيني بس.
 * (جربنا نضيف كلمات Tesseract العربي في نفس الصفوف: المطابقة بقت أوحش، لأن صناديقها بتوصل صفوف ببعض.)
 */
export function cleanPaddleWords(words: readonly OcrWord[]): OcrWord[] {
  return words.map(w => ({ ...w, text: w.text.replace(/[^\x20-\x7E٠-٩٫٪]/g, "") })).filter(w => w.text.trim());
}
