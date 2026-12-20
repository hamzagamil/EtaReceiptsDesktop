// نفس اختبارات CoreTests.cs، وكمان مقارنة بإيصالات مرجعية اتعملت بكود الـC# (test/fixtures/golden-receipts.json).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { J, JArr, JNum, JObj, parseJson, writeJson } from "../src/core/json";
import { D } from "../src/core/money";
import { buildReceipt, calculate, computeUuid, etaUtc, hasOnlyLatinDigits, isUuid, receiptNumber, serialize } from "../src/core/eta";
import { defaultSettings, itemProblems, newItem, type AppSettings } from "../src/core/catalog";
import { checkChain, importReceipt, issueReceipt } from "../src/core/book";
import { buildZips, splitIntoFiles, defaultLimits, utf8Bytes } from "../src/core/packager";
import { Defaults, PaymentMethods, type LineInput, type ReceiptRecord, type SellerProfile } from "../src/core/model";

const seller: SellerProfile = {
  rin: "000000000", companyTradeName: "اسم تجاري تجريبي", branchCode: "0", activityCode: "0000", deviceSerialNumber: "TEST-POS-1",
  address: { governate: "القاهرة", regionCity: "التجمع الخامس", street: "شارع تجريبي", buildingNumber: "1" },
};

const line = (description: string, internalCode: string, itemCode: string, q: string, p: string, d: string): LineInput => ({
  description, internalCode, itemType: "EGS", itemCode, unitType: "EA", quantity: D(q), unitPrice: D(p), discountAmount: D(d), taxes: [Defaults.vat14],
});
const lines = () => [line("تيراميسو 170 جم", "TIRA-170", "EG-000000000-1", "3", "85", "0"), line("توصيل", "DLV", "EG-000000000-2", "1", "30", "5")];
const header = { receiptNumber: "R-1", dateTimeIssuedUtc: "2026-12-19T16:00:00Z", previousUuid: "" };

describe("core (من CoreTests.cs)", () => {
  it("serialization follows ETA rules", () => {
    const doc = J.obj(
      ["issuer", J.obj(["type", J.s("B")], ["id", J.s("113317713")])],
      ["totalAmount", new JNum("0.0")],
      ["taxableItems", J.a([J.obj(["taxType", J.s("T1")]), J.obj(["taxType", J.s("T2")])])]);
    expect(serialize(doc)).toBe('"ISSUER""TYPE""B""ID""113317713""TOTALAMOUNT""0.0"' +
      '"TAXABLEITEMS""TAXABLEITEMS""TAXTYPE""T1""TAXABLEITEMS""TAXTYPE""T2"');
  });

  it("totals", () => {
    const r = calculate(lines());
    expect(r.totalSales.toFixed(2)).toBe("285.00");
    expect(r.netAmount.toFixed(2)).toBe("280.00");
    expect(r.taxTotals.find(t => t[0] === "T1")![1].toFixed(2)).toBe("39.20");
    expect(r.totalAmount.toFixed(2)).toBe("319.20");
  });

  it("uuid is sha256 of serialized receipt with empty uuid", async () => {
    const built = await buildReceipt(seller, header, {}, calculate(lines()));
    expect(isUuid(built.uuid)).toBe(true);
    expect(built.serialized).toContain('"UUID"""');
    expect(await computeUuid(built.document)).toBe(built.uuid);
    const reparsed = parseJson(built.json) as JObj;
    expect(writeJson(reparsed)).toBe(built.json);
    expect(await computeUuid(reparsed)).toBe(built.uuid);
    expect(built.json).toContain('"quantity":3,');
    expect(built.json).toContain('"unitPrice":85,');
    expect(built.json).toContain('"rate":14}');
    expect(built.json).toContain('"floor":null');
    expect(built.json.endsWith('"contractor":{},"beneficiary":{}}')).toBe(true);
    expect(built.json).toContain('"totalAmount":319.2,');
  });

  it("serialized text shape", async () => {
    const built = await buildReceipt(seller, header, {}, calculate(lines()));
    expect(built.serialized.startsWith('"HEADER""DATETIMEISSUED""2026-12-19T16:00:00Z""RECEIPTNUMBER""R-1""UUID""""PREVIOUSUUID"""')).toBe(true);
    expect(built.serialized).toContain('"ITEMDATA""ITEMDATA""TAXABLEITEMS""TAXABLEITEMS""TAXTYPE""T1"');
    expect(built.serialized).toContain('"COMMERCIALDISCOUNTDATA""COMMERCIALDISCOUNTDATA""AMOUNT""5"');
    expect(built.serialized).toContain('"FLOOR""null"');
  });

  it("formats with latin digits", () => {
    expect(receiptNumber("D-", 42)).toBe("D-000042");
    expect(etaUtc(new Date("2026-12-19T18:00:00+02:00"))).toBe("2026-12-19T16:00:00Z");
    expect(hasOnlyLatinDigits("123")).toBe(true);
    expect(hasOnlyLatinDigits("١٢٣")).toBe(false);
  });

  it("EGS code must carry RIN", () => {
    expect(itemProblems(newItem({ name: "تيراميسو", itemType: "EGS", itemCode: "EG-123-1", unitPrice: "85" }), "123")).toEqual([]);
    expect(itemProblems(newItem({ name: "تيراميسو", itemType: "EGS", itemCode: "EG-123-1", unitPrice: "85" }), "999")).not.toEqual([]);
    expect(itemProblems(newItem({ name: "x", itemType: "GS1", itemCode: "12a" }))).not.toEqual([]);
  });
});

