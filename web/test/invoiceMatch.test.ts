// مطابقة فاتورة الورق مع الفاتورة الإلكترونية وقراية سعر الجمهور. السطور هنا بنفس شكل ناتج Tesseract (كلمات بأماكنها).
import { describe, expect, it } from "vitest";
import { latinDigits, matchLines, numbersIn, percentsIn, rankInvoices, splitGlued, sellingPriceFromPublic, wordsToRows, mergeWords, type OcrLine } from "../src/core/invoiceMatch";
import type { ReceivedInvoice, ReceivedLine } from "../src/core/portal";

/** سطر OCR من كلمات؛ كل كلمة عرضها 60 والمسافة بينهم 10 (x بيزيد من الشمال لليمين). */
function row(...cells: (string | [string, number])[]): OcrLine {
  let x = 0;
  const words = cells.map(c => {
    const [text, at] = Array.isArray(c) ? c : [c, x];
    const w = { text, x0: at, x1: at + 60, y0: 0, y1: 20 };
    x = at + 70;
    return w;
  });
  return { text: words.map(w => w.text).join(" "), words };
}

const L = (p: Partial<ReceivedLine>): ReceivedLine => ({ description: "", itemType: "GS1", itemCode: "", internalCode: "", unitType: "EA", quantity: "1", unitCostEgp: "0", total: "0", ...p });

const inv = (p: Partial<ReceivedInvoice>): ReceivedInvoice => ({
  uuid: "U", internalId: "", documentType: "i", issuerId: "1", issuerName: "", dateTimeIssued: "", dateTimeReceived: "",
  total: "0", status: "Valid", lines: [], hasLines: true, fetchedAtUtc: "", ...p,
});

describe("numbers", () => {
  it("reads Arabic digits, separators, and skips percentages", () => {
    expect(latinDigits("١٢٣٫٥٠")).toBe("123.50");
    const n = numbersIn(row("١٬٢٣٤٫٥٠", "38.40", "14%", "x12", "(25.00)", "abc")).map(t => t.value.toString());
    expect(n).toEqual(["1234.5", "38.4", "25"]);
  });
});

describe("rankInvoices", () => {
  const a = inv({ uuid: "A", internalId: "9149777394", issuerName: "فارما اوفر سيز لتجارة و توزيع الادوية", dateTimeIssued: "2026-12-20T16:06:00Z", total: "1471.8564" });
  const b = inv({ uuid: "B", internalId: "2026-2026-119055809", issuerName: "Ibnsina Pharma", dateTimeIssued: "2026-12-20T08:38:00Z", total: "716.62" });
  it("finds the invoice by number, total, date and supplier", () => {
    const r = rankInvoices("فارما اوفر سيز فاتورة رقم ٩١٤٩٧٧٧٣٩٤ التاريخ 20/12/2026 الاجمالي 1,471.86", [a, b]);
    expect(r[0].invoice.uuid).toBe("A");
    expect(r[0].reasons).toEqual(expect.arrayContaining(["رقم الفاتورة", "التاريخ", "المورد"]));
    expect(rankInvoices("IBNSINA PHARMA Invoice No 2026-2026-119055809 Total 716.62", [a, b])[0].invoice.uuid).toBe("B");
    expect(rankInvoices("nothing useful here", [a, b])).toEqual([]);
  });
});

describe("matchLines", () => {
  // فاتورة فارما اوفر سيز: كود | صنف | كمية | سعر الجمهور | خصم% | سعر الصيدلي | الإجمالي
  const lines: ReceivedLine[] = [
    L({ description: "بنادول ادفانس 24 قرص", itemCode: "6221000000017", internalCode: "000000000000001739", quantity: "2", unitCostEgp: "38.4", total: "76.8" }),
    L({ description: "كونجستال 20 قرص", itemCode: "6221025010964", internalCode: "000000000000004790", quantity: "1", unitCostEgp: "37.6", total: "37.6" }),
    L({ description: "ايروكسول مرهم 15 جرام", itemCode: "8002660038326", internalCode: "000000000000000661", quantity: "3", unitCostEgp: "22.5", total: "67.5" }),
    L({ description: "صنف مش في الصورة", itemCode: "6220000000000", quantity: "1", unitCostEgp: "10", total: "10" }),
  ];
  const ocr: OcrLine[] = [
    row("فاتورة", "مبيعات", "رقم", "9149777394"),
    row(["1739", 0], ["بنادول", 70], ["ادفانس", 140], ["24", 210], ["قرص", 280], ["2", 350], ["48.00", 420], ["20%", 490], ["38.40", 560], ["76.80", 630]),
    row(["4790", 0], ["كونجستال", 70], ["20", 140], ["قرص", 210], ["1", 350], ["47.00", 420], ["20%", 490], ["37.60", 560], ["37.60", 630]),
    // الـOCR غلط في الاسم، بس سعر الشراء والإجمالي مظبوطين؛ وفيه رقم زيادة (رقم تشغيلة) قبل العمود
    row(["661", 0], ["ابروكسول", 70], ["مرهم", 140], ["3", 350], ["27.5", 380], ["28.15", 425], ["20%", 490], ["22.50", 560], ["67.50", 630]),
    row("الاجمالي", "181.90"),
  ];

  it("matches each line by cost/code and reads the public price from the agreed column", () => {
    const m = matchLines(ocr, lines);
    expect(m.map(x => x.publicPrice)).toEqual(["48", "47", "28.15", null]);
    expect(m[0].evidence).toEqual(expect.arrayContaining(["سعر الشراء", "الكود", "الاسم"]));
    expect(m[0].confidence).toBe("high");
    expect(m[1].confidence).toBe("high");
    // رقمين ممكن يكونوا سعر جمهور: اتاخد اللي في العمود، والتاني بيظهر كبديل
    expect(m[2].alternatives).toEqual(["27.5"]);
    expect(m[2].confidence).toBe("medium");
    expect(m[3]).toMatchObject({ ocr: null, confidence: "none" });
  });

  it("doesn't take the total, quantity or cost as the public price", () => {
    const m = matchLines([row("صنف", "1", "50.00", "50.00")], [L({ description: "صنف", quantity: "1", unitCostEgp: "50", total: "50" })]);
    expect(m[0].publicPrice).toBeNull();
    expect(m[0].confidence).toBe("low");
  });

  it("uses each printed row only once", () => {
    const same = [L({ description: "x", unitCostEgp: "10", total: "10" }), L({ description: "y", unitCostEgp: "10", total: "10" })];
    const m = matchLines([row("x", "10.00", "12.50")], same);
    expect(m.filter(x => x.ocr).length).toBe(1);
  });
});

