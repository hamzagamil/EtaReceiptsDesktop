// مطابقة صورة فاتورة الورق (بعد الـOCR) مع الفاتورة الإلكترونية اللي جت من المصلحة، وقراية سعر الجمهور لكل صنف.
// الفاتورة الإلكترونية فيها كل السطور (الاسم والكود والكمية وسعر الشراء)، فالـOCR مش محتاج يفهم الفاتورة كلها:
// بس يلاقي كل سطر معروف في الصورة (بالأرقام اللي نعرفها) ويقرا منه الرقم الزيادة = سعر الجمهور.
import { D, r2, strip, Decimal } from "./money";
import type { ReceivedInvoice, ReceivedLine } from "./portal";

export interface OcrWord { text: string; x0: number; x1: number; y0: number; y1: number; conf?: number }
export interface OcrLine { text: string; words: OcrWord[] }

/** أرقام عربي/فارسي → إنجليزي، وعلامات العشري والآلاف. */
export function latinDigits(s: string): string {
  return s.replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 0x6f0)).replace(/٫/g, ".").replace(/٬/g, ",");
}

export interface NumToken { value: Decimal; x: number; raw: string }

/** الأرقام اللي في السطر، كل رقم بمكانه الأفقي (نص الكلمة). 1,234.50 و 38.40 و 12 كلهم أرقام؛ 14% لأ. */
/** نسب الخصم اللي في السطر (20% أو %20)، من 1 لـ 90. */
export function percentsIn(line: OcrLine): Decimal[] {
  const out: Decimal[] = [];
  for (const w of line.words) {
    const t = latinDigits(w.text).replace(/٪/g, "%");
    const m = t.match(/(?:^|[^\d.])(\d{1,2}(?:\.\d+)?)\s*%|%\s*(\d{1,2}(?:\.\d+)?)(?![\d.])/);
    const v = m?.[1] ?? m?.[2];
    if (!v) continue;
    const d = D(v);
    if (d.gte(1) && d.lte(90)) out.push(d);
  }
  return out;
}

export function numbersIn(line: OcrLine): NumToken[] {
  const out: NumToken[] = [];
  for (const w of line.words) {
    const t = latinDigits(w.text).trim();
    if (/%/.test(t)) continue;
    // بنشيل علامات الترقيم حوالين الرقم بس؛ لو فيه حروف ملزوقة فيه (x12) مش رقم
    const m = t.replace(/^[^\p{L}\p{N}-]+|[^\p{L}\p{N}]+$/gu, "");
    if (/^-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$/.test(m)) {
      try { out.push({ value: D(m.replace(/,/g, "")), x: (w.x0 + w.x1) / 2, raw: m }); } catch { /* مش رقم */ }
      continue;
    }
    // كذا خانة اتقروا كلمة واحدة (21.6011.2030 = 21.60 و 11.2030): بنقسمها
    const parts = splitGlued(m);
    parts.forEach((p, i) => out.push({ value: D(p), x: w.x0 + ((w.x1 - w.x0) * (i + 0.5)) / parts.length, raw: p }));
  }
  return out;
}

/**
 * أرقام لازقة في بعض من غير مسافة: كل جزء رقم بعلامة عشرية وبعدها 2 أو 3 أرقام، أو تاريخ صلاحية شهر.سنة (11.2030).
 * بيرجع أجزاء كل التقسيمات الممكنة (من غير تكرار)، والتواريخ بتتشال. فاضي لو مفيش تقسيم صحيح.
 */
