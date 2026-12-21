// كل صنف لازم يتباع بكود مسموح للبائع يستخدمه عند المصلحة:
//  - EGS ببادئة رقم تسجيله (اتعمل بطلب منه واتوافق عليه).
//  - GS1 (باركود) مسجل استخدامه ليه: طلب استخدام (code usage) اتوافق عليه، أو اتباع بيه في إيصال المصلحة قبلته.
//  - EGS بتاع مورد طلب استخدامه (code usage) اتوافق عليه.
// الصنف اللي مالوش كود مسموح: بنطلب استخدام الكود من مصدره نفسه، مش كود جديد:
// لو ليه باركود → طلب استخدام GS1، لو ليه كود EGS عند المورد → طلب استخدام كود المورد ده (EGS).
// غير كده البائع لازم يختار أو يطلب بنفسه (كود EGS جديد من صفحة الأصناف).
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
  /** نطلب استخدام كود EGS بتاع المورد ده. */
  | { state: "request_egs"; type: "EGS"; code: string }
  /** مفيش حاجة نطلبها لوحدنا. */
  | { state: "none"; type: string; code: string };

const isBarcode = (s: string) => /^\d{8,14}$/.test(s.trim());

/** الأكواد (GS1 أو EGS) اللي طلبات استخدامها (أو تسجيلها) اتوافق عليها. */
export function approvedCodes(requests: readonly CodeRequest[]): Set<string> {
  return new Set(requests.filter(r => r.status.toLowerCase() === "approved" && r.itemCode.trim()).map(r => r.itemCode.trim()));
}

// فهرس الطلبات بالكود (أول طلب لكل كود، زي find)، عشان فحص آلاف الأصناف ما ياخدش وقت
const indexes = new WeakMap<readonly CodeRequest[], Map<string, CodeRequest>>();
function requestFor(requests: readonly CodeRequest[], code: string): CodeRequest | undefined {
  let m = indexes.get(requests);
  if (!m) {
    m = new Map();
    for (const r of requests) { const k = r.itemCode.trim(); if (!m.has(k)) m.set(k, r); }
    indexes.set(requests, m);
  }
  return m.get(code);
}

/** حالة طلب قديم لنفس الكود (من البوابة أو من هنا): مستني أو مرفوض، أو null. */
function priorRequest(requests: readonly CodeRequest[], code: string): "waiting" | "rejected" | null {
  const r = requestFor(requests, code);
  if (!r) return null;
  const s = r.status.toLowerCase();
  return s === "rejected" ? "rejected" : s === "approved" ? null : "waiting";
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
 * requests: كل طلباتنا عند المصلحة (عشان ما نطلبش نفس الكود مرتين).
 * usable: أكواد مسموحة لك من غير ما تكون بادئتها رقم تسجيلك (GS1، أو EGS مورد اتوافق على استخدامه).
 */
export function codeState(item: CatalogItem, rin: string, usable: ReadonlySet<string>,
  pending: Record<string, string>, rejected: Record<string, string>, requests: readonly CodeRequest[]): CodeState {
  const code = item.itemCode.trim();
  if (item.itemType === "EGS" && (isOwnCode("EGS", code, rin) || (code && usable.has(code)))) return { state: "ok", type: "EGS", code };
  if (item.itemType === "GS1" && /^\d+$/.test(code) && usable.has(code)) return { state: "ok", type: "GS1", code };
  if (pending[item.id]) return { state: "waiting", type: /^\d+$/.test(pending[item.id]) ? "GS1" : "EGS", code: pending[item.id] };
  if (rejected[item.id]) {
    // كود EGS جديد اترفض (الطريقة القديمة) والصنف ليه كود مورد ما اتطلبش استخدامه: نطلب استخدام كود المورد
    const r = rejected[item.id], sup = supplierEgsOf(item, rin);
    const retry = isOwnCode("EGS", r, rin) && !barcodeOf(item) && sup && !requestFor(requests, sup);
    if (!retry) return { state: "rejected", type: /^\d+$/.test(r) ? "GS1" : "EGS", code: r };
  }
  const bc = barcodeOf(item);
  if (bc) {
    const prior = priorRequest(requests, bc);
    return prior ? { state: prior, type: "GS1", code: bc } : { state: "request_gs1", type: "GS1", code: bc };
  }
  const sup = supplierEgsOf(item, rin);
  if (sup) {
    const prior = priorRequest(requests, sup);
    return prior ? { state: prior, type: "EGS", code: sup } : { state: "request_egs", type: "EGS", code: sup };
  }
  return { state: "none", type: item.itemType, code };
}

/** الكود الحالي للصنف مسموح؟ (EGS بتاعك، أو GS1 / EGS مورد في usable) */
export function hasUsableCode(i: CatalogItem, rin: string, usable: ReadonlySet<string>): boolean {
  const c = i.itemCode.trim();
  if (!c) return false;
  if (i.itemType === "EGS") return isOwnCode("EGS", c, rin) || usable.has(c);
  return i.itemType === "GS1" && /^\d+$/.test(c) && usable.has(c);
}

/**
 * الأصناف اللي عليها كود EGS بتاع مورد مسموح لك تستخدمه (طلب استخدامه اتوافق عليه)، وكودها نفسه مش مسموح:
 * بتاخد كود المورد ده كودها (والكود القديم بيتنقل لأكواد الموردين). بيعدّل items، وبيرجع الأصناف اللي اتغيرت.
 */
export function linkUsableSupplierCodes(items: CatalogItem[], codes: Iterable<string>, rin: string, usable: ReadonlySet<string>): CatalogItem[] {
  const changed: CatalogItem[] = [];
  for (const code of codes) {
    const c = code.trim();
    if (!c.startsWith("EG-") || isOwnCode("EGS", c, rin) || items.some(i => i.itemType === "EGS" && i.itemCode.trim() === c)) continue;
    const it = items.find(i => supplierCodeList(i).includes(`EGS:${c}`) && !hasUsableCode(i, rin, usable));
    if (!it) continue;
    const old = it.itemCode.trim() ? `${it.itemType.toUpperCase()}:${it.itemCode.trim()}` : "";
    const next = { ...it, itemType: "EGS", itemCode: c, supplierCodes: [...new Set([...supplierCodeList(it), ...(old ? [old] : [])])].join(",") };
    items.splice(items.indexOf(it), 1, next);
    changed.push(next);
  }
  return changed;
}

/** سبب الطلب اللي بيتكتب للمصلحة (من غير بيانات تانية). */
export const GS1_REUSE_COMMENT = "صنف بنبيعه في الصيدلية بالباركود ده";
export const EGS_REUSE_COMMENT = "صنف بنشتريه من المورد بالكود ده وبنبيعه في الصيدلية";

/** جسم طلب استخدام كود موجود (PUT /api/v1.0/codetypes/requests/codeusages): GS1 أو EGS. */
export function codeUsageBody(codes: readonly { type: "GS1" | "EGS"; code: string }[]): { items: { codetype: string; itemCode: string; comment: string }[] } {
  return { items: codes.map(c => ({ codetype: c.type, itemCode: c.code.trim(), comment: c.type === "EGS" ? EGS_REUSE_COMMENT : GS1_REUSE_COMMENT })) };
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
