// الـserialization والـUUID والحسابات وبناء مستند Receipt v1.2. نسخة طبق الأصل من
// EtaSerializer.cs و EtaFormat.cs و ReceiptCalculator.cs و EtaReceiptBuilder.cs.
import { J, JArr, JBool, JNull, JNum, JObj, JStr, writeJson, type JValue } from "./json";
import { D, r2, strip, sum, ZERO, Decimal } from "./money";
import type { Buyer, CalculatedLine, CalculatedReceipt, LineInput, ReceiptHeader, SellerProfile } from "./model";
import { PaymentMethods } from "./model";

// ---------- Document Serialization Approach ----------
// https://sdk.invoicing.eta.gov.eg/document-serialization-approach
//  - أسماء الخصائص UPPERCASE وبين علامتين تنصيص.
//  - القيم البسيطة زي ما هي بين علامتين تنصيص.
//  - الـarray: اسم الخاصية مرة، وبعدين قبل كل عنصر اسم الخاصية تاني.

export function serialize(root: JObj): string {
  const out: string[] = [];
  serObj(root, out);
  return out.join("");
}

function serObj(o: JObj, out: string[]): void {
  for (const [k, v] of o.fields) {
    const name = k.toUpperCase();
    out.push('"', name, '"');
    if (v instanceof JArr) {
      for (const item of v.items) { out.push('"', name, '"'); serValue(item, out); }
    } else serValue(v, out);
  }
}

