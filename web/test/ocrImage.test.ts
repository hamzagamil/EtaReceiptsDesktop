// تجهيز صورة الفاتورة قبل الـOCR: عتبة محلية، الميل، وخطوط الجدول. صور صناعية صغيرة.
import { describe, expect, it } from "vitest";
import { binarize, deskew, estimateSkew, removeLines, rotateQuarter, textIsVertical, type Gray } from "../src/core/ocrImage";

const blank = (w: number, h: number, v = 255): Gray => ({ data: new Uint8Array(w * h).fill(v), w, h });
const set = (g: Gray, x: number, y: number, v: number) => { if (x >= 0 && x < g.w && y >= 0 && y < g.h) g.data[y * g.w + x] = v; };
const at = (g: Gray, x: number, y: number) => g.data[y * g.w + x];

/** "حروف": مربعات صغيرة 6×10 على سطور كل 30 بكسل، مايلة بزاوية deg. */
function page(w: number, h: number, deg: number, bg = (x: number, _y: number) => 255 - Math.round((x / w) * 140)): Gray {
  const g: Gray = { data: new Uint8Array(w * h), w, h };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) g.data[y * w + x] = bg(x, y);
  const tan = Math.tan((deg * Math.PI) / 180);
  for (let line = 30; line < h - 30; line += 30)
    for (let x = 20; x < w - 20; x += 12)
      for (let dy = 0; dy < 10; dy++) for (let dx = 0; dx < 6; dx++) set(g, x + dx, Math.round(line + dy + (x + dx) * tan), Math.max(0, bg(x, line) - 120));
  return g;
}

describe("binarize", () => {
  it("keeps text black and background white under a shadow, where a fixed threshold fails", () => {
    const g = page(400, 200, 0);
    const bw = binarize(g);
    expect(at(bw, 22, 32)).toBe(0); // حرف في الناحية الفاتحة
    expect(at(bw, 370, 32)).toBe(0); // حرف في الضل
    expect(at(bw, 380, 50)).toBe(255); // خلفية في الضل (رمادي ~115، تحت 128)
    expect(g.data[50 * 400 + 380]).toBeLessThan(128);
  });
});

describe("skew", () => {
  it("finds the angle and straightens the lines", () => {
    for (const deg of [-3, 0, 2.4]) {
      const bw = binarize(page(600, 400, deg));
      const est = estimateSkew(bw);
      expect(Math.abs(est - deg)).toBeLessThanOrEqual(0.3);
      // بعد التعديل: نفس السطر في أول الصفحة وآخرها على نفس الارتفاع تقريباً
      expect(Math.abs(estimateSkew(deskew(bw, est)))).toBeLessThanOrEqual(0.3);
    }
  });
});

describe("removeLines", () => {
  it("removes long table lines and keeps text, even text touching a line", () => {
    const g = blank(300, 200);
    for (let x = 10; x < 290; x++) { set(g, x, 100, 0); set(g, x, 101, 0); } // خط أفقي
    for (let y = 10; y < 190; y++) set(g, 150, y, 0); // خط رأسي
    for (let y = 60; y < 70; y++) for (let x = 40; x < 46; x++) set(g, x, y, 0); // حرف
    for (let y = 102; y < 112; y++) for (let x = 60; x < 66; x++) set(g, x, y, 0); // حرف لازق في الخط
    const out = removeLines(g);
    expect(at(out, 200, 100)).toBe(255);
    expect(at(out, 150, 30)).toBe(255);
    expect(at(out, 42, 65)).toBe(0);
    expect(at(out, 62, 108)).toBe(0);
  });
});

describe("orientation", () => {
  it("rotates by quarter turns and back", () => {
    const g: Gray = { data: Uint8Array.from([1, 2, 3, 4, 5, 6]), w: 3, h: 2 };
    const r = rotateQuarter(g, 1);
    expect([r.w, r.h]).toEqual([2, 3]);
    expect([...r.data]).toEqual([4, 1, 5, 2, 6, 3]);
    expect([...rotateQuarter(r, 3).data]).toEqual([...g.data]);
    expect([...rotateQuarter(g, 2).data]).toEqual([6, 5, 4, 3, 2, 1]);
  });
  it("tells a sideways page from an upright one", () => {
    const bw = binarize(page(600, 400, 0));
    expect(textIsVertical(bw)).toBe(false);
    expect(textIsVertical(rotateQuarter(bw, 1))).toBe(true);
    expect(textIsVertical(rotateQuarter(bw, 3))).toBe(true);
  });
});