interface GoldenCase {
  seller: SellerProfile;
  header: { receiptNumber: string; dateTimeIssuedUtc: string; previousUuid: string; currency: string; referenceOldUuid: string | null };
  buyer: { type: string; id: string | null; name: string | null; mobileNumber: string | null; paymentNumber: string | null };
  lines: { description: string; internalCode: string; itemType: string; itemCode: string; unitType: string; quantity: string; unitPrice: string; discountAmount: string;
    taxes: { taxType: string; subType: string; rate: string }[] }[];
  paymentMethod: string;
  expected: { uuid: string; json: string; serialized: string };
}

describe("golden receipts from the C# builder", () => {
  const cases = JSON.parse(readFileSync(new URL("./fixtures/golden-receipts.json", import.meta.url), "utf8")) as GoldenCase[];

  it("has cases", () => expect(cases.length).toBeGreaterThanOrEqual(40));

  it.each(cases.map((c, i) => [i, c] as const))("case %i matches json, serialization and uuid", async (_, c) => {
    const ls: LineInput[] = c.lines.map(l => ({ ...l, quantity: D(l.quantity), unitPrice: D(l.unitPrice), discountAmount: D(l.discountAmount) }));
    const built = await buildReceipt(c.seller, c.header, c.buyer, calculate(ls), c.paymentMethod);
    expect(built.serialized).toBe(c.expected.serialized);
    expect(built.json).toBe(c.expected.json);
    expect(built.uuid).toBe(c.expected.uuid);
    expect(await computeUuid(parseJson(c.expected.json) as JObj)).toBe(c.expected.uuid);
  });
});

// ===================== الدفتر والتغليف (من BookAndPackagingTests) =====================

const oldLast = "a".repeat(64);

function settings(): AppSettings {
  return {
    ...defaultSettings(), rin: "123456789", companyTradeName: "Tira House", deviceSerialNumber: "TEST-SERIAL-1", branchCode: "0", activityCode: "1071",
    governate: "القاهرة", regionCity: "التجمع", street: "شارع 90", buildingNumber: "5", firstPreviousUuid: oldLast,
  };
}

const bookLine = (q = "1"): LineInput => ({ ...line("تيراميسو", "T1", "EG-123456789-1", q, "85", "0") });

async function issueMany(n: number, s = settings()) {
  const receipts: ReceiptRecord[] = [];
  for (let i = 0; i < n; i++) {
    const r = await issueReceipt(s, receipts.at(-1)?.uuid ?? null, num => receipts.some(x => x.receiptNumber === num),
      [bookLine(String(i % 3 + 1))], {}, PaymentMethods.Cash, new Date("2026-12-20T10:00:00Z"));
    receipts.push(r.record);
    s = r.settings;
  }
  return { receipts, settings: s };
}