function serValue(v: JValue, out: string[]): void {
  if (v instanceof JObj) serObj(v, out);
  else if (v instanceof JArr) for (const i of v.items) serValue(i, out);
  else if (v instanceof JStr) out.push('"', v.value, '"');
  else if (v instanceof JNum) out.push('"', v.raw, '"');
  else if (v instanceof JBool) out.push('"', v.value ? "true" : "false", '"');
  // متطابق مع إيصال حقيقي Valid من تطبيق المصلحة: null بيتكتب "null"
  else if (v instanceof JNull) out.push('"null"');
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// ---------- أرقام وتواريخ بصيغة المصلحة ----------

export function receiptNumber(prefix: string, n: number): string { return prefix + String(n).padStart(6, "0"); }

/** وقت الإصدار بصيغة المصلحة: 2026-12-19T16:00:00Z */
export function etaUtc(t: Date): string { return t.toISOString().replace(/\.\d{3}Z$/, "Z"); }

/** مفيش أرقام عربي/هندي (أي digit مش 0-9). */
export function hasOnlyLatinDigits(text: string): boolean { return !/[^\P{Nd}0-9]/u.test(text); }

export function isUuid(s: string): boolean { return /^[0-9a-f]{64}$/.test(s); }

/** محتوى الـQR حسب Receipt Issuance FAQ. */
export function qrContent(portalBaseUrl: string, uuid: string, dateTimeIssuedUtc: string, total: Decimal.Value, issuerRin: string): string {
  return `${portalBaseUrl.replace(/\/+$/, "")}/receipts/search/${uuid}/share/${dateTimeIssuedUtc}#Total:${D(total).toFixed(3)},IssuerRIN:${issuerRin}`;
}

// ---------- الحسابات ----------
//   totalSale = quantity × unitPrice ، netSale = totalSale − discount
//   tax = netSale × rate / 100 ، total = netSale + الضرايب. كل حاجة بتتقرّب لرقمين.

export function calculate(lines: readonly LineInput[]): CalculatedReceipt {
  if (lines.length === 0) throw new Error("الإيصال لازم يكون فيه سطر واحد على الأقل");
  const calculated: CalculatedLine[] = lines.map(line => {
    if (line.quantity.lte(0)) throw new Error("الكمية لازم تكون أكبر من صفر");
    if (line.unitPrice.lt(0)) throw new Error("السعر ما ينفعش يكون بالسالب");
    const totalSale = r2(line.quantity.times(line.unitPrice));
    const discount = r2(line.discountAmount);
    if (discount.gt(totalSale)) throw new Error("الخصم أكبر من قيمة السطر");
    const netSale = r2(totalSale.minus(discount));
    const taxes = line.taxes.map(rule => ({ rule, amount: r2(netSale.times(rule.rate).div(100)) }));
    const total = r2(netSale.plus(sum(taxes.map(t => t.amount))));
    return { input: line, totalSale, netSale, taxes, total };
  });

  const taxTotals: [string, Decimal][] = [];
  for (const t of calculated.flatMap(l => l.taxes)) {
    const i = taxTotals.findIndex(x => x[0] === t.rule.taxType);
    if (i < 0) taxTotals.push([t.rule.taxType, r2(t.amount)]);
    else taxTotals[i] = [t.rule.taxType, r2(taxTotals[i][1].plus(t.amount))];
  }

  return {
    lines: calculated,
    totalSales: r2(sum(calculated.map(l => l.totalSale))),
    totalCommercialDiscount: r2(sum(calculated.map(l => r2(l.input.discountAmount)))),
    netAmount: r2(sum(calculated.map(l => l.netSale))),
    taxTotals,
    totalAmount: r2(sum(calculated.map(l => l.total))),
  };
}

// ---------- بناء المستند ----------
// بنفس شكل وترتيب إيصال حقيقي طلع من تطبيق المصلحة واتقبل Valid.
// الـUUID: نحط "uuid":"" ونعمل serialization ونحسب SHA-256.

export interface Built { uuid: string; document: JObj; json: string; serialized: string; }

export async function buildReceipt(seller: SellerProfile, header: ReceiptHeader, buyer: Buyer, receipt: CalculatedReceipt,
  paymentMethod: string = PaymentMethods.Cash): Promise<Built> {
  const doc = documentOf(seller, header, buyer, receipt, paymentMethod);
  const serialized = serialize(doc);
  const uuid = await sha256Hex(serialized);
  (doc.get("header") as JObj).set("uuid", J.s(uuid));
  return { uuid, document: doc, json: writeJson(doc), serialized };
}

/** يعيد حساب الـUUID لمستند جاهز (للتحقق). */
export async function computeUuid(document: JObj): Promise<string> {
  const copy = document.deepCopy();
  (copy.get("header") as JObj).set("uuid", J.s(""));
  return sha256Hex(serialize(copy));
}

const sOrNull = (v: string | null | undefined): JValue => (v ? J.s(v) : JNull.instance);
const amt = (v: Decimal): JNum => new JNum(strip(r2(v)));
const isBlank = (v: string | null | undefined) => !v || v.trim().length === 0;

function documentOf(seller: SellerProfile, h: ReceiptHeader, buyer: Buyer, r: CalculatedReceipt, paymentMethod: string): JObj {
  const header = J.obj(
    ["dateTimeIssued", J.s(h.dateTimeIssuedUtc)],
    ["receiptNumber", J.s(h.receiptNumber)],
    ["uuid", J.s("")],
    ["previousUUID", J.s(h.previousUuid)],
    ["referenceOldUUID", J.s(h.referenceOldUuid)],
    ["currency", J.s(h.currency ?? "EGP")],
    ["exchangeRate", J.n(0)]);

  const a = seller.address;
  const address = J.obj(
    ["country", J.s(a.country ?? "EG")],
    ["governate", J.s(a.governate)],
    ["regionCity", J.s(a.regionCity)],
    ["street", J.s(a.street)],
    ["buildingNumber", J.s(a.buildingNumber)],
    ["postalCode", J.s(a.postalCode)],
    ["floor", sOrNull(a.floor)],
    ["room", sOrNull(a.room)],
    ["landmark", sOrNull(a.landmark)],
    ["additionalInformation", J.s(a.additionalInformation ? a.additionalInformation : " ")]);

  const sellerObj = J.obj(
    ["rin", J.s(seller.rin)],
    ["companyTradeName", J.s(seller.companyTradeName)],
    ["branchCode", J.s(seller.branchCode)],
    ["branchAddress", address],
    ["deviceSerialNumber", J.s(seller.deviceSerialNumber)],
    ["syndicateLicenseNumber", J.s(seller.syndicateLicenseNumber)],
    ["activityCode", J.s(seller.activityCode)]);

  const buyerObj = J.obj(["type", J.s(buyer.type ?? "P")]);
  if (!isBlank(buyer.id)) buyerObj.set("id", J.s(buyer.id!.trim()));
  if (!isBlank(buyer.name)) buyerObj.set("name", J.s(buyer.name!.trim()));
  if (!isBlank(buyer.mobileNumber)) buyerObj.set("mobileNumber", J.s(buyer.mobileNumber!.trim()));
  buyerObj.set("paymentNumber", J.s(buyer.paymentNumber));

  const items = r.lines.map(l => {
    const item = J.obj(
      ["taxableItems", J.a(l.taxes.map(t => J.obj(
        ["taxType", J.s(t.rule.taxType)],
        ["amount", amt(t.amount)],
        ["subType", J.s(t.rule.subType)],
        ["rate", new JNum(strip(t.rule.rate))])))],
      ["internalCode", J.s(l.input.internalCode)],
      ["description", J.s(l.input.description)],
      ["itemType", J.s(l.input.itemType)],
      ["itemCode", J.s(l.input.itemCode)],
      ["unitType", J.s(l.input.unitType)],
      ["quantity", new JNum(strip(l.input.quantity))],
      ["unitPrice", amt(l.input.unitPrice)],
      ["netSale", amt(l.netSale)],
      ["totalSale", amt(l.totalSale)],
      ["total", amt(l.total)],
      ["valueDifference", J.n(0)]);
    if (l.input.discountAmount.gt(0)) {
      item.set("commercialDiscountData", J.a([J.obj(
        ["amount", amt(l.totalSale.minus(l.netSale))],
        ["description", J.s("خصم")])]));
    }
    return item;
  });

  return J.obj(
    ["header", header],
    ["seller", sellerObj],
    ["buyer", buyerObj],
    ["itemData", J.a(items)],
    ["taxTotals", J.a(r.taxTotals.map(([k, v]) => J.obj(["taxType", J.s(k)], ["amount", amt(v)])))],
    ["documentType", J.obj(["receiptType", J.s("S")], ["typeVersion", J.s("1.2")])],
    ["totalSales", amt(r.totalSales)],
    ["totalCommercialDiscount", amt(r.totalCommercialDiscount)],
    ["totalItemsDiscount", J.n(0)],
    ["netAmount", amt(r.netAmount)],
    ["feesAmount", J.n(0)],
    ["totalAmount", amt(r.totalAmount)],
    ["paymentMethod", J.s(paymentMethod)],
    ["adjustment", J.n(0)],
    ["contractor", new JObj()],
    ["beneficiary", new JObj()]);
}

export { ZERO };
