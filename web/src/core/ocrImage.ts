// تجهيز صورة الفاتورة قبل الـOCR (من غير متصفح، عشان يتختبر): أبيض وأسود بعتبة محلية، تعديل الميل، وشيل خطوط الجدول.
// صور الموبايل فيها إضاءة مش متساوية وميل بسيط؛ من غيرهم Tesseract بيقرا الصورة النضيفة بس.
// الصورة هنا رمادي: Uint8Array بطول w*h، 0 أسود و255 أبيض.

export interface Gray { data: Uint8Array; w: number; h: number }

/** RGBA (من canvas) → رمادي. */
export function rgbaToGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Gray {
  const data = new Uint8Array(w * h);
  for (let p = 0, i = 0; p < w * h; p++, i += 4) data[p] = (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000;
  return { data, w, h };
}

/**
 * أبيض وأسود بعتبة محلية (Bradley): البكسل أسود لو أغمق من متوسط اللي حواليه بنسبة t.
 * بتشتغل مع ضل الموبايل والإضاءة اللي من ناحية واحدة، عكس عتبة ثابتة زي 128.
 */
export function binarize(img: Gray, t = 0.15, windowFrac = 1 / 24): Gray {
  const { data, w, h } = img;
  const s = Math.max(8, Math.round(Math.max(w, h) * windowFrac)) >> 1;
  const integral = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += data[y * w + x];
      integral[(y + 1) * (w + 1) + x + 1] = integral[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - s), y1 = Math.min(h, y + s + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - s), x1 = Math.min(w, x + s + 1);
      const sum = integral[y1 * (w + 1) + x1] - integral[y0 * (w + 1) + x1] - integral[y1 * (w + 1) + x0] + integral[y0 * (w + 1) + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      out[y * w + x] = data[y * w + x] < mean * (1 - t) ? 0 : 255;
    }
  }
  return { data: out, w, h };
}

/** الميل وقوته: score عالي = سطور أفقية واضحة. */
export function skewScan(bw: Gray, maxDeg = 6, stepDeg = 0.2): { deg: number; score: number } {
  const { data, w, h } = bw;
  const step = Math.max(1, Math.round(Math.max(w, h) / 1000));
  const pts: number[] = [];
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) if (data[y * w + x] === 0) pts.push(x, y);
  if (pts.length < 200) return { deg: 0, score: 0 };
  const bins = new Float64Array(Math.ceil((h + w * Math.tan((maxDeg * Math.PI) / 180) * 2) / step) + 4);
  const off = w * Math.tan((maxDeg * Math.PI) / 180);
  let best = 0, bestScore = -1;
  for (let deg = -maxDeg; deg <= maxDeg + 1e-9; deg += stepDeg) {
    const tan = Math.tan((deg * Math.PI) / 180);
    bins.fill(0);
    for (let i = 0; i < pts.length; i += 2) bins[Math.round((pts[i + 1] - pts[i] * tan + off) / step)]++;
    let score = 0;
    for (let i = 1; i < bins.length; i++) { const d = bins[i] - bins[i - 1]; score += d * d; }
    if (score > bestScore) { bestScore = score; best = deg; }
  }
  // بنقسم على عدد النقط عشان المقارنة بين اتجاهين تبقى عادلة
  return { deg: Math.round(best * 100) / 100, score: bestScore / (pts.length / 2) };
}

/**
 * ميل الصفحة بالدرجات (موجب = السطور نازلة ناحية اليمين). بندوّر على الزاوية اللي بتخلي
 * عدد البكسلات السودا في كل صف أحدّ ما يمكن (السطور وخطوط الجدول بتبقى قمم واضحة).
 */
export function estimateSkew(bw: Gray, maxDeg = 6, stepDeg = 0.2): number {
  return skewScan(bw, maxDeg, stepDeg).deg;
}

/** لف ربع لفة (q مرات، مع عقارب الساعة). */
export function rotateQuarter(img: Gray, q: number): Gray {
  const t = ((q % 4) + 4) % 4;
  if (t === 0) return img;
  const { data, w, h } = img;
  const W = t === 2 ? w : h, H = t === 2 ? h : w;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = data[y * w + x];
    if (t === 1) out[x * W + (h - 1 - y)] = v;
    else if (t === 2) out[(h - 1 - y) * W + (w - 1 - x)] = v;
    else out[(w - 1 - x) * W + y] = v;
  }
  return { data: out, w: W, h: H };
}

/** صورة أصغر (أطول ضلع max) عشان الحسابات السريعة. */
export function downscale(img: Gray, max: number): Gray {
  const f = Math.max(1, Math.ceil(Math.max(img.w, img.h) / max));
  if (f === 1) return img;
  const w = Math.floor(img.w / f), h = Math.floor(img.h / f);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = 255;
    for (let dy = 0; dy < f; dy++) for (let dx = 0; dx < f; dx++) m = Math.min(m, img.data[(y * f + dy) * img.w + x * f + dx]);
    out[y * w + x] = m;
  }
  return { data: out, w, h };
}

/**
 * الصورة متصورة بالعرض (السطور رأسية)؟ بنقارن وضوح السطور أفقي ورأسي على نسخة صغيرة أبيض وأسود.
 * بيقول بس محور السطور؛ لو مقلوبة (180) ده بيتعرف من ثقة الـOCR.
 */
