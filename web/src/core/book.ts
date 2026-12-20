// دفتر الإيصالات: إصدار إيصال وربطه بالسلسلة، والتحقق منها، واستيراد إيصال قديم.
// نسخة من ReceiptBook.cs و ReceiptImport.cs. من غير تخزين: اللي بينادي (الـWorker) بيحفظ النتيجة.
import { JArr, JNum, JObj, JStr, parseJson } from "./json";
import { buildReceipt, calculate, computeUuid, etaUtc, receiptNumber } from "./eta";
import { settingsProblems, toSeller, newItem, type AppSettings, type CatalogItem } from "./catalog";
import type { Buyer, LineInput, ReceiptRecord } from "./model";
import { strip } from "./money";

/** الـpreviousUUID اللي الإيصال الجاي هياخده. */
export function nextPreviousUuid(settings: AppSettings, lastReceiptUuid: string | null): string {
  if (!settings.chainPreviousUuid) return "";
  return lastReceiptUuid ?? settings.firstPreviousUuid.trim();
}

export interface Issued { record: ReceiptRecord; settings: AppSettings; }

/**
 * بيصدر إيصال جديد: الرقم الجاي، والوقت دلوقتي، والـpreviousUUID = UUID آخر إيصال.
 * بيرجع الإيصال والإعدادات بعد ما رقم الإيصال الجاي زاد. ما بيحفظش حاجة.
 */
export async function issueReceipt(settings: AppSettings, lastReceiptUuid: string | null, usedNumbers: (n: string) => boolean,
  lines: readonly LineInput[], buyer: Buyer, paymentMethod: string, now: Date = new Date()): Promise<Issued> {
  const problems = settingsProblems(settings);
  if (problems.length > 0) throw new Error("كمّل الإعدادات الأول: " + problems.join("، "));

  const number = receiptNumber(settings.receiptPrefix.trim(), settings.nextReceiptNumber);
  if (usedNumbers(number)) throw new Error(`رقم الإيصال ${number} اتستخدم قبل كده. غيّر رقم الإيصال الجاي في الإعدادات.`);

  const issued = etaUtc(now);
  const previous = nextPreviousUuid(settings, lastReceiptUuid);
  const calc = calculate(lines);
  const built = await buildReceipt(toSeller(settings), { receiptNumber: number, dateTimeIssuedUtc: issued, previousUuid: previous }, buyer, calc, paymentMethod);

  const record: ReceiptRecord = {
    uuid: built.uuid,
    previousUuid: previous,
    receiptNumber: number,
    dateTimeIssuedUtc: issued,
    totalAmount: calc.totalAmount.toFixed(2),
    lineCount: calc.lines.length,
    summary: calc.lines.map(l => `${strip(l.input.quantity)} × ${l.input.description}`).join("، "),
    documentJson: built.json,
    exportedZip: "",
    exportedAtUtc: "",
  };
  return { record, settings: { ...settings, nextReceiptNumber: settings.nextReceiptNumber + 1 } };
}

/** يتأكد إن السلسلة سليمة: كل إيصال بيشاور على اللي قبله، والـUUID لسه زي ما اتحسب. */
export async function checkChain(receipts: readonly ReceiptRecord[]): Promise<string[]> {
  const p: string[] = [];
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i];
    const doc = parseJson(r.documentJson) as JObj;
    if ((await computeUuid(doc)) !== r.uuid) p.push(`${r.receiptNumber}: الـUUID مش مطابق للمستند`);
    if (i > 0 && r.previousUuid && r.previousUuid !== receipts[i - 1].uuid) p.push(`${r.receiptNumber}: previousUUID مش بيشاور على الإيصال اللي قبله`);
  }
  return p;
}

// ---------- استيراد إيصال قديم من البوابة ----------

export interface ImportResult {
  uuid: string; receiptNumber: string; dateTimeIssued: string; status: string; channel: string;
  items: CatalogItem[]; uuidVerified: boolean; settings: AppSettings;
}

/** المستند من الـJSON اللي فيه rawDocument، أو المستند نفسه. */
export function readDocument(text: string): { doc: JObj; outer: JObj | null } {
  const root = parseJson(text.trim());
  if (!(root instanceof JObj)) throw new Error("ده مش JSON إيصال");
  const raw = root.get("rawDocument");
  if (raw instanceof JStr) {
    const doc = parseJson(raw.value);
    if (!(doc instanceof JObj)) throw new Error("rawDocument مش مستند");
    return { doc, outer: root };
  }
  if (root.get("header") instanceof JObj) return { doc: root, outer: null };
  const inner = root.get("receipt");
  if (inner instanceof JObj && inner.get("uuid") instanceof JStr) throw new Error("محتاج الـJSON اللي فيه rawDocument");
  throw new Error("مش لاقي header أو rawDocument في الـJSON");
}

/** يملا الإعدادات من الإيصال ويرجع الأصناف اللي فيه. */
export async function importReceipt(settings: AppSettings, text: string): Promise<ImportResult> {
  const { doc, outer } = readDocument(text);
  const header = doc.get("header") as JObj;
  const seller = doc.get("seller");
  if (!(seller instanceof JObj)) throw new Error("مفيش seller في الإيصال");
  const addrV = seller.get("branchAddress");
  const addr = addrV instanceof JObj ? addrV : new JObj();
  const uuid = header.str("uuid");

  const s: AppSettings = {
    ...settings,
    rin: seller.str("rin"),
    companyTradeName: seller.str("companyTradeName"),
    branchCode: seller.str("branchCode"),
    activityCode: seller.str("activityCode"),
    deviceSerialNumber: seller.str("deviceSerialNumber"),
    governate: addr.str("governate"),
    regionCity: addr.str("regionCity"),
    street: addr.str("street"),
    buildingNumber: addr.str("buildingNumber"),
    postalCode: addr.str("postalCode"),
    additionalInformation: addr.str("additionalInformation"),
    firstPreviousUuid: uuid,
  };

  const itemData = doc.get("itemData");
  const items = (itemData instanceof JArr ? itemData.items : []).filter((o): o is JObj => o instanceof JObj).map(o => {
    const price = o.get("unitPrice");
    const taxes = o.get("taxableItems");
    return newItem({
      name: o.str("description"),
      itemType: o.str("itemType"),
      itemCode: o.str("itemCode"),
      internalCode: o.str("internalCode"),
      unitType: o.str("unitType"),
      unitPrice: price instanceof JNum ? strip(price.raw) : "0",
      taxes: (taxes instanceof JArr ? taxes.items : []).filter((t): t is JObj => t instanceof JObj).map(t => {
        const r = t.get("rate");
        return { taxType: t.str("taxType"), subType: t.str("subType"), rate: r instanceof JNum ? strip(r.raw) : "0" };
      }),
    });
  });

  const receipt = outer?.get("receipt");
  return {
    uuid,
    receiptNumber: header.str("receiptNumber"),
    dateTimeIssued: header.str("dateTimeIssued"),
    status: receipt instanceof JObj ? receipt.str("status") : "",
    channel: outer?.str("submissionChannel") ?? "",
    items,
    uuidVerified: (await computeUuid(doc)) === uuid,
    settings: s,
  };
}
