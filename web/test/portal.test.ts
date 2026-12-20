// نفس اختبارات PurchasesTests.cs و PortalCodesTests.
import { describe, expect, it } from "vitest";
import { newItem } from "../src/core/catalog";
import {
  computeStock, fillFromDocument, isValidDoc, mergeCodes, mergeIntoCatalog, parseCodes, parseSearch, quantitySign, searchWindows,
  type ReceivedInvoice,
} from "../src/core/portal";

const searchPage = `{"result":[
  {"uuid":"U1","internalId":"INV-1","typeName":"I","issuerId":"200","issuerName":"مورد أ","dateTimeIssued":"2026-11-02T10:00:00Z","total":228.0,"status":"Valid"},
  {"uuid":"U2","internalId":"CN-1","typeName":"C","issuerId":"200","issuerName":"مورد أ","dateTimeIssued":"2026-11-05T10:00:00Z","total":22.8,"status":"Valid"},
  {"uuid":"U3","internalId":"INV-2","typeName":"I","issuerId":"300","issuerName":"مورد ب","dateTimeIssued":"2026-11-06T10:00:00Z","total":50,"status":"Cancelled"}
],"metadata":{"continuationToken":"abc"}}`;

const raw = (type: string, ...lines: [string, number, number][]) => JSON.stringify({
  uuid: "x", status: "valid",
  document: {
    documentType: type, issuer: { id: "200", name: "مورد أ" },
    invoiceLines: lines.map(([code, qty, cost]) => ({ description: `صنف ${code}`, itemType: "GS1", itemCode: code, unitType: "EA", quantity: qty, unitValue: { currencySold: "EGP", amountEGP: cost }, total: 1 })),
  },
});

const inv = (p: Partial<ReceivedInvoice>): ReceivedInvoice => ({
  uuid: "", internalId: "", documentType: "i", issuerId: "", issuerName: "", dateTimeIssued: "", dateTimeReceived: "",
  total: "0", status: "", lines: [], hasLines: false, fetchedAtUtc: "", ...p,
});