describe("selling price", () => {
  it("removes VAT for taxed items, keeps exempt prices", () => {
    expect(sellingPriceFromPublic("114", [{ rate: "14" }])).toBe("100");
    expect(sellingPriceFromPublic("57.5", [{ rate: "14" }])).toBe("50.44");
    expect(sellingPriceFromPublic("48", [])).toBe("48");
  });
});

describe("wordsToRows", () => {
  it("groups scattered table cells into rows by height, right to left", () => {
    const w = (text: string, x: number, y: number) => ({ text, x0: x, x1: x + 50, y0: y, y1: y + 20 });
    const rows = wordsToRows([w("38.40", 100, 52), w("بنادول", 400, 50), w("1739", 500, 49), w("37.60", 100, 101), w("كونجستال", 400, 98), w("", 10, 10)]);
    expect(rows.map(r => r.text)).toEqual(["1739 بنادول 38.40", "كونجستال 37.60"]);
  });
});

describe("mergeWords", () => {
  it("adds only numbers that aren't already there", () => {
    const w = (text: string, x: number) => ({ text, x0: x, x1: x + 50, y0: 0, y1: 20 });
    const merged = mergeWords([w("بنادول", 400), w("38.40", 100)], [w("38.40", 102), w("48.00", 250), w("x", 600)]);
    expect(merged.map(m => m.text)).toEqual(["بنادول", "38.40", "48.00"]);
  });
});

describe("discount check", () => {
  const line = L({ description: "كريم واقي شمس 50 مل", internalCode: "2215", quantity: "3", unitCostEgp: "111.15", total: "333.45" });
  it("confirms the public price with the printed discount", () => {
    const [m] = matchLines([row("2215", "كريم", "3", "148.20", "25%", "111.15", "333.45")], [line]);
    expect(m.publicPrice).toBe("148.2");
    expect(m.confidence).toBe("high");
    expect(m.evidence).toContain("الخصم");
  });
  const others = [L({ description: "بنادول", internalCode: "1739", quantity: "2", unitCostEgp: "38.4", total: "76.8" }),
    L({ description: "كونجستال", internalCode: "4790", quantity: "1", unitCostEgp: "37.6", total: "37.6" })];
  const otherRows = [row("1739", "بنادول", "2", "48.00", "20%", "38.40", "76.80"), row("4790", "كونجستال", "1", "47.00", "20%", "37.60", "37.60")];
  it("replaces a misread price with the one the discount gives, and asks for review", () => {
    const [m] = matchLines([row("2215", "كريم", "3", "140", "25%", "111.15", "333.45"), ...otherRows], [line, ...others]);
    expect(m.publicPrice).toBe("148.2");
    expect(m.alternatives).toContain("140");
    expect(m.confidence).toBe("low");
    expect(m.evidence).toContain("محسوب من الخصم");
  });
  it("trusts the printed discount only when other rows of the invoice agree with it", () => {
    // سطر لوحده: الخصم مش متأكد منه، فالرقم اللي اتقرا بيفضل
    expect(matchLines([row("2215", "كريم", "3", "140", "25%", "111.15", "333.45")], [line])[0].publicPrice).toBe("140");
  });
  it("leaves rows without a discount as they were", () => {
    const [m] = matchLines([row("2215", "كريم", "3", "148.20", "111.15", "333.45")], [line]);
    expect(m.publicPrice).toBe("148.2");
    expect(m.evidence).not.toContain("الخصم");
  });
  it("reads percentages in both orders and Arabic digits", () => {
    expect(percentsIn(row("20%", "%25", "٢٢٪", "14", "120%")).map(String)).toEqual(["20", "25", "22"]);
  });
});

describe("glued numbers", () => {
  it("splits cells read as one word and drops expiry dates", () => {
    expect(splitGlued("21.6011.2030")).toEqual(["21.60"]);
    expect(splitGlued("0.00060.0010.2029")).toEqual(expect.arrayContaining(["0.000", "60.00"]));
    expect(splitGlued("38.40")).toEqual([]);
    expect(numbersIn(row("21.6011.2030")).map(n => n.value.toString())).toEqual(["21.6"]);
  });
});
