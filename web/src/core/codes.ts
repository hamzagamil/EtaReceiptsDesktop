// طلب كود EGS جديد من المصلحة (Create EGS Code Usage) ومتابعة الطلبات (Search my EGS code usage requests).
// https://sdk.invoicing.eta.gov.eg/api/09-create-egs-code-usage/  POST /api/v1.0/codetypes/requests/codes
// https://sdk.invoicing.eta.gov.eg/api/10-search-my-egs-code-usage-requests/  GET /api/v1.0/codetypes/requests/my
// https://sdk.invoicing.eta.gov.eg/api/12-search-published-codes/  GET /api/v1.0/codetypes/:codeType/codes
// الطلب بيروح لموظفين المصلحة يوافقوا عليه؛ الكود ما ينفعش في الإيصالات غير بعد الموافقة.
import type { CatalogItem } from "./catalog";

export interface EgsRequestInput {
  itemCode: string;
  /** كود GPC مستوى 4 (Brick)، 8 أرقام. */
  parentCode: string;
  codeName: string;
  codeNameAr: string;
  /** YYYY-MM-DD أو تاريخ ووقت UTC. */
  activeFrom: string;
  description?: string;
  descriptionAr?: string;
  requestReason?: string;
}

/** الحاجات الغلط في الطلب، فاضية لو تمام. */
export function egsRequestProblems(r: EgsRequestInput, rin: string): string[] {
  const p: string[] = [];
  const prefix = `EG-${rin.trim()}-`;
  if (!rin.trim()) p.push("رقم التسجيل الضريبي فاضي في الإعدادات");
  else if (!r.itemCode.startsWith(prefix) || r.itemCode.length <= prefix.length) p.push(`الكود لازم يبدأ بـ ${prefix}`);
  else if (egsNumber(rin, r.itemCode) === null) p.push("الجزء بعد رقم التسجيل لازم يكون رقم داخلي (أرقام بس)");
  if (!/^\d{8}$/.test(r.parentCode.trim())) p.push("اختار كود GPC (مستوى 4، 8 أرقام)");
  if (!r.codeName.trim()) p.push("الاسم بالإنجليزي فاضي");
  else if (/[\u0600-\u06FF]/.test(r.codeName)) p.push("الاسم الإنجليزي فيه حروف عربي");
  if (!r.codeNameAr.trim()) p.push("الاسم بالعربي فاضي");
  if (!toUtc(r.activeFrom)) p.push("تاريخ البداية مش صحيح");
  return p;
}

const toUtc = (s: string): string | null => {
  const t = s.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return `${t}T00:00:00Z`;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(t) ? t : null;
};

/** جسم الطلب زي ما المصلحة عايزاه بالظبط (الحقول الاختيارية الفاضية مش بتتبعت). */
export function egsRequestBody(r: EgsRequestInput): { items: Record<string, string>[] } {
  const item: Record<string, string> = {
    codeType: "EGS", parentCode: r.parentCode.trim(), itemCode: r.itemCode.trim(),
    codeName: r.codeName.trim(), codeNameAr: r.codeNameAr.trim(), activeFrom: toUtc(r.activeFrom) ?? r.activeFrom,
  };
  for (const k of ["description", "descriptionAr", "requestReason"] as const) if (r[k]?.trim()) item[k] = r[k]!.trim();
  return { items: [item] };
}

const isArabic = (s: string) => /[\u0600-\u06FF]/.test(s);

/** الرقم الداخلي في كود EG-رقم التسجيل-رقم، أو null لو الكود مش بتاع رقم التسجيل ده أو آخره مش رقم. */
export function egsNumber(rin: string, code: string): number | null {
  const prefix = `EG-${rin.trim()}-`, c = code.trim();
  if (!rin.trim() || !c.startsWith(prefix)) return null;
  const tail = c.slice(prefix.length);
  return /^\d{1,12}$/.test(tail) ? Number(tail) : null;
}

/** أول رقم بنبدأ منه لو مفيش أكواد قبل كده. */
export const EGS_FIRST = 1001;