export function splitGlued(t: string): string[] {
  if (!/^[\d.]+$/.test(t) || (t.match(/\./g) ?? []).length < 2 || t.length > 40) return [];
  const amount = /^\d{1,6}\.\d{2,3}$/, date = /^(0[1-9]|1[0-2])\.20\d{2}$/;
  const found = new Set<string>();
  const walk = (rest: string, acc: string[], depth: number): void => {
    if (depth > 8 || found.size > 20) return;
    if (!rest) { acc.forEach(a => found.add(a)); return; }
    for (let len = Math.min(rest.length, 12); len >= 4; len--) {
      const head = rest.slice(0, len);
      if (date.test(head)) walk(rest.slice(len), acc, depth + 1);
      if (amount.test(head)) walk(rest.slice(len), [...acc, head], depth + 1);
    }
  };
  walk(t, [], 0);
  return [...found];
}

/** بيضيف الكلمات الجديدة بس: كلمة بتغطي نفس مكان كلمة موجودة (أكتر من نصها) بتتساب. */
export function mergeWords(base: readonly OcrWord[], extra: readonly OcrWord[]): OcrWord[] {
  const area = (w: OcrWord) => Math.max(0, w.x1 - w.x0) * Math.max(0, w.y1 - w.y0);
  const overlap = (a: OcrWord, b: OcrWord) => {
    const x = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)), y = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
    return (x * y) / Math.max(1, Math.min(area(a), area(b)));
  };
  return [...base, ...extra.filter(e => e.text.trim() && /\d/.test(e.text) && !base.some(b => overlap(b, e) > 0.5))];
}

/**
 * بيجمّع كلمات الصفحة في صفوف (مش حسب تقسيم Tesseract)، عشان جداول الفواتير:
 * كل كلمة بتتوصل بأقرب كلمة على يمينها لو متداخلين رأسياً (نص ارتفاعهم على الأقل)، والصف = الكلمات المتوصلة.
 * كده الصف بيمشي مع ميل الورقة أو انحناءها (صورة موبايل بزاوية)، مش خط أفقي ثابت.
 */
export function wordsToRows(words: readonly OcrWord[]): OcrLine[] {
  const ws = words.filter(w => w.text.trim()).map(w => ({ w, cy: (w.y0 + w.y1) / 2, h: Math.max(1, w.y1 - w.y0) }));
  if (ws.length === 0) return [];
  const hs = ws.map(x => x.h).sort((a, b) => a - b);
  const mh = hs[Math.floor(hs.length / 2)];
  const parent = ws.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const order = ws.map((_, i) => i).sort((a, b) => ws[a].w.x0 - ws[b].w.x0);
  for (const i of order) {
    const a = ws[i];
    let best = -1, bestGap = Infinity;
    for (const j of order) {
      if (j === i) continue;
      const b = ws[j];
      const gap = b.w.x0 - a.w.x1;
      if (gap < -0.3 * mh || gap > 15 * mh || b.w.x0 <= a.w.x0) continue;
      const overlap = Math.min(a.w.y1, b.w.y1) - Math.max(a.w.y0, b.w.y0);
      // كلمة طويلة جداً (زي خط فاضل من الجدول) ما تربطش صفين ببعض
      if (overlap < 0.6 * Math.min(a.h, b.h) || Math.abs(a.cy - b.cy) > 0.45 * mh || Math.max(a.h, b.h) > 3 * mh) continue;
      const score = gap + 4 * Math.abs(a.cy - b.cy);
      if (score < bestGap) { bestGap = score; best = j; }
    }
    if (best >= 0) parent[find(i)] = find(best);
  }
  const groups = new Map<number, typeof ws>();
  ws.forEach((x, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)!).push(x); });
  const rows = [...groups.values()].map(items => ({ cy: items.reduce((t, i) => t + i.cy, 0) / items.length, items }));
  rows.sort((a, b) => a.cy - b.cy);
  // جوه الصف: من اليمين للشمال (عربي)؛ الأرقام بتتقرا كل واحد لوحده فالترتيب ما بيفرقش في المطابقة
  return rows.map(r => {
    const sorted = r.items.map(i => i.w).sort((a, b) => b.x0 - a.x0);
    return { text: sorted.map(w => w.text).join(" "), words: sorted };
  });
}

