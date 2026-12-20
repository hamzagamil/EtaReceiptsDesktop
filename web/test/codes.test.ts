// أكواد الموردين: الصنف اللي جه من فاتورة شراء بكود EGS بتاع المورد ما ينفعش البائع يبيع بيه.
import { describe, expect, it } from "vitest";
import { egsTail, fixForeignCodes, isOwnCode, itemProblems, newItem, ownCodeFor, type CatalogItem } from "../src/core/catalog";
import { mergeIntoCatalog, type ReceivedInvoice } from "../src/core/portal";

const RIN = "123456789";
const item = (p: Partial<CatalogItem>) => newItem({ unitType: "EA", taxes: [], unitPrice: "0", ...p });

describe("own codes", () => {
  it("knows the seller's codes from a supplier's", () => {
    expect(isOwnCode("EGS", `EG-${RIN}-1929`, RIN)).toBe(true);
    expect(isOwnCode("EGS", "EG-100270670-1929", RIN)).toBe(false);
    expect(isOwnCode("GS1", "6221025012345", RIN)).toBe(true);
    expect(egsTail("EG-100270670-1929")).toBe("1929");
  });
  it("finds the seller's approved code: same EGS tail, or a barcode", () => {
    const mine = item({ name: "ديفارول", itemType: "EGS", itemCode: `EG-${RIN}-1929` });
    expect(ownCodeFor("EGS", "EG-100270670-1929", "", RIN, [mine])?.item?.id).toBe(mine.id);
    // من غير الكود ده في أصنافه: ما بنخترعش كود
    expect(ownCodeFor("EGS", "EG-100270670-1929", "1929", RIN, [])).toBeNull();
    expect(ownCodeFor("EGS", "EG-100270670-6221025012345", "", RIN, [])).toEqual({ type: "GS1", code: "6221025012345", item: undefined });
    expect(ownCodeFor("EGS", "EG-100270670-77", "6221025012345", RIN, [])?.code).toBe("6221025012345");
  });
  it("explains a supplier's EGS code instead of only the format", () => {
    const p = itemProblems(item({ name: "DEVAROL", itemType: "EGS", itemCode: "EG-100270670-1929", unitPrice: "34" }), RIN);
    expect(p.join()).toContain("بتاع المورد");
  });
});

const inv = (lines: Partial<ReceivedInvoice["lines"][number]>[]): ReceivedInvoice => ({
  uuid: "U1", internalId: "1", documentType: "i", issuerId: "100270670", issuerName: "EPTC", dateTimeIssued: "2026-08-25T10:00:00Z",
  dateTimeReceived: "", total: "0", status: "Valid", hasLines: true, fetchedAtUtc: "",
  lines: lines.map(l => ({ description: "", itemType: "EGS", itemCode: "", internalCode: "", unitType: "EA", quantity: "1", unitCostEgp: "10", total: "10", ...l })),
});

describe("purchases never create items with a supplier's EGS code", () => {
  it("links to the seller's code, uses barcodes as GS1, and leaves the rest without a code", () => {
    const mine = item({ name: "ديفارول اس امبول", itemType: "EGS", itemCode: `EG-${RIN}-1929`, unitPrice: "34" });
    const items = [mine];
    const { added } = mergeIntoCatalog(items, [inv([
      { description: "DEVAROL S AMP. 200 K 1 2 ML", itemCode: "EG-100270670-1929" },
      { description: "AUGMENTIN SUSP", itemCode: "EG-100270670-6777", internalCode: "6221025012345" },
      { description: "TYMER SOLUT", itemCode: "EG-100270670-12155" },
    ])], RIN);
    expect(mine.supplierCodes).toContain("EGS:EG-100270670-1929");
    expect(added.map(a => [a.name, a.itemType, a.itemCode])).toEqual([
      ["AUGMENTIN SUSP", "GS1", "6221025012345"],
      ["TYMER SOLUT", "EGS", ""],
    ]);
    expect(added[1].supplierCodes).toBe("EGS:EG-100270670-12155");
    // الشراء الجاي من نفس المورد بيلاقي نفس الصنف بكود المورد
    expect(mergeIntoCatalog(items, [inv([{ description: "TYMER SOLUT", itemCode: "EG-100270670-12155" }])], RIN).added).toEqual([]);
  });
});

describe("fixForeignCodes", () => {
  it("merges, converts or clears items that carry a supplier's EGS code", () => {
    const mine = item({ name: "ديفارول", itemType: "EGS", itemCode: `EG-${RIN}-1929`, unitPrice: "34", taxes: [] });
    const dev = item({ name: "DEVAROL S AMP. 200 K 1 2 ML", itemType: "EGS", itemCode: "EG-100270670-1929", lastCost: "26.9", lastCostDate: "2026-08-25" });
    const aug = item({ name: "AUGMENTIN", itemType: "EGS", itemCode: "EG-100270670-6777", internalCode: "6221025012345" });
    const tym = item({ name: "TYMER", itemType: "EGS", itemCode: "EG-100270670-12155" });
    const ok = item({ name: "بنادول", itemType: "GS1", itemCode: "6221000000017" });
    const items = [mine, dev, aug, tym, ok];
    const fix = fixForeignCodes(items, RIN);
    expect(fix.merged.map(m => [m.from.id, m.into.id])).toEqual([[dev.id, mine.id]]);
    const merged = items.find(i => i.id === mine.id)!;
    expect(merged.itemCode).toBe(`EG-${RIN}-1929`);
    expect(merged.unitPrice).toBe("34");
    expect(merged.lastCost).toBe("26.9");
    expect(merged.voiceAliases).toContain("DEVAROL S AMP. 200 K 1 2 ML");
    expect(merged.supplierCodes).toContain("EGS:EG-100270670-1929");
    expect(items.find(i => i.id === aug.id)).toMatchObject({ itemType: "GS1", itemCode: "6221025012345" });
    expect(items.find(i => i.id === tym.id)).toMatchObject({ itemType: "EGS", itemCode: "", supplierCodes: "EGS:EG-100270670-12155" });
    expect(fix.needCode.map(i => i.id)).toEqual([tym.id]);
    expect(items.map(i => i.id)).toEqual([mine.id, aug.id, tym.id, ok.id]);
    // مرة تانية ما بتعملش حاجة
    expect(fixForeignCodes(items, RIN)).toEqual({ merged: [], changed: [], needCode: [] });
  });
  it("does nothing without the seller's RIN", () => {
    const items = [item({ itemType: "EGS", itemCode: "EG-100270670-1929" })];
    expect(fixForeignCodes(items, "").changed).toEqual([]);
  });
});
