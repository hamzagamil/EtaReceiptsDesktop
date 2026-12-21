// التوليد يحترم الرصيد، ثم يستخدم نفس بناء الإيصال والإرسال العادي.
import { describe, expect, it } from "vitest";
import { defaultSettings, newItem, toLine } from "../src/core/catalog";
import { issueReceipt } from "../src/core/book";
import { splitIntoFiles } from "../src/core/packager";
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
    expect(Object.keys(p).sort()).toEqual(["buyerName", "createdAt", "day", "id", "lines", "practice", "totalAmount"]);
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

  it("generates varied Arabic names and sends them inside normal receipt documents", async () => {
    const item = stock[0].item;
    const made = generatePractice([{ item, remaining: D(100) }], { ...cfg, perDay: 20, maxQty: 1 }, "2026-12-21", now, seededRandom("buyers"), ids);
    expect(new Set(made.map(p => p.buyerName)).size).toBeGreaterThan(1);
    let settings = { ...defaultSettings(), rin: "123456789", companyTradeName: "صيدلية", branchCode: "0", activityCode: "4773",
      deviceSerialNumber: "DEVICE-1", governate: "القاهرة", regionCity: "مدينة نصر", street: "شارع", buildingNumber: "1", receiptPrefix: "R-", chainPreviousUuid: true };
    let previous: string | null = null;
    const records = [];
    for (const p of made) {
      expect(p.buyerName).toMatch(/^[\u0600-\u06ff ]+$/);
      const result = await issueReceipt(settings, previous, () => false,
        p.lines.map(l => toLine(item, D(l.quantity), 0, settings.rin, D(l.unitPrice))),
        { type: "P", name: p.buyerName }, "C", now);
      const doc = JSON.parse(result.record.documentJson);
      expect(doc.buyer.name).toBe(p.buyerName);
      expect(doc.header.previousUUID).toBe(previous ?? "");
      expect(doc.practice).toBeUndefined();
      previous = result.record.uuid;
      settings = result.settings;
      records.push(result.record);
    }
    const files = splitIntoFiles(records);
    expect(JSON.parse(files[0].json).receipts.map((r: { buyer: { name: string } }) => r.buyer.name)).toEqual(made.map(p => p.buyerName));
  });

  it("knows Cairo's date", () => {
    expect(cairoNow(new Date("2026-12-20T23:30:00Z"))).toEqual({ day: "2026-12-21", hour: 1 });
  });
});