describe("received documents", () => {
  it("parses search page and token", () => {
    const { items, continuationToken } = parseSearch(searchPage);
    expect(items.length).toBe(3);
    expect(continuationToken).toBe("abc");
    expect(items[1].documentType).toBe("c");
    expect(quantitySign(items[1])).toBe(-1);
    expect(isValidDoc(items[2])).toBe(false);
    expect(items[0].total).toBe("228");
    expect(parseSearch('{"result":[],"metadata":{"continuationToken":"EndofResultSet"}}').continuationToken).toBeNull();
  });

  it("parses results wrapped in source", () => {
    const { items, continuationToken } = parseSearch('{"result":[{"publicUrl":"u","index":"mcs","id":"D1","source":{"uuid":"D1","internalId":"9","typeName":"I","issuerId":"513135154","issuerName":"فارما","total":10.5,"status":"Valid"}}],"metadata":{"continuationToken":"EndofResultSet"}}');
    expect(items[0].uuid).toBe("D1");
    expect(items[0].issuerId).toBe("513135154");
    expect(isValidDoc(items[0])).toBe(true);
    expect(continuationToken).toBeNull();
  });

  it("reads document as object or JSON string", () => {
    const a = inv({ uuid: "U1", status: "Valid" });
    fillFromDocument(a, raw("I", ["6221000000017", 10, 20]));
    expect(a.hasLines).toBe(true);
    expect(a.lines[0].unitCostEgp).toBe("20");

    const inner = '{"documentType":"I","invoiceLines":[{"description":"x","itemType":"EGS","itemCode":"EG-200-1","unitType":"EA","quantity":2,"unitValue":{"amountEGP":5}}]}';
    const b = inv({ uuid: "U9", status: "Valid" });
    fillFromDocument(b, JSON.stringify({ document: inner }));
    expect(b.lines[0].itemCode).toBe("EG-200-1");
  });

  it("reads XML documents", () => {
    const xml = "<?xml version=\"1.0\"?><document><documentType>I</documentType><issuer><id>200205765</id><name>Ibnsina &amp; Co</name></issuer><invoiceLines>" +
      "<invoiceLine><description>دواء</description><itemType>GS1</itemType><itemCode>6221000000017</itemCode><unitType>BOX</unitType>" +
      "<quantity>3</quantity><unitValue><currencySold>EGP</currencySold><amountEGP>12.5</amountEGP></unitValue></invoiceLine></invoiceLines></document>";
    const a = inv({ uuid: "K1", status: "Valid" });
    fillFromDocument(a, JSON.stringify({ document: xml }));
    expect(a.lines).toHaveLength(1);
    expect(a.lines[0].quantity).toBe("3");
    expect(a.lines[0].unitCostEgp).toBe("12.5");
    expect(a.issuerName).toBe("Ibnsina & Co");
  });

  it("merges items, updates cost, computes stock", () => {
    const existing = newItem({ name: "بنادول", itemType: "GS1", itemCode: "6221000000017", unitPrice: "30", lastCost: "18" });
    const items = [existing];
    const { items: docs } = parseSearch(searchPage);
    fillFromDocument(docs[0], raw("I", ["6221000000017", 10, 20], ["6221000000024", 5, 7]));
    fillFromDocument(docs[1], raw("C", ["6221000000017", 2, 20]));
    fillFromDocument(docs[2], raw("I", ["6221000000031", 99, 1])); // Cancelled

    const { added, updated } = mergeIntoCatalog(items, docs);
    expect(added.map(i => i.itemCode)).toEqual(["6221000000024"]);
    expect(added[0].unitPrice).toBe("0");
    expect(updated).toContain(existing);
    expect(existing.lastCost).toBe("20");
    expect(existing.unitPrice).toBe("30");

    const receipt = { documentJson: '{"itemData":[{"itemType":"GS1","itemCode":"6221000000017","quantity":3}]}' };
    const stock = computeStock(items, docs, [receipt]);
    const p = stock.find(s => s.item === existing)!;
    expect(p.received.toString()).toBe("8");
    expect(p.sold.toString()).toBe("3");
    expect(p.remaining.toString()).toBe("5");
    expect(stock.some(s => s.key.endsWith("6221000000031"))).toBe(false);
    expect(mergeIntoCatalog(items, docs).added).toEqual([]);
  });

  it("supplier EGS code stays linked after rename", () => {
    const a = inv({ uuid: "A", status: "Valid" });
    fillFromDocument(a, '{"document":{"invoiceLines":[{"description":"كريم","itemType":"EGS","itemCode":"EG-200-77","quantity":4,"unitValue":{"amountEGP":10}}]}}');
    const items = [] as ReturnType<typeof newItem>[];
    mergeIntoCatalog(items, [a]);
    items[0].itemCode = "EG-100-77";
    expect(mergeIntoCatalog(items, [a]).added).toEqual([]);
    expect(computeStock(items, [a], [])[0].received.toString()).toBe("4");
  });

  it("discount lines are not stock", () => {
    const cn = inv({ uuid: "C1", status: "Valid", documentType: "c" });
    fillFromDocument(cn, '{"document":{"invoiceLines":[{"description":"خصم تعجيل دفع","itemType":"EGS","itemCode":"EG-513135154-10007592","quantity":1,"unitValue":{"amountEGP":131.858}}]}}');
    const items = [] as ReturnType<typeof newItem>[];
    expect(mergeIntoCatalog(items, [cn]).added).toEqual([]);
    expect(computeStock(items, [cn], [])).toEqual([]);
  });

  it("windows are at most 30 days", () => {
    const w = searchWindows(new Date("2026-01-01T00:00:00Z"), new Date("2026-03-15T00:00:00Z"));
    expect(w.length).toBe(3);
    expect(w.every(x => x.to.getTime() - x.from.getTime() <= 30 * 86_400_000)).toBe(true);
    expect(w.at(-1)!.to.toISOString()).toBe("2026-03-15T00:00:00.000Z");
  });
});

