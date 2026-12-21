// ملف البيئة التجريبية للمصلحة: صيغة مستند حقيقية، بس ببيانات وأرقام وسلسلة لوحدهم.
import { describe, expect, it } from "vitest";
import { defaultSettings, newItem, type AppSettings } from "../src/core/catalog";
import { computeUuid } from "../src/core/eta";
import { parseJson, type JObj } from "../src/core/json";
import { Defaults } from "../src/core/model";
import { buildPreprod, defaultPreprodProfile, preprodFile, preprodNumber, preprodProblems } from "../src/core/practiceEta";
import type { PracticeReceipt } from "../src/core/practice";

const prod: AppSettings = {
  ...defaultSettings(), rin: "123456789", companyTradeName: "صيدلية", branchCode: "0", activityCode: "4773",
  deviceSerialNumber: "REAL-1", governate: "القاهرة", regionCity: "مدينة نصر", street: "شارع", buildingNumber: "1", receiptPrefix: "D-",
};
const items = new Map([
  ["a", newItem({ id: "a", name: "Panadol", itemType: "GS1", itemCode: "6221000000017", unitPrice: "48", taxes: [] })],
  ["b", newItem({ id: "b", name: "Cream", itemType: "GS1", itemCode: "6223001234567", unitPrice: "100", taxes: [Defaults.vat14] })],
]);
const pr = (id: string, lines: [string, string, string][]): PracticeReceipt => ({
  id, day: "2026-12-21", createdAt: "2026-12-21T10:00:00Z", totalAmount: "0", practice: true,
  lines: lines.map(([itemId, quantity, unitPrice]) => ({ itemId, name: items.get(itemId)!.name, itemCode: items.get(itemId)!.itemCode, quantity, unitPrice, taxes: items.get(itemId)!.taxes })),
});

describe("ملف البيئة التجريبية (preprod)", () => {
  it("نفس بيانات البائع والسيريال ينفعوا، بس البادئة لازم تختلف عن الحقيقية", () => {
    const p = defaultPreprodProfile(prod);
    expect(p.deviceSerialNumber).toBe("REAL-1");
    expect(p.receiptPrefix).toBe("");
    expect(preprodProblems(p, prod)).toEqual([]);                       // من غير بادئة ينفع
    expect(preprodProblems(p, { ...prod, receiptPrefix: "" }).some(x => x.includes("بادئة"))).toBe(true);
    expect(preprodProblems({ ...p, receiptPrefix: "D-" }, prod).some(x => x.includes("بادئة"))).toBe(true);
    expect(preprodProblems({ ...p, deviceSerialNumber: "" }, prod).some(x => x.includes("سيريال"))).toBe(true);
  });

  it("مستندات بأرقام وسلسلة البيئة التجريبية، والـUUID مظبوط", async () => {
    const p = { ...defaultPreprodProfile(prod), deviceSerialNumber: "PRE-1", receiptPrefix: "PRAC-" };
    const now = new Date("2026-12-21T12:00:00Z");
    const { built, profile } = await buildPreprod(p, [pr("x", [["a", "2", "48"]]), pr("y", [["b", "1", "100"]])], items, now);
    // 12:00Z = 14:00 بتوقيت القاهرة؛ الإيصالين قبلها بثواني (13:59)
    expect(built.map(b => b.doc.number).every(n => /^PRAC-20261221-1359-\d{4}$/.test(n))).toBe(true);
    expect(new Set(built.map(b => b.doc.number)).size).toBe(2);
    expect(profile.lastUuid).toBe(built[1].doc.uuid);
    const docs = built.map(b => parseJson(b.doc.json) as JObj);
    const h = (d: JObj) => d.get("header") as JObj;
    expect(String((h(docs[1]).get("previousUUID") as { value: string }).value)).toBe(built[0].doc.uuid);
    for (let i = 0; i < docs.length; i++) expect(await computeUuid(docs[i])).toBe(built[i].doc.uuid);
    expect(built[0].doc.json).toContain('"deviceSerialNumber":"PRE-1"');
    expect(built[0].doc.json).not.toContain("REAL-1");
    expect(built.every(b => Date.parse(b.doc.issued) < now.getTime())).toBe(true);
    expect(built[1].doc.json).toContain('"totalAmount":114');
    const file = JSON.parse(preprodFile(built.map(b => b.doc)));
    expect(file.receipts).toHaveLength(2);
    expect(file.signatures).toEqual([]);
    const bare = await buildPreprod({ ...p, receiptPrefix: "" }, [pr("z", [["a", "1", "48"]])], items, now);
    expect(bare.built[0].doc.number).toMatch(/^20261221-1359-\d{4}$/);
  });

  it("الرقم العشوائي ما بيتكررش", () => {
    const at = new Date("2026-12-21T12:00:00Z");
    const taken = new Set(["20261221-1400-0000"]);
    let k = 0;
    const rand = () => [0, 0, 0.5][k++] ?? 0.7;                          // أول رقمين مكررين
    expect(preprodNumber("", at, taken, rand)).toBe("20261221-1400-5000");
    expect(taken.has("20261221-1400-5000")).toBe(true);
    // كل الأربع أرقام اتاخدوا (أو الحظ وحش): الرقم بيكبر
    expect(preprodNumber("", at, taken, () => 0)).toBe("20261221-1400-00000");
  });
});
