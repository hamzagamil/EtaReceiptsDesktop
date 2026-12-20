// كل صنف لازم يتباع بكود مسموح للبائع يستخدمه عند المصلحة:
//  - EGS ببادئة رقم تسجيله (اتعمل بطلب منه واتوافق عليه).
//  - GS1 (باركود) مسجل استخدامه ليه: طلب استخدام (code usage) اتوافق عليه، أو اتباع بيه في إيصال المصلحة قبلته.
// الصنف اللي مالوش كود مسموح: لو ليه باركود → طلب استخدام GS1، لو ليه كود EGS عند المورد بس → طلب EGS جديد
// (نفس الـGPC بتاع كود المورد)، غير كده البائع لازم يختار أو يطلب بنفسه.
import { egsTail, isOwnCode, supplierCodeList, type CatalogItem } from "./catalog";
import type { CodeRequest } from "./codes";

export type CodeState =
  | { state: "ok"; type: string; code: string }
  /** طلب كود اتبعت ولسه عند المصلحة. */
  | { state: "waiting"; type: string; code: string }
  /** المصلحة رفضت الطلب: البائع يتصرف. */
  | { state: "rejected"; type: string; code: string }
  /** نطلب استخدام الباركود ده. */
  | { state: "request_gs1"; type: "GS1"; code: string }
  /** نطلب كود EGS جديد زي كود المورد ده. */
  | { state: "request_egs"; type: "EGS"; code: string }
  /** مفيش حاجة نطلبها لوحدنا. */
  | { state: "none"; type: string; code: string };

const isBarcode = (s: string) => /^\d{8,14}$/.test(s.trim());

/** أكواد GS1 اللي طلبات استخدامها (أو تسجيلها) اتوافق عليها. */
export function approvedGs1(requests: readonly CodeRequest[]): Set<string> {
  return new Set(requests.filter(r => r.status.toLowerCase() === "approved" && /^\d+$/.test(r.itemCode.trim())).map(r => r.itemCode.trim()));
}

/** الباركود اللي ممكن نطلب استخدامه للصنف: كوده لو GS1، وإلا باركود المورد، وإلا الكود الداخلي لو باركود. */
export function barcodeOf(item: CatalogItem): string {
  if (item.itemType === "GS1" && /^\d+$/.test(item.itemCode.trim())) return item.itemCode.trim();
  const fromSupplier = supplierCodeList(item).map(k => k.match(/^GS1:(\d{8,14})$/)?.[1]).find(Boolean);
  if (fromSupplier) return fromSupplier;
  return isBarcode(item.internalCode) ? item.internalCode.trim() : "";
}

/** كود EGS بتاع مورد مربوط بالصنف (عشان نطلب زيه). */
export function supplierEgsOf(item: CatalogItem, rin: string): string {
  const own = (c: string) => !!rin && c.startsWith(`EG-${rin}-`);
  if (item.itemType === "EGS" && egsTail(item.itemCode) && !own(item.itemCode.trim())) return item.itemCode.trim();
  return supplierCodeList(item).map(k => k.match(/^EGS:(EG-\d+-.+)$/)?.[1] ?? "").find(c => c && !own(c)) ?? "";
}

/**
 * حالة كود الصنف. pending/rejected: رقم الصنف → الكود اللي اتطلب (حالة طلبات الأكواد).
 * requests: كل طلباتنا عند المصلحة (عشان ما نطلبش نفس الكود مرتين). gs1Ok: أكواد GS1 مسموحة.
 */
