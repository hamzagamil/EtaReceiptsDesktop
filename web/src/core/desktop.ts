// تحويل ملفات تطبيق الديسكتوب (%AppData%\EtaReceiptsDesktop) لشكل نسخة الويب.
// الملفات مكتوبة بـSystem.Text.Json: أسماء الخصائص PascalCase، والمبالغ أرقام JSON (decimal).
// بنقراها بـparseJson اللي بيحافظ على نص الرقم، عشان 131.858 تفضل 131.858 بالظبط.
import { JArr, JBool, JNum, JObj, JStr, parseJson, type JValue } from "./json";
import { defaultSettings, newItem, type AppSettings, type CatalogItem } from "./catalog";
import type { ReceiptRecord } from "./model";
import type { ReceivedInvoice, ReceivedLine } from "./portal";
import { fixed2, strip } from "./money";

export type DesktopFile = "settings" | "items" | "receipts" | "received";

const str = (o: JObj, k: string) => { const v = o.get(k); return v instanceof JStr ? v.value : v instanceof JNum ? v.raw : ""; };
const num = (o: JObj, k: string) => { const v = o.get(k); return v instanceof JNum ? strip(v.raw) : v instanceof JStr && v.value.trim() ? strip(v.value.trim()) : "0"; };
const int = (o: JObj, k: string, d: number) => { const v = o.get(k); return v instanceof JNum && /^-?\d+$/.test(v.raw) ? parseInt(v.raw, 10) : d; };
const bool = (o: JObj, k: string, d: boolean) => { const v = o.get(k); return v instanceof JBool ? v.value : d; };
const objs = (v: JValue | undefined): JObj[] => (v instanceof JArr ? v.items.filter((x): x is JObj => x instanceof JObj) : []);

function root(text: string): JValue {
  try { return parseJson(text.replace(/^\uFEFF/, "").trim()); }
  catch (e) { throw new Error("الملف مش JSON صحيح: " + (e as Error).message); }
}

/** بيعرف الملف ده إيه من محتواه (مش من اسمه). */
export function detectDesktopFile(text: string): DesktopFile | null {
  let r: JValue;
  try { r = root(text); } catch { return null; }
  if (r instanceof JObj) return r.get("Rin") !== undefined && r.get("NextReceiptNumber") !== undefined ? "settings" : null;
  const first = objs(r)[0];
  if (!first) return null;
  if (first.get("DocumentJson") !== undefined && first.get("ReceiptNumber") !== undefined) return "receipts";
  if (first.get("Lines") !== undefined && first.get("IssuerId") !== undefined) return "received";
  if (first.get("ItemCode") !== undefined && first.get("UnitPrice") !== undefined) return "items";
  return null;
}

export function desktopSettings(text: string): AppSettings {
  const o = root(text);
  if (!(o instanceof JObj)) throw new Error("ملف الإعدادات لازم يبقى object");
  const d = defaultSettings();
  return {
    rin: str(o, "Rin"), companyTradeName: str(o, "CompanyTradeName"), branchCode: str(o, "BranchCode") || d.branchCode,
    activityCode: str(o, "ActivityCode"), deviceSerialNumber: str(o, "DeviceSerialNumber"),
    governate: str(o, "Governate"), regionCity: str(o, "RegionCity"), street: str(o, "Street"), buildingNumber: str(o, "BuildingNumber"),
    postalCode: str(o, "PostalCode"), additionalInformation: str(o, "AdditionalInformation"),
    receiptPrefix: str(o, "ReceiptPrefix") || d.receiptPrefix, nextReceiptNumber: int(o, "NextReceiptNumber", d.nextReceiptNumber),
    firstPreviousUuid: str(o, "FirstPreviousUuid"), chainPreviousUuid: bool(o, "ChainPreviousUuid", d.chainPreviousUuid),
    codeSyncEveryDays: int(o, "CodeSyncEveryDays", d.codeSyncEveryDays), lastCodeSyncUtc: str(o, "LastCodeSyncUtc"),
    lastReceivedSyncUtc: str(o, "LastReceivedSyncUtc"), portalUrl: str(o, "PortalUrl") || d.portalUrl,
    // مش موجودين في الديسكتوب
    stockStartDate: d.stockStartDate, autoSubmit: d.autoSubmit, autoRequestCodes: d.autoRequestCodes, defaultGpc: d.defaultGpc,
  };
}

export function desktopItems(text: string): CatalogItem[] {
  return objs(root(text)).map(o => newItem({
    ...(str(o, "Id") ? { id: str(o, "Id") } : {}),
    name: str(o, "Name"), itemType: str(o, "ItemType") || "EGS", itemCode: str(o, "ItemCode"), internalCode: str(o, "InternalCode"),
    unitType: str(o, "UnitType") || "EA", unitPrice: num(o, "UnitPrice"),
    taxes: objs(o.get("Taxes")).map(t => ({ taxType: str(t, "TaxType"), subType: str(t, "SubType"), rate: num(t, "Rate") })),
    voiceAliases: str(o, "VoiceAliases"), supplierCodes: str(o, "SupplierCodes"), lastCost: num(o, "LastCost"), lastCostDate: str(o, "LastCostDate"),
  }));
}

/** بنفس ترتيب الملف (ترتيب الإصدار = ترتيب السلسلة). */
export function desktopReceipts(text: string): ReceiptRecord[] {
  return objs(root(text)).map(o => ({
    uuid: str(o, "Uuid"), previousUuid: str(o, "PreviousUuid"), receiptNumber: str(o, "ReceiptNumber"),
    dateTimeIssuedUtc: str(o, "DateTimeIssuedUtc"), totalAmount: fixed2(num(o, "TotalAmount")), lineCount: int(o, "LineCount", 0),
    summary: str(o, "Summary"), documentJson: str(o, "DocumentJson"), exportedZip: str(o, "ExportedZip"), exportedAtUtc: str(o, "ExportedAtUtc"),
  }));
}

export function desktopReceived(text: string): ReceivedInvoice[] {
  return objs(root(text)).map(o => ({
    uuid: str(o, "Uuid"), internalId: str(o, "InternalId"), documentType: str(o, "DocumentType") || "i",
    issuerId: str(o, "IssuerId"), issuerName: str(o, "IssuerName"), dateTimeIssued: str(o, "DateTimeIssued"),
    dateTimeReceived: str(o, "DateTimeReceived"), total: num(o, "Total"), status: str(o, "Status"),
    lines: objs(o.get("Lines")).map((l): ReceivedLine => ({
      description: str(l, "Description"), itemType: str(l, "ItemType"), itemCode: str(l, "ItemCode"), internalCode: str(l, "InternalCode"),
      unitType: str(l, "UnitType"), quantity: num(l, "Quantity"), unitCostEgp: num(l, "UnitCostEgp"), total: num(l, "Total"),
    })),
    hasLines: bool(o, "HasLines", false), fetchedAtUtc: str(o, "FetchedAtUtc"),
  })).filter(i => i.uuid);
}

/** بيقسم مصفوفة لدفعات (الرفع على كذا طلب صغير). */
export function chunks<T>(a: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += size) out.push(a.slice(i, i + size));
  return out;
}