const normName = (s: string) => latinDigits(s).toLowerCase()
  .replace(/[\u064B-\u0652\u0640]/g, "").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه")
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const tokens = (s: string) => new Set(normName(s).split(" ").filter(w => w.length >= 2 && !/^\d+$/.test(w)));

/** نسبة كلمات الاسم (من غير الأرقام) اللي ظهرت في السطر. */
function nameScore(name: string, text: string): number {
  const a = tokens(name), b = tokens(text);
  if (a.size === 0 || b.size === 0) return 0;
  let n = 0;
  for (const w of a) if (b.has(w) || [...b].some(x => x.length >= 4 && (x.includes(w) || w.includes(x)))) n++;
  return n / a.size;
}

const near = (a: Decimal, b: Decimal.Value, tol: Decimal.Value = 0.011) => a.minus(b).abs().lte(tol);

// ===================== الفاتورة نفسها =====================

export interface InvoiceCandidate { invoice: ReceivedInvoice; score: number; reasons: string[] }

/** الفواتير الإلكترونية الأقرب للصورة: رقم الفاتورة، والإجمالي، والتاريخ، واسم المورد. */
export function rankInvoices(ocrText: string, invoices: readonly ReceivedInvoice[]): InvoiceCandidate[] {
  const text = latinDigits(ocrText);
  const digits = text.replace(/[^\d]/g, " ");
  const nums = new Set((text.match(/\d[\d,]*\.?\d*/g) ?? []).map(x => x.replace(/,/g, "")).filter(Boolean).map(x => { try { return D(x).toFixed(2); } catch { return ""; } }));
  const nameText = normName(ocrText);
  return invoices.map(inv => {
    let score = 0;
    const reasons: string[] = [];
    const id = inv.internalId.replace(/[^\d]/g, "");
    // رقم الفاتورة (آخر 6 أرقام على الأقل، عشان الـOCR ممكن يقطع البادئة)
    if (id.length >= 5 && (digits.includes(id) || (id.length > 8 && digits.includes(id.slice(-8))))) { score += 10; reasons.push("رقم الفاتورة"); }
    if (nums.has(D(inv.total || "0").toFixed(2))) { score += 4; reasons.push("الإجمالي"); }
    const d = inv.dateTimeIssued.slice(0, 10);
    if (d) {
      const [y, m, dd] = d.split("-");
      if ([`${dd}/${m}/${y}`, `${dd}-${m}-${y}`, `${y}-${m}-${dd}`, `${y}/${m}/${dd}`, `${+dd}/${+m}/${y}`].some(f => text.includes(f))) { score += 2; reasons.push("التاريخ"); }
    }
    if (inv.issuerName && nameScore(inv.issuerName, nameText) >= 0.5) { score += 2; reasons.push("المورد"); }
    return { invoice: inv, score, reasons };
  }).filter(c => c.score > 0).sort((a, b) => b.score - a.score);
}

// ===================== السطور وسعر الجمهور =====================

export type Confidence = "high" | "medium" | "low" | "none";

export interface LineMatch {
  line: ReceivedLine;
  index: number;
  /** سطر الصورة اللي اتطابق، أو null. */
  ocr: OcrLine | null;
  /** ليه اتطابق: سعر الشراء، الإجمالي، الكود، الاسم… */
  evidence: string[];
  /** سعر الجمهور المقترح، أو null لو ما اتلاقاش. */
  publicPrice: string | null;
  /** أرقام تانية ممكن تكون هي (لو الاقتراح غلط). */
  alternatives: string[];
  confidence: Confidence;
}

const MIN_RATIO = 1.0, MAX_RATIO = 2.5;

