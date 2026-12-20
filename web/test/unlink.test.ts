import { describe, expect, it } from "vitest";
import { combineItems, newItem } from "../src/core/catalog";
import { findItem, mergeIntoCatalog, unlinkSupplierCode, type ReceivedInvoice } from "../src/core/portal";

const RIN = "123456789";
const inv = (date: string, lines: Partial<ReceivedInvoice["lines"][number]>[]): ReceivedInvoice => ({
  uuid: date, internalId: "1", documentType: "i", issuerId: "999", issuerName: "مورد", dateTimeIssued: date, dateTimeReceived: date,
  total: "0", status: "Valid", hasLines: true, fetchedAtUtc: date,
  lines: lines.map(l => ({ description: "", itemType: "EGS", itemCode: "", internalCode: "", unitType: "EA", quantity: "1", unitCostEgp: "0", total: "0", ...l })),
});

describe("فك ربط كود مورد", () => {
  const key = "EGS:EG-999-DEV";
  const invoices = [
    inv("2026-12-01T10:00:00Z", [{ description: "DEVAROL S AMP old", itemCode: "EG-999-DEV", unitCostEgp: "10", internalCode: "D1" }]),
    inv("2026-12-10T10:00:00Z", [{ description: "DEVAROL S AMP. 200 K 1 2 ML", itemCode: "EG-999-DEV", unitCostEgp: "12.5", internalCode: "D1" }]),
  ];
  const own = newItem({ name: "DEVAROL-S 2CC 1 AMP", itemType: "GS1", itemCode: "6221050010809", unitPrice: "30" });
  const supplier = newItem({ name: "DEVAROL S AMP. 200 K 1 2 ML", itemCode: "", supplierCodes: key });
  const linked = combineItems(own, [supplier], true);

  it("بيشيل الكود والاسم من الصنف ويرجّع صنف المورد من غير كود", () => {
    expect(linked.supplierCodes).toBe(key);
    expect(linked.voiceAliases).toContain("DEVAROL S AMP. 200 K 1 2 ML");
    const r = unlinkSupplierCode(linked, key, invoices)!;
    expect(r.item.supplierCodes).toBe("");
    expect(r.item.voiceAliases).toBe("");
    expect(r.item.itemCode).toBe("6221050010809");
    expect(r.item.unitPrice).toBe("30");
    expect(r.restored).toMatchObject({ name: "DEVAROL S AMP. 200 K 1 2 ML", itemType: "EGS", itemCode: "", internalCode: "D1", supplierCodes: key, lastCost: "12.5", unitPrice: "0" });
  });

  it("فواتير المورد بعد كده بتتربط بالصنف الراجع مش بالقديم", () => {
    const r = unlinkSupplierCode(linked, key, invoices)!;
    const items = [r.item, r.restored];
    expect(findItem(items, "EGS", "EG-999-DEV")?.id).toBe(r.restored.id);
    mergeIntoCatalog(items, [inv("2026-12-15T10:00:00Z", [{ description: "DEVAROL S AMP. 200 K 1 2 ML", itemCode: "EG-999-DEV", unitCostEgp: "13" }])], RIN);
    expect(items).toHaveLength(2);
    expect(items.find(i => i.id === r.restored.id)!.lastCost).toBe("13");
    expect(items.find(i => i.id === r.item.id)!.supplierCodes).toBe("");
  });

  it("كود مش مربوط بالصنف: null", () => {
    expect(unlinkSupplierCode(linked, "EGS:EG-999-OTHER", invoices)).toBeNull();
  });

  it("من غير فواتير: الاسم هو الكود، وباركود المورد بيفضل كود الصنف الراجع", () => {
    const item = { ...own, supplierCodes: "GS1:6221000000001" };
    const r = unlinkSupplierCode(item, "GS1:6221000000001", [])!;
    expect(r.restored).toMatchObject({ name: "6221000000001", itemType: "GS1", itemCode: "6221000000001" });
  });
});
