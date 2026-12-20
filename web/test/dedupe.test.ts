// دمج الأصناف المتكررة (نفس نوع الكود والكود).
import { describe, expect, it } from "vitest";
import { dedupeItems, newItem } from "../src/core/catalog";
import { Defaults } from "../src/core/model";

describe("dedupeItems", () => {
  it("keeps one item per code, preferring the priced one, and merges details", () => {
    const a = newItem({ id: "a", name: "بنادول", itemType: "GS1", itemCode: "6221000000017", unitPrice: "0", taxes: [], supplierCodes: "GS1:6221000000017", lastCost: "30", lastCostDate: "2026-03-01" });
    const b = newItem({ id: "b", name: "بنادول ادفانس", itemType: "GS1", itemCode: "6221000000017 ", unitPrice: "50", taxes: [Defaults.vat14], voiceAliases: "بنادول احمر", lastCost: "35", lastCostDate: "2026-06-01" });
    const c = newItem({ id: "c", name: "", itemType: "gs1", itemCode: "6221000000017", unitPrice: "0", taxes: [], voiceAliases: "بنادول, بنادول احمر", supplierCodes: "EGS:EG-200-9" });
    const single = newItem({ id: "s", name: "فريد", itemType: "GS1", itemCode: "6221000000024" });
    const noCode = newItem({ id: "n1", name: "x", itemCode: "" });
    const noCode2 = newItem({ id: "n2", name: "y", itemCode: "" });

    const r = dedupeItems([a, b, c, single, noCode, noCode2]);
    expect(r.remove.sort()).toEqual(["a", "c"]);
    expect(r.keep).toHaveLength(1);
    const k = r.keep[0];
    expect(k.id).toBe("b");
    expect(k.unitPrice).toBe("50");
    expect(k.taxes).toEqual([Defaults.vat14]);
    expect(k.voiceAliases.split("، ").sort()).toEqual(["بنادول", "بنادول احمر"]);
    expect(k.supplierCodes.split(",").sort()).toEqual(["EGS:EG-200-9", "GS1:6221000000017"]);
    expect(k.lastCost).toBe("35");
    expect(r.priceConflicts).toEqual([]);
  });

  it("fills a missing price and taxes from a copy, and reports different prices", () => {
    const a = newItem({ id: "a", name: "كريم", itemType: "EGS", itemCode: "EG-1-1", unitPrice: "0", taxes: [] });
    const b = newItem({ id: "b", name: "كريم", itemType: "EGS", itemCode: "EG-1-1", unitPrice: "20", taxes: [] });
    const c = newItem({ id: "c", name: "كريم", itemType: "EGS", itemCode: "EG-1-1", unitPrice: "25", taxes: [Defaults.vat14] });
    const r = dedupeItems([a, b, c]);
    expect(r.keep[0].id).toBe("c"); // ليه سعر وعليه ضريبة
    expect(r.keep[0].unitPrice).toBe("25");
    expect(r.priceConflicts).toEqual([{ code: "EGS:EG-1-1", prices: ["20", "25"], kept: "25" }]);
  });

  it("keeps the oldest when copies are equal, and does nothing without duplicates", () => {
    const a = newItem({ id: "a", name: "x", itemType: "GS1", itemCode: "1", unitPrice: "0", taxes: [] });
    const b = newItem({ id: "b", name: "x", itemType: "GS1", itemCode: "1", unitPrice: "0", taxes: [] });
    expect(dedupeItems([a, b]).keep[0].id).toBe("a");
    expect(dedupeItems([a])).toEqual({ keep: [], remove: [], priceConflicts: [] });
  });
});