export function codeState(item: CatalogItem, rin: string, gs1Ok: ReadonlySet<string>,
  pending: Record<string, string>, rejected: Record<string, string>, requests: readonly CodeRequest[]): CodeState {
  const code = item.itemCode.trim();
  if (item.itemType === "EGS" && isOwnCode("EGS", code, rin)) return { state: "ok", type: "EGS", code };
  if (item.itemType === "GS1" && /^\d+$/.test(code) && gs1Ok.has(code)) return { state: "ok", type: "GS1", code };
  if (pending[item.id]) return { state: "waiting", type: /^\d+$/.test(pending[item.id]) ? "GS1" : "EGS", code: pending[item.id] };
  if (rejected[item.id]) return { state: "rejected", type: /^\d+$/.test(rejected[item.id]) ? "GS1" : "EGS", code: rejected[item.id] };
  const bc = barcodeOf(item);
  if (bc) {
    // طلب قديم لنفس الباركود (من البوابة أو من هنا)
    const r = requests.find(x => x.itemCode.trim() === bc);
    if (r && r.status.toLowerCase() === "rejected") return { state: "rejected", type: "GS1", code: bc };
    if (r && r.status.toLowerCase() !== "approved") return { state: "waiting", type: "GS1", code: bc };
    return { state: "request_gs1", type: "GS1", code: bc };
  }
  const sup = supplierEgsOf(item, rin);
  if (sup) return { state: "request_egs", type: "EGS", code: sup };
  return { state: "none", type: item.itemType, code };
}

/** سبب الطلب اللي بيتكتب للمصلحة (من غير بيانات تانية). */
export const GS1_REUSE_COMMENT = "صنف بنبيعه في الصيدلية بالباركود ده";

/** جسم طلب استخدام كود (PUT /api/v1.0/codetypes/requests/codeusages). */
export function codeUsageBody(codes: readonly string[]): { items: { codetype: string; itemCode: string; comment: string }[] } {
  return { items: codes.map(c => ({ codetype: "GS1", itemCode: c, comment: GS1_REUSE_COMMENT })) };
}

/** تفاصيل كود المورد (GET /api/v1.0/codetypes/EGS/codes/:itemCode): كود الـGPC والأسماء. */
export function parseCodeDetails(json: string): { parentCode: string; codeName: string; codeNameAr: string } {
  const o = JSON.parse(json) as Record<string, unknown>;
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const hit = Object.keys(o).find(x => x.toLowerCase() === k.toLowerCase());
      if (hit && o[hit] != null && String(o[hit]).trim()) return String(o[hit]).trim();
    }
    return "";
  };
  return { parentCode: pick("parentItemCode", "ParentCodeLookupValue"), codeName: pick("codeName"), codeNameAr: pick("codeNameAr") };
}

/**
 * الاسم الإنجليزي لطلب كود EGS: لازم من غير ولا حرف عربي (المصلحة بترفضه).
 * بالترتيب: اسم الصنف أو أسماؤه التانية، اسم كود المورد عند المصلحة، وصف السطر في فاتورة المورد.
 * "" لو مفيش اسم إنجليزي حقيقي: الطلب ما بيتبعتش لوحده، والبائع بيكتب الاسم.
 */
export function englishNameFor(item: Pick<CatalogItem, "name" | "voiceAliases">, supplierCodeName = "", supplierDescriptions: readonly string[] = []): string {
  const latin = (s: string) => {
    const t = s.trim();
    return t && !/[\u0600-\u06FF]/.test(t) && /[A-Za-z]/.test(t) ? t : "";
  };
  const names = [item.name, ...item.voiceAliases.split(/[,،]/), supplierCodeName, ...supplierDescriptions];
  for (const n of names) { const x = latin(n); if (x) return x.slice(0, 200); }
  return "";
}

/** سطر في ملخص الطلبات اللي اتعملت لوحدها. code = الكود اللي اتطلب (بتاعك)، أو فاضي لو الطلب ما اتعملش. */
export interface AutoCodeLog {
  at: string; itemId: string; name: string; type: "GS1" | "EGS"; code: string;
  /** needs_input: محتاج منك حاجة (زي الاسم الإنجليزي) قبل ما الطلب يتبعت. */
  result: "sent" | "already" | "failed" | "needs_input"; note: string;
}
