// تحويل ملفات تطبيق الديسكتوب. test/fixtures/desktop اتكتبت بالـDataStore والـReceiptBook بتوع الـC# نفسهم (بيانات تجريبية).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { desktopItems, desktopReceipts, desktopReceived, desktopSettings, detectDesktopFile, chunks } from "../src/core/desktop";
import { computeUuid } from "../src/core/eta";
import { JObj, parseJson } from "../src/core/json";
import { checkChain } from "../src/core/book";

const file = (n: string) => readFileSync(new URL(`./fixtures/desktop/${n}.json`, import.meta.url), "utf8");

describe("desktop import", () => {
  it("detects each file from its content", () => {
    expect(detectDesktopFile(file("settings"))).toBe("settings");
    expect(detectDesktopFile(file("items"))).toBe("items");
    expect(detectDesktopFile(file("receipts"))).toBe("receipts");
    expect(detectDesktopFile(file("received"))).toBe("received");
    expect(detectDesktopFile("[]")).toBeNull();
    expect(detectDesktopFile("not json")).toBeNull();
  });

  it("converts settings", () => {
    const s = desktopSettings(file("settings"));
    expect(s.rin).toBe("123456789");
    expect(s.companyTradeName).toBe('صيدلية "تجريبية"');
    expect(s.nextReceiptNumber).toBe(44);
    expect(s.firstPreviousUuid).toBe("a".repeat(64));
    expect(s.chainPreviousUuid).toBe(true);
    expect(s.lastReceivedSyncUtc).toBe("2026-12-20T16:44:34Z");
    expect(Object.keys(s)).not.toContain("voiceModel");
  });

  it("keeps exact decimals and taxes on items", () => {
    const items = desktopItems(file("items"));
    expect(items.map(i => i.id)).toEqual(["aa000001", "aa000002", "aa000003"]);
    expect(items[0]).toMatchObject({ unitPrice: "50.125", lastCost: "38.4", supplierCodes: "GS1:6221000000017", unitType: "BOX" });
    expect(items[0].taxes).toEqual([{ taxType: "T1", subType: "V009", rate: "14" }]);
    expect(items[1].taxes).toEqual([{ taxType: "T1", subType: "V009", rate: "14" }, { taxType: "T4", subType: "W010", rate: "0.5" }]);
    expect(items[1].voiceAliases).toBe("كريم ترطيب");
    expect(items[2]).toMatchObject({ unitPrice: "0", lastCost: "131.858", taxes: [] });
  });

  it("keeps receipts in order with their ZIP state, and every UUID matches its document", async () => {
    const r = desktopReceipts(file("receipts"));
    expect(r.map(x => x.receiptNumber)).toEqual(["D-000041", "D-000042", "D-000043"]);
    expect(r[0].previousUuid).toBe("a".repeat(64));
    expect(r[1].previousUuid).toBe(r[0].uuid);
    expect(r[0].exportedZip).toBe("eta-receipts-20261218-110000-01.zip");
    expect(r[1].exportedZip).toBe("");
    expect(r[0].totalAmount).toMatch(/^\d+\.\d{2}$/);
    for (const x of r) expect(await computeUuid(parseJson(x.documentJson) as JObj)).toBe(x.uuid);
    expect(await checkChain(r)).toEqual([]);
  });

  it("converts received invoices with their lines", () => {
    const inv = desktopReceived(file("received"));
    expect(inv.length).toBe(2);
    expect(inv[0]).toMatchObject({ uuid: "D8J4TEST", total: "1471.8564", status: "Valid", hasLines: true });
    expect(inv[0].lines[0]).toMatchObject({ itemCode: "6221000000017", quantity: "10", unitCostEgp: "38.4", total: "437.76" });
    expect(inv[1]).toMatchObject({ uuid: "NOLINES1", hasLines: false, lines: [] });
  });

  it("chunks", () => {
    expect(chunks([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});