/**
 * الرقم الداخلي الجاي لكود EGS جديد: أكبر من كل رقم استخدمته قبل كده، في أكوادك (المعتمدة والمتسجلة في الأصناف)،
 * وفي كل طلب اتبعت (مستني أو اتوافق عليه أو اترفض)، وفي آخر رقم اتحجز. كده الرقم عمره ما يتكرر حتى لو الطلب اترفض.
 */
export function nextEgsNumber(rin: string, usedCodes: Iterable<string>, lastReserved = 0): number {
  let max = Math.max(EGS_FIRST - 1, lastReserved);
  for (const c of usedCodes) { const n = egsNumber(rin, c); if (n !== null && n > max) max = n; }
  return max + 1;
}

/** كل أكواد EGS اللي اتشافت: أكواد الأصناف وكل الطلبات (عشان الرقم ما يتكررش). */
export function usedEgsCodes(items: readonly Pick<CatalogItem, "itemType" | "itemCode">[], requests: readonly { itemCode: string }[] = [], extra: Iterable<string> = []): string[] {
  return [...items.filter(i => i.itemType === "EGS").map(i => i.itemCode), ...requests.map(r => r.itemCode), ...extra].map(c => c.trim()).filter(Boolean);
}

/**
 * طلب جاهز من الصنف: الكود EG-رقم التسجيل-رقم داخلي جديد (next من السيرفر، وإلا من الأصناف)،
 * والاسم في الخانة اللي تناسب لغته. الباقي البائع يكمّله ويراجعه.
 */
export function suggestEgsRequest(item: CatalogItem, rin: string, items: readonly CatalogItem[], today: string, parentCode = "", next?: number): EgsRequestInput {
  const n = next ?? nextEgsNumber(rin, usedEgsCodes(items));
  const names = [item.name, ...item.voiceAliases.split(/[,،]/)].map(s => s.trim()).filter(Boolean);
  return {
    itemCode: `EG-${rin.trim()}-${n}`, parentCode,
    codeName: names.find(n => !isArabic(n)) ?? "",
    codeNameAr: names.find(isArabic) ?? "",
    activeFrom: today, description: "", descriptionAr: "", requestReason: "صنف بنبيعه في الصيدلية",
  };
}

export interface CodeRequest {
  requestId: string; itemCode: string; codeName: string; status: string; requestType: string;
  parentItemCode: string; parentName: string; created: string; active: boolean;
}

const ci = (o: Record<string, unknown>, ...keys: string[]): unknown => {
  for (const k of keys) {
    const hit = Object.keys(o).find(x => x.toLowerCase() === k.toLowerCase());
    if (hit !== undefined && o[hit] !== null && o[hit] !== undefined && o[hit] !== "") return o[hit];
  }
  return undefined;
};
const str = (v: unknown) => (v === undefined ? "" : String(v));

/** مصفوفة الرد: لوحدها، أو جوه result/data/items. */
function rows(json: string): Record<string, unknown>[] {
  const root = JSON.parse(json) as unknown;
  if (Array.isArray(root)) return root as Record<string, unknown>[];
  if (root && typeof root === "object") {
    const r = ci(root as Record<string, unknown>, "result", "data", "items", "codes", "value");
    if (Array.isArray(r)) return r as Record<string, unknown>[];
  }
  return [];
}

export function parseCodeRequests(json: string): CodeRequest[] {
  return rows(json).map(x => ({
    requestId: str(ci(x, "codeUsageRequestID", "codeUsageRequestId", "requestId", "id")),
    itemCode: str(ci(x, "itemCode", "codeLookupValue")),
    codeName: str(ci(x, "codeName", "codeNamePrimaryLang", "codeNameSecondaryLang")),
    status: str(ci(x, "status")),
    requestType: str(ci(x, "requestType")),
    parentItemCode: str(ci(x, "parentItemCode", "parentCodeLookupValue")),
    parentName: str(ci(x, "parentCodeNameSecondaryLang", "parentCodeNamePrimaryLang")),
    created: str(ci(x, "requestCreationDateTimeUtc", "createdDateTimeUtc")),
    active: ci(x, "active") !== false,
  })).filter(r => r.itemCode);
}

export interface GpcCode { code: string; name: string; nameAr: string; level: string }

