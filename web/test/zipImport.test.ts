// رفع ZIP إيصالات: القراية والترتيب، وشكل أرقام الإيصالات التجريبية.
import { describe, expect, it } from "vitest";
import { strToU8, zipSync } from "fflate";
import { defaultSettings, toSeller, type AppSettings } from "../src/core/catalog";
import { buildReceipt, calculate, computeUuid } from "../src/core/eta";
import { parseJson, type JObj } from "../src/core/json";
import { D, ZERO } from "../src/core/money";
import { looksLikePracticeNumber } from "../src/core/practiceEta";
import { chainOrder, readReceiptsZip } from "../src/core/zipImport";

const s: AppSettings = {
  ...defaultSettings(), rin: "123456789", companyTradeName: "صيدلية", branchCode: "0", activityCode: "4773",
  deviceSerialNumber: "S1", governate: "القاهرة", regionCity: "مدينة نصر", street: "شارع", buildingNumber: "1",
};
const line = (price: string) => calculate([{ description: "Panadol", internalCode: "a", itemType: "GS1", itemCode: "6221000000017", unitType: "EA",
  quantity: D(1), unitPrice: D(price), discountAmount: ZERO, taxes: [] }]);

async function chain(n: number) {
  const out: { uuid: string; json: string; number: string }[] = [];
  let prev = "";
  for (let i = 1; i <= n; i++) {
    const number = `D-${String(i).padStart(6, "0")}`;
    const b = await buildReceipt(toSeller(s), { receiptNumber: number, dateTimeIssuedUtc: `2026-12-21T10:0${i}:00Z`, previousUuid: prev }, { type: "P" }, line(String(10 * i)));
    out.push({ uuid: b.uuid, json: b.json, number });
    prev = b.uuid;
  }
  return out;
}

describe("رفع ZIP إيصالات", () => {
  it("بيقرا ملفات الرفع جوه الـZIP بترتيب السلسلة، والمستند زي ما هو", async () => {
    const c = await chain(3);
    const zip = zipSync({
      "b.json": strToU8(`{"receipts":[${c[2].json},${c[0].json}],"signatures":[]}`),
      "a.json": strToU8(c[1].json),
      "readme.txt": strToU8("x"),
    });
    const r = readReceiptsZip(zip, "x.zip");
    expect(r.files).toBe(2);
    expect(r.problems).toEqual([]);
    expect(r.receipts.map(x => x.receiptNumber)).toEqual(["D-000001", "D-000002", "D-000003"]);
    expect(r.receipts[1].previousUuid).toBe(c[0].uuid);
    expect(r.receipts[2].totalAmount).toBe("30");
    for (const x of r.receipts) expect(await computeUuid(parseJson(x.documentJson) as JObj)).toBe(x.uuid);
  });

  it("ملف JSON لوحده، والمكرر بيتشال", async () => {
    const c = await chain(2);
    const r = readReceiptsZip(strToU8(`{"receipts":[${c[0].json},${c[1].json},${c[0].json}]}`), "f.json");
    expect(r.receipts).toHaveLength(2);
    expect(r.problems.some(p => p.includes("متكرر"))).toBe(true);
  });

  it("الترتيب من غير سلسلة: بالوقت", () => {
    const rec = (uuid: string, t: string, prev = "") => ({ uuid, previousUuid: prev, receiptNumber: uuid, dateTimeIssuedUtc: t, totalAmount: "0", lineCount: 0, summary: "", documentJson: "", exportedZip: "", exportedAtUtc: "" });
    expect(chainOrder([rec("b", "2"), rec("a", "1"), rec("c", "0", "a")]).map(r => r.uuid)).toEqual(["a", "c", "b"]);
  });

  it("أرقام الإيصالات التجريبية بتتعرف", () => {
    expect(looksLikePracticeNumber("20261221-1530-4821")).toBe(true);
    expect(looksLikePracticeNumber("PRAC-20261221-1530-48211")).toBe(true);
    expect(looksLikePracticeNumber("D-000001")).toBe(false);
    expect(looksLikePracticeNumber("000001")).toBe(false);
  });
});
