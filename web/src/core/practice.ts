// توليد سطور وأسماء للإيصالات من أصناف الفواتير المستلمة.
// الـWorker بيصدر الناتج من نفس مسار إيصال جديد، وبيحفظ مرجع الإصدار هنا.
import type { CatalogItem } from "./catalog";
import type { TaxRule } from "./model";
import { calculate } from "./eta";
import { D, strip, Decimal } from "./money";

export interface PracticeConfig {
  /** بيتعملوا لوحدهم كل يوم الصبح (بتوقيت القاهرة). */
  enabled: boolean;
  perDay: number;
  maxLines: number;
  maxQty: number;
}

export const defaultPracticeConfig: PracticeConfig = { enabled: false, perDay: 10, maxLines: 3, maxQty: 2 };

export function cleanPracticeConfig(v: Partial<PracticeConfig>): PracticeConfig {
  const n = (x: unknown, d: number, lo: number, hi: number) => { const k = Math.round(Number(x)); return Number.isFinite(k) ? Math.min(hi, Math.max(lo, k)) : d; };
  return {
    enabled: !!v.enabled,
    perDay: n(v.perDay, defaultPracticeConfig.perDay, 1, 200),
    maxLines: n(v.maxLines, defaultPracticeConfig.maxLines, 1, 20),
    maxQty: n(v.maxQty, defaultPracticeConfig.maxQty, 1, 50),
  };
}

export interface PracticeLine { itemId: string; name: string; itemCode: string; quantity: string; unitPrice: string; taxes: TaxRule[] }
export interface PracticeReceipt {
  id: string;
  /** اليوم بتوقيت القاهرة (2026-12-21). */
  day: string;
  createdAt: string;
  lines: PracticeLine[];
  totalAmount: string;
  /** علامة مصدر التوليد، وليست جزءاً من مستند الإيصال المرسل. */
  practice: true;
  buyerName?: string;
  issued?: { uuid: string; number: string; json: string };
  heldId?: string;
  /** مستند البيئة التجريبية للمصلحة (preprod)، لو اتعمل. */
  preprod?: import("./practiceEta").PreprodDoc;
}

export interface StockForPractice { item: CatalogItem; remaining: Decimal }

const firstNames = ["أحمد", "محمد", "محمود", "علي", "عمر", "يوسف", "حسن", "خالد", "منى", "فاطمة", "مريم", "سارة", "نور", "هبة", "دينا", "أسماء"];
const familyNames = ["عبد الله", "إبراهيم", "حسين", "مصطفى", "إسماعيل", "عبد الرحمن", "سليمان", "عثمان", "منصور", "سالم", "فؤاد", "كمال"];
export function randomArabicName(rand: () => number = Math.random): string {
  const pick = (names: string[]) => names[Math.floor(rand() * names.length)];
  return `${pick(firstNames)} ${pick(familyNames)} ${pick(familyNames)}`;
}

/** مولّد أرقام بـseed (نفس اليوم = نفس النتيجة في الاختبارات). */
export function seededRandom(seed: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) { h ^= seed.charCodeAt(i); h = Math.imul(h, 16777619); }
  return () => {
    h += 0x6d2b79f5;
    let t = h;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * بيعمل إيصالات تجريبية من الأصناف اللي ليها رصيد وسعر بيع. الكمية الكلية لأي صنف على مدار الإيصالات
 * ما بتعديش رصيده. لو الأصناف خلصت قبل العدد المطلوب، بيقف (ممكن يطلع أقل من perDay).
 */
export function generatePractice(stock: readonly StockForPractice[], cfg: PracticeConfig, day: string, now: Date,
  rand: () => number = seededRandom(day + now.toISOString()), newId: () => string = () => crypto.randomUUID()): PracticeReceipt[] {
  const left = new Map<string, Decimal>();
  const pool = stock.filter(s => s.remaining.gte(1) && D(s.item.unitPrice || "0").gt(0) && s.item.itemCode.trim());
  for (const s of pool) left.set(s.item.id, s.remaining.floor());
  const out: PracticeReceipt[] = [];
  for (let r = 0; r < cfg.perDay; r++) {
    const avail = pool.filter(s => left.get(s.item.id)!.gte(1));
    if (avail.length === 0) break;
    const count = 1 + Math.floor(rand() * Math.min(cfg.maxLines, avail.length));
    const chosen: StockForPractice[] = [];
    const bag = [...avail];
    while (chosen.length < count && bag.length) chosen.push(bag.splice(Math.floor(rand() * bag.length), 1)[0]);
    const lines: PracticeLine[] = chosen.map(s => {
      const max = Math.max(1, Math.min(cfg.maxQty, left.get(s.item.id)!.toNumber()));
      const q = 1 + Math.floor(rand() * max);
      left.set(s.item.id, left.get(s.item.id)!.minus(q));
      return { itemId: s.item.id, name: s.item.name, itemCode: s.item.itemCode, quantity: String(q), unitPrice: strip(s.item.unitPrice), taxes: s.item.taxes };
    });
    const total = calculate(lines.map(l => ({
      description: l.name, internalCode: l.itemId, itemType: "EGS", itemCode: l.itemCode, unitType: "EA",
      quantity: D(l.quantity), unitPrice: D(l.unitPrice), discountAmount: D(0), taxes: l.taxes,
    }))).totalAmount;
    out.push({ id: newId(), day, createdAt: now.toISOString(), lines, totalAmount: total.toFixed(2), practice: true, buyerName: randomArabicName(rand) });
  }
  return out;
}

/** تاريخ النهارده والساعة بتوقيت القاهرة. */
export function cairoNow(d = new Date()): { day: string; hour: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}
