// الإيصالات التجريبية بصيغة مستند المصلحة (Receipt v1.2)، للرفع على البيئة التجريبية بتاعة المصلحة (preprod) بس.
// كل حاجة هنا لوحدها عن الإيصالات الحقيقية:
//  - بيانات بائع البيئة التجريبية (profile) لوحدها، وسيريال جهازها لازم يختلف عن سيريال جهازك الحقيقي.
//  - بادئة أرقام لوحدها (لازم تختلف عن بادئة إيصالاتك)، وعدّاد وسلسلة UUID لوحدهم.
//  - المستند بيتحفظ جوه الإيصال التجريبي نفسه (practice_receipts)، عمره ما بيدخل جدول الإيصالات ولا الـZIP ولا الإرسال.
import { defaultSettings, settingsProblems, toSeller, type AppSettings, type CatalogItem } from "./catalog";
import { buildReceipt, calculate, etaUtc, receiptNumber } from "./eta";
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

/** البداية: نفس بيانات البائع، من غير سيريال الجهاز (سيريال البيئة التجريبية)، وبادئة PRAC-. */
export function defaultPreprodProfile(s: AppSettings): PreprodProfile {
  const p = Object.fromEntries(sellerKeys.map(k => [k, s[k]])) as Pick<AppSettings, typeof sellerKeys[number]>;
  return { ...p, deviceSerialNumber: "", receiptPrefix: "PRAC-", nextReceiptNumber: 1, lastUuid: "" };
}

export function cleanPreprodProfile(v: Partial<PreprodProfile>, base: PreprodProfile): PreprodProfile {
  const out = { ...base };
  for (const k of sellerKeys) if (typeof v[k] === "string") out[k] = v[k]!;
  if (v.nextReceiptNumber !== undefined) out.nextReceiptNumber = Math.max(1, Math.floor(Number(v.nextReceiptNumber) || 1));
  if (typeof v.lastUuid === "string") out.lastUuid = v.lastUuid.trim();
  return out;
}

const asSettings = (p: PreprodProfile): AppSettings => ({ ...defaultSettings(), ...p, firstPreviousUuid: p.lastUuid, chainPreviousUuid: true });

/** اللي ناقص أو غلط. production: إعداداتك الحقيقية (عشان البيئة التجريبية ما تاخدش جهازك ولا أرقامك). */
export function preprodProblems(p: PreprodProfile, production: AppSettings): string[] {
  const out = settingsProblems(asSettings(p));
  if (p.deviceSerialNumber.trim() && p.deviceSerialNumber.trim() === production.deviceSerialNumber.trim())
    out.push("سيريال الجهاز ده هو سيريال جهازك الحقيقي: اكتب سيريال جهاز البيئة التجريبية اللي اتسجل على preprod");
  if (p.receiptPrefix.trim() === production.receiptPrefix.trim())
    out.push("بادئة الرقم لازم تختلف عن بادئة إيصالاتك الحقيقية");
  return out;
}

/**
 * بيعمل مستندات المصلحة للإيصالات التجريبية دي بالترتيب: رقم من عدّاد البيئة التجريبية، والـpreviousUUID = اللي قبله
 * في سلستها. الوقت: دلوقتي (ثانية بين كل إيصال والتاني، ومفيش وقت في المستقبل). بيرجع المستندات والـprofile بعد ما العدّاد زاد.
 */
export async function buildPreprod(profile: PreprodProfile, receipts: readonly PracticeReceipt[], items: ReadonlyMap<string, CatalogItem>, now = new Date()):
  Promise<{ built: { id: string; doc: PreprodDoc }[]; profile: PreprodProfile }> {
  const seller = toSeller(asSettings(profile));
  let n = profile.nextReceiptNumber, prev = profile.lastUuid.trim();
  const built: { id: string; doc: PreprodDoc }[] = [];
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i];
    const issued = etaUtc(new Date(now.getTime() - (receipts.length - i) * 1000));
    const lines: LineInput[] = r.lines.map(l => {
      const it = items.get(l.itemId);
      return {
        description: it?.name || l.name, internalCode: it?.internalCode || l.itemId,
        itemType: it?.itemType || (/^\d+$/.test(l.itemCode) ? "GS1" : "EGS"), itemCode: l.itemCode,
        unitType: it?.unitType || Defaults.unitEach, quantity: D(l.quantity), unitPrice: D(l.unitPrice), discountAmount: ZERO, taxes: l.taxes,
      };
    });
    const number = receiptNumber(profile.receiptPrefix.trim(), n);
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
