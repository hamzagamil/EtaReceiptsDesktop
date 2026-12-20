import { describe, expect, it } from "vitest";
import { charList, charsToWords, cleanPaddleWords, ctcDecode, detBoxes, detInput, paddleRead, type RunModel } from "../src/core/paddle";

describe("PaddleOCR helpers", () => {
  it("قايمة الحروف: blank في الأول ومسافة في الآخر", () => {
    expect(charList("a\nb\n")).toEqual(["", "a", "b", " "]);
    expect(charList("a\r\nb")).toEqual(["", "a", "b", " "]);
  });

  it("مدخل موديل الأماكن مضاعفات 32 ومن غير تكبير", () => {
    const { tensor, sx } = detInput({ data: new Uint8Array(100 * 50).fill(255), w: 100, h: 50 }, 2048);
    expect(tensor.dims).toEqual([1, 3, 64, 96]);
    expect(sx).toBeCloseTo(100 / 96);
  });

  it("خريطة الاحتمالات: مجموعتين = صندوقين، والضعيف بيتساب", () => {
    const w = 40, h = 20, p = new Float32Array(w * h);
    for (let y = 2; y < 8; y++) for (let x = 2; x < 20; x++) p[y * w + x] = 0.9;   // كلمة قوية
    for (let y = 12; y < 18; y++) for (let x = 5; x < 30; x++) p[y * w + x] = 0.35;  // فوق العتبة بس متوسطها ضعيف
    const boxes = detBoxes({ data: p, dims: [1, 1, h, w] }, 2, 2);
    expect(boxes).toHaveLength(1);
    expect(boxes[0].x0).toBeLessThan(4);
    expect(boxes[0].x1).toBeGreaterThan(40);
  });

  it("فك CTC بيشيل التكرار والـblank", () => {
    const chars = ["", "1", "2", " "];
    const seq = [1, 1, 0, 1, 2, 2, 3, 2];
    const probs = new Float32Array(seq.length * 4);
    seq.forEach((c, t) => { probs[t * 4 + c] = 0.9; });
    expect(ctcDecode(probs, seq.length, 4, chars).map(c => c.ch).join("")).toBe("112 2");
  });

  it("الحروف بتتقسم كلمات بمكانها في الصندوق", () => {
    const at = (i: number) => (i + 0.5) / 10;
    const chars = [..."12"].map((ch, i) => ({ ch, at: at(i), p: 1 })).concat({ ch: " ", at: at(4), p: 1 }, ...[..."345"].map((ch, i) => ({ ch, at: at(6 + i), p: 1 })));
    const words = charsToWords(chars, { x0: 0, x1: 100, y0: 0, y1: 10, score: 1 }, 1);
    expect(words.map(w => w.text)).toEqual(["12", "345"]);
    expect(words[0].x1).toBeLessThan(words[1].x0);
  });

  it("بيشيل الحروف الصيني اللي Paddle بيطلّعها على العربي", () => {
    expect(cleanPaddleWords([{ text: "体育", x0: 0, x1: 1, y0: 0, y1: 1 }, { text: "12.5", x0: 0, x1: 1, y0: 0, y1: 1 }]).map(w => w.text)).toEqual(["12.5"]);
  });

  it("القراية كلها بموديل وهمي", async () => {
    const img = { data: new Uint8Array(64 * 32).fill(255), w: 64, h: 32 };
    const run: RunModel = async (m, t) => {
      if (m === "det") {
        const [, , h, w] = t.dims; const p = new Float32Array(h * w);
        for (let y = 8; y < 20; y++) for (let x = 4; x < 50; x++) p[y * w + x] = 0.9;
        return { data: p, dims: [1, 1, h, w] };
      }
      const steps = 4, classes = 4, n = t.dims[0], out = new Float32Array(n * steps * classes);
      [1, 0, 2, 2].forEach((c, s) => { out[s * classes + c] = 0.95; });
      return { data: out, dims: [n, steps, classes] };
    };
    const words = await paddleRead(img, run, ["", "4", "2", " "]);
    expect(words.map(w => w.text)).toEqual(["42"]);
  });
});
