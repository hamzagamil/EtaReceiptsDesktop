// الإيصالات التجريبية: من الأصناف اللي ليها رصيد وسعر بس، ومن غير ما تعدّي الرصيد، ومن غير أي بيانات إيصال حقيقي.
import { describe, expect, it } from "vitest";
import { newItem } from "../src/core/catalog";
import { Defaults } from "../src/core/model";
import { D } from "../src/core/money";
import { cairoNow, cleanPracticeConfig, generatePractice, seededRandom } from "../src/core/practice";

const stock = [
  { item: newItem({ id: "a", name: "بنادول", itemType: "GS1", itemCode: "6221000000017", unitPrice: "48", taxes: [] }), remaining: D(3) },
  { item: newItem({ id: "b", name: "كريم", itemType: "GS1", itemCode: "6223001234567", unitPrice: "100", taxes: [Defaults.vat14] }), remaining: D(1) },
  { item: newItem({ id: "c", name: "من غير سعر", itemType: "GS1", itemCode: "6221000000024", unitPrice: "0" }), remaining: D(50) },
  { item: newItem({ id: "d", name: "خلص", itemType: "GS1", itemCode: "6221000000031", unitPrice: "10" }), remaining: D(0) },
  { item: newItem({ id: "e", name: "كسر", itemType: "GS1", itemCode: "6221000000048", unitPrice: "10" }), remaining: D("0.5") },
];
const cfg = cleanPracticeConfig({ enabled: true, perDay: 50, maxLines: 3, maxQty: 5 });
const now = new Date("2026-12-21T06:00:00Z");
let n = 0;
const ids = () => `p${++n}`;

describe("practice receipts", () => {
  it("only uses items with stock and a selling price, and never exceeds stock", () => {
    const r = generatePractice(stock, cfg, "2026-12-21", now, seededRandom("x"), ids);
    const used = new Map<string, number>();
    for (const p of r) for (const l of p.lines) used.set(l.itemId, (used.get(l.itemId) ?? 0) + Number(l.quantity));
    expect([...used.keys()].sort()).toEqual(["a", "b"]);
    expect(used.get("a")).toBe(3);
    expect(used.get("b")).toBe(1);
    // 4 وحدات بس متاحة، فأقل من 50 إيصال
    expect(r.length).toBeLessThanOrEqual(4);
  });

  it("has no receipt number, UUID or chain, and is marked practice", () => {
    const [p] = generatePractice(stock, { ...cfg, perDay: 1 }, "2026-12-21", now, seededRandom("y"), ids);
    expect(p.practice).toBe(true);
    expect(Object.keys(p).sort()).toEqual(["createdAt", "day", "id", "lines", "practice", "totalAmount"]);
    expect(JSON.stringify(p)).not.toMatch(/uuid|receiptNumber|previous|serial/i);
  });

  it("totals include VAT like a real calculation", () => {
    const only = [stock[1]];
    const [p] = generatePractice(only, { ...cfg, perDay: 1 }, "2026-12-21", now, seededRandom("z"), ids);
    expect(p.totalAmount).toBe("114.00");
  });

  it("is deterministic for the same seed, and clamps config", () => {
    const a = generatePractice(stock, cfg, "d", now, seededRandom("s"), () => "id").map(p => p.lines);
    const b = generatePractice(stock, cfg, "d", now, seededRandom("s"), () => "id").map(p => p.lines);
    expect(a).toEqual(b);
    expect(cleanPracticeConfig({ perDay: 9999, maxLines: 0, maxQty: -3 })).toEqual({ enabled: false, perDay: 200, maxLines: 1, maxQty: 1 });
  });

  it("returns nothing without usable stock", () => {
    expect(generatePractice([stock[2], stock[3]], cfg, "d", now)).toEqual([]);
  });

  it("knows Cairo's date", () => {
    expect(cairoNow(new Date("2026-12-20T23:30:00Z"))).toEqual({ day: "2026-12-21", hour: 1 });
  });
});