describe("portal codes", () => {
  it("parses documented shape and adds only new approved codes", () => {
    const page = `[{"codeTypeName":"EGS","itemCode":"EG-123-1","codeName":"Tiramisu","description":"تيراميسو","status":"Approved","active":true},
      {"codeTypeName":"GS1","itemCode":"6221000000034","codeName":"Alkapress","description":"","status":"Approved","active":true},
      {"codeTypeName":"EGS","itemCode":"EG-123-2","codeName":"Old","description":"","status":"Rejected","active":true},
      {"codeTypeName":"EGS","itemCode":"EG-123-3","codeName":"Off","description":"","status":"Approved","active":false}]`;
    const { codes, totalPages } = parseCodes(page);
    expect(codes.length).toBe(4);
    expect(totalPages).toBeNull();
    const items = [newItem({ name: "موجود", itemType: "GS1", itemCode: "6221000000034", unitPrice: "108", unitType: "BOX" })];
    const added = mergeCodes(items, codes);
    expect(added.map(a => a.name)).toEqual(["تيراميسو"]);
    expect(added[0].unitPrice).toBe("0");
    expect(items[0].unitPrice).toBe("108");
    expect(mergeCodes(items, codes)).toEqual([]);
  });

  it("parses wrapped shapes with pages", () => {
    expect(parseCodes('{"result":[{"codeTypeName":"EGS","itemCode":"EG-1-1","codeName":"x"}],"metadata":{"totalPages":3,"totalCount":250}}').totalPages).toBe(3);
    const { codes, totalPages } = parseCodes('{"data":{"items":[{"CodeLookupValue":"EG-1-9","codeNameSecondaryLang":"صنف","codeTypeNamePrimaryLang":"EGS","active":true}]},"totalPages":12}');
    expect(codes[0]).toMatchObject({ itemCode: "EG-1-9", codeType: "EGS", name: "صنف" });
    expect(totalPages).toBe(12);
  });
});

describe("المخزون من تاريخ معين", () => {
  const line = (code: string, q: number) => `{"description":"صنف","itemType":"GS1","itemCode":"${code}","quantity":${q},"unitValue":{"amountEGP":10}}`;
  const doc = (uuid: string, date: string, type: string, lines: string[]) => {
    const d = inv({ uuid, status: "Valid", documentType: type, dateTimeIssued: date });
    fillFromDocument(d, `{"document":{"invoiceLines":[${lines.join(",")}]}}`);
    return d;
  };
  const item = newItem({ name: "صنف", itemType: "GS1", itemCode: "6221000000017" });
  const FROM = "2026-12-20";

  it("فواتير قبل اليوم ما بتدخلش المخزون", () => {
    const old = doc("O", "2026-12-19T20:00:00Z", "i", [line("6221000000017", 10)]);   // 22:00 القاهرة يوم 19
    const today = doc("T", "2026-12-19T22:30:00Z", "i", [line("6221000000017", 3)]);  // 00:30 القاهرة يوم 20
    const rows = computeStock([item], [old, today], [], FROM);
    expect(rows[0].received.toString()).toBe("3");
    expect(computeStock([item], [old, today], [])[0].received.toString()).toBe("13");
  });

  it("المرتجع بيتخصم بس بقد اللي دخل من اليوم، والمرتجع القديم ما بيتحسبش", () => {
    const today = doc("T", "2026-12-20T08:00:00Z", "i", [line("6221000000017", 3)]);
    const bigReturn = doc("C", "2026-12-20T09:00:00Z", "c", [line("6221000000017", 5), line("6221000000099", 2)]);
    const oldReturn = doc("C0", "2026-12-18T09:00:00Z", "c", [line("6221000000017", 1)]);
    const rows = computeStock([item], [today, bigReturn, oldReturn], [], FROM);
    // 3 دخلوا و5 اترجعوا: المخزون صفر (مش سالب)، وصنف اترجع من غير ما يدخل ما بيظهرش
    expect(rows).toEqual([]);
    const partial = doc("C2", "2026-12-20T09:00:00Z", "c", [line("6221000000017", 1)]);
    expect(computeStock([item], [today, partial], [], FROM)[0].received.toString()).toBe("2");
  });

  it("إيصالات البيع قبل اليوم ما بتتخصمش", () => {
    const today = doc("T", "2026-12-20T08:00:00Z", "i", [line("6221000000017", 5)]);
    const r = (utc: string, q: number) => ({ dateTimeIssuedUtc: utc, documentJson: `{"itemData":[{"itemType":"GS1","itemCode":"6221000000017","quantity":${q}}]}` });
    const rows = computeStock([item], [today], [r("2026-12-19T10:00:00Z", 4), r("2026-12-20T10:00:00Z", 1)], FROM);
    expect(rows[0].sold.toString()).toBe("1");
    expect(rows[0].remaining.toString()).toBe("4");
  });
});
