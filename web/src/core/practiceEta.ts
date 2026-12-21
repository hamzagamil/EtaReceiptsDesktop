// الإيصالات التجريبية بصيغة مستند المصلحة (Receipt v1.2)، للرفع على البيئة التجريبية بتاعة المصلحة (preprod) بس.
// كل حاجة هنا لوحدها عن الإيصالات الحقيقية:
//  - بيانات بائع البيئة التجريبية (profile) لوحدها (ممكن تبقى زي الحقيقية، حتى سيريال الجهاز: المصلحة بتستخدمه هناك كمان).
//  - بادئة أرقام لوحدها (لازم تختلف عن بادئة إيصالاتك)، وعدّاد وسلسلة UUID لوحدهم.
//  - المستند بيتحفظ جوه الإيصال التجريبي نفسه (practice_receipts)، عمره ما بيدخل جدول الإيصالات ولا الـZIP ولا الإرسال.
import { defaultSettings, settingsProblems, toSeller, type AppSettings, type CatalogItem } from "./catalog";
import { buildReceipt, calculate, etaUtc } from "./eta";
import { Defaults, type LineInput } from "./model";
import { D, ZERO } from "./money";
import type { PracticeReceipt } from "./practice";

const sellerKeys = ["rin", "companyTradeName", "branchCode", "activityCode", "deviceSerialNumber", "governate", "regionCity",
  "street", "buildingNumber", "postalCode", "additionalInformation", "receiptPrefix"] as const;

export type PreprodProfile = Pick<AppSettings, typeof sellerKeys[number] | "nextReceiptNumber"> & {
  /** UUID آخر إيصال تجريبي اتعمل (سلسلة البيئة التجريبية)، أو فاضي لأول إيصال. */
  lastUuid: string;
};

/** المستند اللي اتعمل للإيصال التجريبي (بيتحفظ معاه، فالتنزيل التاني بيطلع نفس الملف). */
export interface PreprodDoc { number: string; uuid: string; issued: string; json: string }

/** البداية: نفس بيانات البائع (والسيريال)، من غير بادئة (الرقم: تاريخ-ساعة-رقم عشوائي). */
export function defaultPreprodProfile(s: AppSettings): PreprodProfile {
  const p = Object.fromEntries(sellerKeys.map(k => [k, s[k]])) as Pick<AppSettings, typeof sellerKeys[number]>;
  return { ...p, receiptPrefix: "", nextReceiptNumber: 1, lastUuid: "" };
}

export function cleanPreprodProfile(v: Partial<PreprodProfile>, base: PreprodProfile): PreprodProfile {
  const out = { ...base };
  for (const k of sellerKeys) if (typeof v[k] === "string") out[k] = v[k]!;
  if (v.nextReceiptNumber !== undefined) out.nextReceiptNumber = Math.max(1, Math.floor(Number(v.nextReceiptNumber) || 1));
  if (typeof v.lastUuid === "string") out.lastUuid = v.lastUuid.trim();
  return out;
}

const asSettings = (p: PreprodProfile): AppSettings => ({ ...defaultSettings(), ...p, firstPreviousUuid: p.lastUuid, chainPreviousUuid: true });

/** اللي ناقص أو غلط. production: إعداداتك الحقيقية (عشان أرقام البيئة التجريبية ما تتلخبطش مع أرقام إيصالاتك). */
export function preprodProblems(p: PreprodProfile, production: AppSettings): string[] {
  // البادئة ممكن تبقى فاضية هنا (في الإيصالات الحقيقية لازم)
  const out = settingsProblems({ ...asSettings(p), receiptPrefix: p.receiptPrefix.trim() || "-" });
  if (p.receiptPrefix.trim() === production.receiptPrefix.trim())
    out.push("بادئة الرقم لازم تختلف عن بادئة إيصالاتك الحقيقية");
  return out;
}

/** تاريخ ووقت الإيصال بتوقيت القاهرة: 20261221-1530. */
export function cairoStamp(d: Date): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}`;
}

/** رقم بشكل أرقام البيئة التجريبية ([بادئة]YYYYMMDD-HHMM-رقم عشوائي)؟ الاستيراد للدفتر بيرفضه. */
export function looksLikePracticeNumber(n: string): boolean {
  return /(^|[^0-9])20\d{6}-\d{4}-\d{4,}$/.test(n.trim());
}

/**
 * رقم الإيصال التجريبي: [البادئة]تاريخ-ساعة-رقم عشوائي (20261221-1530-4821). taken: الأرقام اللي اتاخدت قبل كده،
 * والرقم الجديد بيتضاف ليها. لو الأربع أرقام اتملوا في نفس الدقيقة، الرقم العشوائي بيكبر.
 */
export function preprodNumber(prefix: string, issued: Date, taken: Set<string>, rand: () => number = Math.random): string {
  const base = `${prefix.trim()}${cairoStamp(issued)}-`;
  for (let digits = 4, tries = 0; ; tries++) {
    if (tries === 50) { digits++; tries = 0; }
    const n = base + String(Math.floor(rand() * 10 ** digits)).padStart(digits, "0");
    if (!taken.has(n)) { taken.add(n); return n; }
  }
}

/**
 * بيعمل مستندات المصلحة للإيصالات التجريبية دي بالترتيب: رقم فيه التاريخ والساعة ورقم عشوائي (preprodNumber)،
 * والـpreviousUUID = اللي قبله في سلستها. الوقت: دلوقتي (ثانية بين كل إيصال والتاني، ومفيش وقت في المستقبل).
 * taken: أرقام البيئة التجريبية اللي اتاخدت قبل كده (عشان ما تتكررش).
 */
export async function buildPreprod(profile: PreprodProfile, receipts: readonly PracticeReceipt[], items: ReadonlyMap<string, CatalogItem>, now = new Date(),
  taken: Set<string> = new Set(), rand: () => number = Math.random): Promise<{ built: { id: string; doc: PreprodDoc }[]; profile: PreprodProfile }> {
  const seller = toSeller(asSettings(profile));
  let n = profile.nextReceiptNumber, prev = profile.lastUuid.trim();
  const built: { id: string; doc: PreprodDoc }[] = [];
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i];
    const at = new Date(now.getTime() - (receipts.length - i) * 1000);
    const issued = etaUtc(at);
    const lines: LineInput[] = r.lines.map(l => {
      const it = items.get(l.itemId);
      return {
        description: it?.name || l.name, internalCode: it?.internalCode || l.itemId,
        itemType: it?.itemType || (/^\d+$/.test(l.itemCode) ? "GS1" : "EGS"), itemCode: l.itemCode,
        unitType: it?.unitType || Defaults.unitEach, quantity: D(l.quantity), unitPrice: D(l.unitPrice), discountAmount: ZERO, taxes: l.taxes,
      };
    });
    const number = preprodNumber(profile.receiptPrefix, at, taken, rand);
    const b = await buildReceipt(seller, { receiptNumber: number, dateTimeIssuedUtc: issued, previousUuid: prev }, { type: "P" }, calculate(lines));
    built.push({ id: r.id, doc: { number, uuid: b.uuid, issued, json: b.json } });
    prev = b.uuid;
    n++;
  }
  return { built, profile: { ...profile, nextReceiptNumber: n, lastUuid: prev } };
}

/** ملف الرفع بنفس شكل ملفات الإيصالات الحقيقية: {"receipts":[...],"signatures":[]}. */
export function preprodFile(docs: readonly PreprodDoc[]): string {
  return '{"receipts":[' + docs.map(d => d.json).join(",") + '],"signatures":[]}';
}