/** نتايج Search Published Codes (أكواد GPC). */
export function parseGpc(json: string): GpcCode[] {
  return rows(json).map(x => ({
    code: str(ci(x, "codeLookupValue", "itemCode", "code")),
    name: str(ci(x, "codeNamePrimaryLang", "codeName", "name")),
    nameAr: str(ci(x, "codeNameSecondaryLang", "codeNameAr", "nameAr")),
    level: str(ci(x, "codeTypeLevelNamePrimaryLang", "levelName", "codeTypeLevelNameSecondaryLang")),
  })).filter(g => /^\d{8}$/.test(g.code));
}

/** أكواد GPC اللي البائع استخدمها قبل كده في طلباته (أسهل اختيار، والمصلحة قبلتها). */
export function usedParents(requests: readonly CodeRequest[]): GpcCode[] {
  const seen = new Map<string, GpcCode & { n: number }>();
  for (const r of requests) {
    if (!/^\d{8}$/.test(r.parentItemCode) || r.status.toLowerCase() === "rejected") continue;
    const g = seen.get(r.parentItemCode) ?? { code: r.parentItemCode, name: r.parentName, nameAr: "", level: "Brick", n: 0 };
    g.n++;
    seen.set(r.parentItemCode, g);
  }
  return [...seen.values()].sort((a, b) => b.n - a.n).map(({ n: _n, ...g }) => g);
}

/** رسالة الغلط من رد المصلحة (الـAPI بيرد 200 أحياناً وفيه error). null لو مفيش غلط. */
export function etaError(json: string): string | null {
  let root: unknown;
  try { root = JSON.parse(json); } catch { return null; }
  if (!root || typeof root !== "object" || Array.isArray(root)) return null;
  const e = ci(root as Record<string, unknown>, "error");
  if (!e) return null;
  if (typeof e === "string") return e;
  const o = e as Record<string, unknown>;
  const details = ci(o, "details");
  const more = Array.isArray(details) ? details.map(d => (d && typeof d === "object" ? str(ci(d as Record<string, unknown>, "message")) : str(d))).filter(Boolean) : [];
  return [str(ci(o, "message", "code")), ...more].filter(Boolean).join(": ");
}

/**
 * لما طلب يتوافق عليه: الصنف اللي طلبناه له بياخد الكود. المستني: {itemId → الكود المطلوب}.
 * بيرجع الأصناف اللي اتغيرت، والطلبات اللي اتشالت من المستني (اتوافق عليها أو اترفضت).
 */
export function applyApprovals(items: CatalogItem[], pending: Record<string, string>, requests: readonly CodeRequest[]):
  { changed: CatalogItem[]; done: Record<string, string>; rejected: Record<string, string> } {
  const changed: CatalogItem[] = [], done: Record<string, string> = {}, rejected: Record<string, string> = {};
  for (const [itemId, code] of Object.entries(pending)) {
    const r = requests.find(x => x.itemCode === code);
    if (!r) continue;
    const st = r.status.toLowerCase();
    if (st === "rejected") { rejected[itemId] = code; continue; }
    if (st !== "approved") continue;
    done[itemId] = code;
    const it = items.find(i => i.id === itemId);
    if (!it || items.some(i => i.id !== itemId && i.itemCode.trim() === code)) continue;
    const old = it.itemCode.trim() ? `${it.itemType.toUpperCase()}:${it.itemCode.trim()}` : "";
    const codes = [...new Set([...it.supplierCodes.split(",").map(s => s.trim()).filter(Boolean), ...(old ? [old] : [])])];
    // طلب استخدام باركود (GS1) أو كود EGS بتاع مورد، أو كود EGS جديد
    // (كود EGS المورد بيفضل في أكواد الموردين عشان فواتير الشراء تتربط بالصنف)
    const type = /^\d+$/.test(code) ? "GS1" : "EGS";
    const next = { ...it, itemType: type, itemCode: code, supplierCodes: codes.filter(k => k !== `GS1:${code}`).join(",") };
    items.splice(items.indexOf(it), 1, next);
    changed.push(next);
  }
  return { changed, done, rejected };
}