/**
 * لكل سطر في الفاتورة الإلكترونية: أحسن سطر في الصورة، وسعر الجمهور منه.
 *  - السطر بيتطابق بسعر الشراء (أقوى دليل)، وإجمالي السطر، والكود (الكود الداخلي أو الباركود)، والاسم، والكمية.
 *  - سعر الجمهور = رقم في نفس السطر أكبر من سعر الشراء وأقل من 2.5 ضعفه، ومش هو الإجمالي ولا الكمية.
 *  - لو فيه أكتر من رقم، بناخد اللي في نفس العمود اللي باقي السطور اتفقت عليه.
 */
export function matchLines(ocr: readonly OcrLine[], lines: readonly ReceivedLine[]): LineMatch[] {
  type Cand = { li: number; oi: number; score: number; evidence: string[] };
  const cands: Cand[] = [];
  const nums = ocr.map(numbersIn);
  const texts = ocr.map(o => latinDigits(o.text));
  lines.forEach((l, li) => {
    const cost = D(l.unitCostEgp || "0"), total = D(l.total || "0"), qty = D(l.quantity || "0");
    // الباركود (8 أرقام وأكتر) أو الكود الداخلي بتاع المورد (بيتطبع من غير الأصفار اللي قبله، 4 أرقام وأكتر)
    const codes = [l.itemCode.replace(/^0+/, ""), l.internalCode.replace(/^0+/, "")]
      .filter((c, i) => (i === 0 ? /^\d{8,}$/ : /^\d{4,}$/).test(c));
    ocr.forEach((o, oi) => {
      const n = nums[oi];
      let score = 0;
      const ev: string[] = [];
      if (cost.gt(0) && n.some(t => near(t.value, cost) || near(t.value, r2(cost)))) { score += 5; ev.push("سعر الشراء"); }
      if (total.gt(0) && n.some(t => near(t.value, total, 0.02))) { score += 3; ev.push("الإجمالي"); }
      if (codes.some(c => texts[oi].replace(/[^\d]/g, " ").split(/\s+/).some(t => t.replace(/^0+/, "") === c))) { score += 6; ev.push("الكود"); }
      const ns = nameScore(l.description, o.text);
      if (ns >= 0.5) { score += Math.round(ns * 4); ev.push("الاسم"); }
      if (qty.gt(0) && n.some(t => t.value.eq(qty))) { score += 1; ev.push("الكمية"); }
      if (score >= 5) cands.push({ li, oi, score, evidence: ev });
    });
  });

  // توزيع: كل سطر صورة لسطر واحد بس، الأقوى الأول
  cands.sort((a, b) => b.score - a.score);
  const byLine = new Map<number, Cand>();
  const usedOcr = new Set<number>();
  for (const c of cands) {
    if (byLine.has(c.li) || usedOcr.has(c.oi)) continue;
    byLine.set(c.li, c);
    usedOcr.add(c.oi);
  }

  // مرشحين سعر الجمهور لكل سطر اتطابق
  const priceCands = new Map<number, NumToken[]>();
  for (const [li, c] of byLine) {
    const l = lines[li];
    const cost = D(l.unitCostEgp || "0"), total = D(l.total || "0"), qty = D(l.quantity || "0");
    priceCands.set(li, nums[c.oi].filter(t =>
      cost.gt(0) && t.value.gt(cost.times(MIN_RATIO)) && t.value.lte(cost.times(MAX_RATIO)) &&
      !near(t.value, total, 0.02) && !t.value.eq(qty) && !near(t.value, cost)));
  }
  // العمود: مكان الرقم في السطور اللي فيها مرشح واحد بس
  const xs = [...priceCands.values()].filter(c => c.length === 1).map(c => c[0].x).sort((a, b) => a - b);
  const columnX = xs.length ? xs[Math.floor(xs.length / 2)] : null;

  const picks = lines.map((line, index) => {
    const c = byLine.get(index);
    if (!c) return { line, index, ocr: null, evidence: [] as string[], publicPrice: null as string | null, alternatives: [] as string[], confidence: "none" as Confidence, pc: [] as NumToken[], chosen: null as NumToken | null, strong: false };
    const pc = priceCands.get(index) ?? [];
    let chosen: NumToken | null = null;
    if (pc.length === 1) chosen = pc[0];
    else if (pc.length > 1) chosen = columnX === null ? pc[0] : [...pc].sort((a, b) => Math.abs(a.x - columnX) - Math.abs(b.x - columnX))[0];
    const strong = c.evidence.includes("سعر الشراء") || c.evidence.includes("الكود");
    const inColumn = chosen && columnX !== null ? Math.abs(chosen.x - columnX) < 60 : true;
    let confidence: Confidence = !chosen ? "low" : strong && pc.length === 1 && inColumn ? "high" : strong ? "medium" : "low";
    const evidence = [...c.evidence];
    const alternatives = pc.filter(t => t !== chosen).map(t => strip(t.value));
    let publicPrice = chosen ? strip(chosen.value) : null;

    return { line, index, ocr: ocr[c.oi], evidence, publicPrice, alternatives, confidence, pc, chosen, strong };
  });

  // مراجعة بالخصم المطبوع: سعر الجمهور × (1 − الخصم) = سعر الشراء. بنصدّقها بس لو سطرين تانيين على الأقل
  // في نفس الفاتورة بيأكدوها (بعض الموردين بيطبعوا خصم مش هو الفرق الفعلي، أو بيحسبوا الضريبة جواه).
  // لو مش مطابق في سطر، غالباً الرقم اتقرا غلط (148.20 اتقرا 140)، فبنقترح المحسوب من الخصم وبنقلل الثقة.
  const check = picks.map(r => {
    if (!r.ocr) return null;
    const cost = D(r.line.unitCostEgp || "0");
    const pcts = percentsIn(r.ocr);
    if (cost.lte(0) || pcts.length === 0) return null;
    const fits = (v: Decimal) => pcts.some(p => near(v.times(D(1).minus(p.div(100))), cost, cost.times(0.002).plus(0.02)));
    return { cost, pcts, fits, ok: !!r.chosen && fits(r.chosen.value) };
  });
  const confirmed = check.filter(c => c?.ok).length;
  return picks.map((r, i) => {
    const { pc, chosen, strong, ...m } = r;
    const k = check[i];
    if (!k) return m;
    if (k.ok) return { ...m, evidence: [...m.evidence, "الخصم"] };
    if (confirmed < 2) return m;
    const derived = k.pcts.map(p => r2(k.cost.div(D(1).minus(p.div(100))))).filter(v => v.gt(k.cost.times(MIN_RATIO)) && v.lte(k.cost.times(MAX_RATIO)));
    if (derived.length === 0) return m;
    const alt = pc.find(t => k.fits(t.value));
    const suggestion = alt ? strip(alt.value) : strip(derived[0]);
    const alternatives = [...m.alternatives];
    if (m.publicPrice && m.publicPrice !== suggestion && !alternatives.includes(m.publicPrice)) alternatives.unshift(m.publicPrice);
    const j = alternatives.indexOf(suggestion);
    if (j >= 0) alternatives.splice(j, 1);
    return { ...m, publicPrice: suggestion, alternatives, evidence: [...m.evidence, alt ? "الخصم" : "محسوب من الخصم"], confidence: (alt && strong ? "medium" : "low") as Confidence };
  });
}

/**
 * سعر البيع اللي بيتحفظ في الصنف (قبل الضريبة) من سعر الجمهور (شامل الضريبة):
 * لو على الصنف ضرايب بنسب (زي T1 14٪) بنقسم عليها؛ الأدوية المعفية بتفضل زي ما هي.
 */
export function sellingPriceFromPublic(publicPrice: Decimal.Value, taxes: readonly { rate: string }[]): string {
  const rate = taxes.reduce((t, x) => t.plus(D(x.rate || "0")), D(0));
  return strip(r2(D(publicPrice).div(D(1).plus(rate.div(100)))));
}