export function textIsVertical(bw: Gray): boolean {
  const small = downscale(bw, 800);
  const h = skewScan(small, 4, 0.5).score, v = skewScan(rotateQuarter(small, 1), 4, 0.5).score;
  return v > h * 1.15;
}

/** بيلف الصورة عشان السطور تبقى أفقية (ميل deg من estimateSkew)؛ الأطراف بتبقى بيضا. */
export function deskew(img: Gray, deg: number): Gray {
  if (Math.abs(deg) < 0.15) return img;
  const { data, w, h } = img;
  const a = (deg * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const cx = w / 2, cy = h / 2;
  const out = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < h; y++) {
    const dy = y - cy;
    for (let x = 0; x < w; x++) {
      const dx = x - cx;
      const sx = Math.round(cx + dx * cos - dy * sin), sy = Math.round(cy + dx * sin + dy * cos);
      if (sx >= 0 && sx < w && sy >= 0 && sy < h) out[y * w + x] = data[sy * w + sx];
    }
  }
  return { data: out, w, h };
}

/**
 * بيشيل خطوط الجدول: أي خط أسود متصل (بيستحمل فجوة بكسلين) أطول من frac من عرض/طول الصورة بيبقى أبيض.
 * Tesseract بيتلخبط من حدود الخانات وبيسيب الأرقام الصغيرة اللي جواها. الصورة لازم تكون أبيض وأسود.
 */
export function removeLines(bw: Gray, frac = 0.2, maxGap = 2): Gray {
  const { w, h } = bw;
  const d = bw.data.slice();
  const wipe = new Uint8Array(w * h);
  const scan = (n: number, len: number, at: (i: number, k: number) => number, minRun: number) => {
    for (let i = 0; i < n; i++) {
      let start = -1, last = -1;
      for (let k = 0; k <= len; k++) {
        const dark = k < len && bw.data[at(i, k)] === 0;
        if (dark) { if (start < 0 || k - last - 1 > maxGap) { if (start >= 0 && last - start + 1 >= minRun) for (let j = start; j <= last; j++) wipe[at(i, j)] = 1; start = k; } last = k; continue; }
        if (k - last - 1 > maxGap || k === len) {
          if (start >= 0 && last - start + 1 >= minRun) for (let j = start; j <= last; j++) wipe[at(i, j)] = 1;
          if (k - last - 1 > maxGap || k === len) start = -1;
        }
      }
    }
  };
  scan(h, w, (y, x) => y * w + x, Math.max(40, Math.round(w * frac)));
  scan(w, h, (x, y) => y * w + x, Math.max(40, Math.round(h * frac)));
  // حواف الخط (من الـblur أو اللف) بتفضل بكسل أو اتنين جنبه: بنمسحهم كمان لو غامقين
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!wipe[p]) continue;
    d[p] = 255;
    for (let k = 1; k <= 2; k++) for (const q of [p - k * w, p + k * w, p - k, p + k]) if (q >= 0 && q < w * h && !wipe[q] && d[q] === 0 && lineNeighbor(wipe, q, w, h)) d[q] = 255;
  }
  return { data: d, w, h };
}

/** البكسل ده لازق في خط اتمسح؟ (عشان ما نمسحش حروف لازقة في الخط) */
function lineNeighbor(wipe: Uint8Array, q: number, w: number, h: number): boolean {
  let n = 0;
  for (const r of [q - w, q + w, q - 1, q + 1, q - 2 * w, q + 2 * w, q - 2, q + 2]) if (r >= 0 && r < w * h && wipe[r]) n++;
  return n >= 1;
}

/**
 * كل الخطوات: أبيض وأسود، تعديل الميل، شيل الخطوط. بيرجع الصورة الجاهزة والميل اللي اتصلح،
 * و gray = الصورة الرمادي بعد تعديل الميل بس (نفس الأبعاد والأماكن)، لموديل PaddleOCR اللي بيحب الصورة زي ما هي.
 */
export function prepareForOcr(img: Gray): { image: Gray; skewDeg: number; gray: Gray } {
  let bw = binarize(img);
  const skewDeg = estimateSkew(bw);
  bw = deskew(bw, skewDeg);
  return { image: removeLines(bw), skewDeg, gray: deskew(img, skewDeg) };
}

/** للتجربة من غير canvas. */
export function prepareGray(g: Uint8Array, w: number, h: number): Uint8Array {
  return prepareForOcr({ data: g, w, h }).image.data;
}

/**
 * بيعدّل اتجاه الصورة (ربع لفات): لو السطور رأسية بنجرب 90 و270، غير كده 0 و180،
 * وبنختار اللي الـOCR بيقراه بثقة أعلى على نسخة صغيرة. confidence بترجع ثقة القراية (0–100).
 * بنقف بدري لو أول اتجاه اتقرا كويس (أغلب الصور).
 */
export async function autoOrient(img: Gray, confidence: (g: Gray) => Promise<number>, good = 70): Promise<{ image: Gray; quarter: number; tried: { quarter: number; conf: number }[] }> {
  const small = binarize(downscale(img, 1400));
  const candidates = textIsVertical(small) ? [1, 3] : [0, 2];
  const tried: { quarter: number; conf: number }[] = [];
  for (const q of candidates) {
    const conf = await confidence(rotateQuarter(small, q));
    tried.push({ quarter: q, conf });
    if (conf >= good) break;
  }
  const best = tried.reduce((a, b) => (b.conf > a.conf ? b : a));
  return { image: rotateQuarter(img, best.quarter), quarter: best.quarter, tried };
}