describe("book and packaging", () => {
  it("chain starts from old device and continues", async () => {
    const { receipts, settings: s } = await issueMany(2);
    const [r1, r2] = receipts;
    expect(r1.previousUuid).toBe(oldLast);
    expect(r2.previousUuid).toBe(r1.uuid);
    expect(r1.receiptNumber).toBe("D-000001");
    expect(r2.receiptNumber).toBe("D-000002");
    expect(r1.documentJson).toContain('"deviceSerialNumber":"TEST-SERIAL-1"');
    expect(r1.documentJson).toContain(`"previousUUID":"${oldLast}"`);
    expect(s.nextReceiptNumber).toBe(3);
    expect(await checkChain(receipts)).toEqual([]);
  });

  it("chaining can be turned off and bad uuid is refused", async () => {
    await expect(issueMany(1, { ...settings(), firstPreviousUuid: "not-a-uuid" })).rejects.toThrow();
    expect((await issueMany(1, { ...settings(), firstPreviousUuid: "" })).receipts[0].previousUuid).toBe("");
    expect((await issueMany(1, { ...settings(), chainPreviousUuid: false })).receipts[0].previousUuid).toBe("");
  });

  it("refuses a used receipt number", async () => {
    await expect(issueReceipt(settings(), null, () => true, [bookLine()], {}, "C")).rejects.toThrow(/اتستخدم/);
  });

  it("splits within limits, keeps order, zips readable", async () => {
    const { receipts } = await issueMany(23);
    const limits = { ...defaultLimits, maxFilesPerZip: 2, maxReceiptsPerFile: 5 };
    const zips = buildZips(receipts, new Date(), limits);
    expect(zips.length).toBe(3); // 23 ÷ 5 = 5 ملفات ÷ 2 = 3 ZIP
    expect(zips.reduce((n, z) => n + z.receiptCount, 0)).toBe(23);
    expect(zips.flatMap(z => z.files).flatMap(f => f.receipts).map(r => r.uuid)).toEqual(receipts.map(r => r.uuid));
    const entries = unzipSync(zips[0].bytes);
    expect(Object.keys(entries)).toEqual(["submission-001.json", "submission-002.json"]);
    const root = parseJson(strFromU8(entries["submission-001.json"])) as JObj;
    const docs = (root.get("receipts") as JArr).items as JObj[];
    expect(docs.length).toBe(5);
    expect(await computeUuid(docs[0])).toBe(receipts[0].uuid);
  });

  it("respects file size limit", async () => {
    const { receipts } = await issueMany(10);
    const one = utf8Bytes(receipts[0].documentJson);
    const limits = { ...defaultLimits, maxFileBytes: one * 3 + 100 };
    const files = splitIntoFiles(receipts, limits);
    expect(files.every(f => f.bytes <= limits.maxFileBytes)).toBe(true);
    expect(files.reduce((n, f) => n + f.receipts.length, 0)).toBe(10);
    expect(files.length).toBeGreaterThanOrEqual(4);
  });

  it("imports a portal receipt and verifies its uuid", async () => {
    const { receipts } = await issueMany(1);
    const outer = JSON.stringify({ rawDocument: receipts[0].documentJson, receipt: { status: "Valid" }, submissionChannel: "ERP" });
    const res = await importReceipt(defaultSettings(), outer);
    expect(res.uuidVerified).toBe(true);
    expect(res.uuid).toBe(receipts[0].uuid);
    expect(res.settings.rin).toBe("123456789");
    expect(res.settings.firstPreviousUuid).toBe(receipts[0].uuid);
    expect(res.status).toBe("Valid");
    expect(res.items[0].itemCode).toBe("EG-123456789-1");
    expect(res.items[0].unitPrice).toBe("85");
    expect(res.items[0].taxes[0]).toEqual({ taxType: "T1", subType: "V009", rate: "14" });
  });
});
