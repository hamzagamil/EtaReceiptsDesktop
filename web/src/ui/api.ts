import type { HeldReceipt } from "../core/held";
import type { AutoCodeLog } from "../core/autocodes";
import type { CodeRequest, EgsRequestInput, GpcCode } from "../core/codes";
// نداءات الـAPI. أي رد فيه error بيتحول لـException برسالته.
import type { AppSettings, CatalogItem } from "../core/catalog";
import type { ReceiptRecord, TaxRule } from "../core/model";
import type { ReceivedInvoice } from "../core/portal";

export type Receipt = ReceiptRecord & { seq: number; etaStatus?: string; etaErrors?: string[] };
export interface EtaSubmitStatus { configured: boolean; using: "pos" | "erp" | null; autoSubmit: boolean; serial: string; pending: number; late: number; counts: Record<string, number> }
export interface ReceiptStats { total: number; pending: number; oldestPending: string | null }
export interface SyncJob {
  phase: "search" | "recent" | "lines" | "done" | "failed"; message: string; errors: string[];
  found: number; added: number; linesDone: number; linesFailed: number; linesTotal: number; startedAt: string; finishedAt: string;
}
export interface EtaStatus { configured: boolean; apiBase: string; job: SyncJob | null }
export interface EtaTest { ok: boolean; status: number; ms: number; message: string }
export interface ReceivedResponse {
  invoices: { uuid: string; internalId: string; issuerName: string; dateTimeIssued: string; total: string; status: string; kind: number; lines: number | null; valid: boolean }[];
  stock: { itemId: string | null; key: string; name: string; received: string; sold: string; remaining: string; problems: boolean }[];
  lastSync: string;
}
export interface ReceivedDetail extends ReceivedInvoice {
  lines: (ReceivedInvoice["lines"][number] & { goods: boolean; item: { id: string; name: string; unitPrice: string; taxes: TaxRule[] } | null })[];
}
export interface CodeRequestsResponse {
  requests: CodeRequest[]; pending: Record<string, string>; rejected: Record<string, string>; refreshedAt: string;
  parents: GpcCode[]; linked: string[]; added: number;
  /** الرقم الداخلي الجاي لكود EGS جديد (null من غير رقم تسجيل). */
  nextNumber: number | null;
  /** كود GPC الافتراضي من الإعدادات (الأدوية). */
  defaultGpc: string;
}
export interface SettingsResponse { settings: AppSettings; problems: string[]; nextPreviousUuid: string }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch("/api" + path, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* مش JSON */ }
  if (!res.ok) throw new Error((data as { error?: string } | null)?.error ?? `الخادم رد بـ${res.status}`);
  return data as T;
}

export interface EtaNotifications {
  pendingDocs: number;
  last: { kind: string; count: number; receivedAt: string; result: Record<string, number> }[];
}

/** عدد الأصناف حسب حالة كودها. */
export interface CodesSummary {
  total: number; ok: number; waiting: number; rejected: number; request_gs1: number; request_egs: number; none: number;
  /** من اللي محتاجة طلب: فشلت في آخر 24 ساعة (ما بتتعادش لوحدها لحد بكرة). */
  failedToday: number;
}

export const api = {
  settings: () => call<SettingsResponse>("GET", "/settings"),
  saveSettings: (s: AppSettings) => call<SettingsResponse>("PUT", "/settings", s),
  importReceipt: (text: string, importItems: boolean) => call<SettingsResponse & {
    itemsAdded: number; itemsInReceipt: number; uuid: string; receiptNumber: string; status: string; uuidVerified: boolean;
  }>("POST", "/settings/import", { text, importItems }),

  items: () => call<{ items: CatalogItem[]; sold: Record<string, string>; remaining: Record<string, string> }>("GET", "/items"),
  createItem: (i: Partial<CatalogItem>) => call<CatalogItem>("POST", "/items", i),
  updateItem: (i: CatalogItem) => call<CatalogItem>("PUT", `/items/${encodeURIComponent(i.id)}`, i),
  deleteItem: (id: string) => call<{ ok: true }>("DELETE", `/items/${encodeURIComponent(id)}`),
  fixCodes: () => call<{ merged: { from: string; into: string; code: string }[]; changed: { name: string; code: string; type: string }[]; needCode: { id: string; name: string }[] }>("POST", "/items/fix-codes"),
  codeRequests: (refresh = false) => call<CodeRequestsResponse>("GET", "/codes/requests" + (refresh ? "?refresh=1" : "")),
  gpc: (q: string) => call<{ results: GpcCode[]; tried: string[] }>("GET", `/codes/gpc?q=${encodeURIComponent(q)}`),
  requestCode: (itemId: string, request: EgsRequestInput) => call<{ ok: true; sent: unknown; response: string }>("POST", "/codes/requests", { itemId, request }),
  mergeItem: (id: string, target: string) => call<CatalogItem>("POST", `/items/${encodeURIComponent(id)}/merge-into/${encodeURIComponent(target)}`),
  unlinkItem: (id: string, code: string) => call<{ item: CatalogItem; restored: CatalogItem }>("POST", `/items/${encodeURIComponent(id)}/unlink`, { code }),

  issue: (body: {
    lines: { itemId: string; quantity: string; unitPrice?: string | null; discount?: string | null }[];
    buyer: { name?: string; mobileNumber?: string }; paymentMethod: string; savePrices: boolean;
  }) => call<ReceiptRecord | { held: HeldReceipt }>("POST", "/receipts", body),
  /** إيصال مستني أكواد EGS: بيتصدر لوحده لما المصلحة توافق على الأكواد. */
  holdReceipt: (body: {
    lines: { itemId: string; quantity: string; unitPrice?: string | null; discount?: string | null }[];
    buyer: { name?: string; mobileNumber?: string }; paymentMethod: string; savePrices: boolean;
  }) => call<HeldReceipt>("POST", "/receipts/hold", body),
  heldReceipts: () => call<{ open: HeldReceipt[]; issued: HeldReceipt[] }>("GET", "/receipts/held"),
  checkHeld: () => call<{ checked: number; issued: string[]; needAction: number; sent?: number }>("POST", "/receipts/held/check"),
  retryHeld: (id: string) => call<{ checked: number; issued: string[]; needAction: number; sent?: number }>("POST", `/receipts/held/${encodeURIComponent(id)}/retry`),
  cancelHeld: (id: string) => call<{ ok: true }>("POST", `/receipts/held/${encodeURIComponent(id)}/cancel`),
  receipts: (before?: number) => call<{ receipts: Receipt[]; stats: ReceiptStats }>("GET", "/receipts" + (before ? `?before=${before}` : "")),
  receipt: (uuid: string) => call<Receipt>("GET", `/receipts/${encodeURIComponent(uuid)}`),
  checkChain: () => call<{ count: number; problems: string[] }>("GET", "/receipts/check-chain"),

  etaSubmitStatus: () => call<EtaSubmitStatus>("GET", "/eta/submit/status"),
  /** uuids: إيصالات معينة تتبعت تاني (اللي اترفضت أو Invalid)؛ من غيرها كل اللي لسه ما اتبعتش. */
  etaSubmit: (uuids?: string[]) => call<{ sent: number; accepted: number; rejected: number; needApproval: number; stopped: string | null }>("POST", "/eta/submit", uuids ? { uuids } : {}),
  etaApprovals: () => call<{ receipts: { uuid: string; receiptNumber: string; issuedUtc: string; totalAmount: string; summary: string; reasons: string[] }[] }>("GET", "/eta/submit/approvals"),
  autoCodesLog: (day?: string) => call<{ day: string; entries: AutoCodeLog[] }>("GET", "/codes/auto-log" + (day ? `?day=${day}` : "")),
  autoRequestNow: () => call<{ entries: AutoCodeLog[] }>("POST", "/codes/auto-request"),
  /** دورة طلبات الاستخدام لكل الأصناف (لحد 25 في النداء). first: يحدّث حالة الطلبات من المصلحة الأول. */
  requestAllCodes: (first: boolean) => call<{ entries: AutoCodeLog[]; remaining: number; remainingGs1: number; remainingEgs: number }>("POST", "/codes/request-all" + (first ? "?first=1" : "")),
  codesSummary: () => call<CodesSummary>("GET", "/codes/summary"),
  etaSubmitCheck: () => call<{ checked: number; valid: number; invalid: number; waiting: number }>("POST", "/eta/submit/check"),
  zips: () => call<{ zips: { name: string; receipts: number; exportedAt: string }[]; stats: ReceiptStats }>("GET", "/zips"),
  makeZips: () => call<{ zips: { name: string; receipts: number; files: number }[] }>("POST", "/zips"),
  returnZip: (name: string) => call<{ returned: number }>("POST", `/zips/${encodeURIComponent(name)}/return`),
  zipUrl: (name: string) => `/api/zips/${encodeURIComponent(name)}`,

  etaStatus: () => call<EtaStatus>("GET", "/eta/status"),
  etaNotifications: () => call<EtaNotifications>("GET", "/eta/notifications"),
  etaTest: () => call<EtaTest>("POST", "/eta/test"),

  received: () => call<ReceivedResponse>("GET", "/received"),
  syncStart: (from: string) => call<SyncJob>("POST", "/received/sync", { from }),
  syncStep: () => call<SyncJob>("POST", "/received/sync/step"),
  syncCancel: () => call<SyncJob | null>("POST", "/received/sync/cancel"),
  receivedDetail: (uuid: string) => call<ReceivedDetail>("GET", `/received/${encodeURIComponent(uuid)}`),
  savePrices: (updates: { itemId: string; unitPrice: string }[]) => call<{ updated: number }>("POST", "/items/prices", { updates }),
};

/** تاريخ UTC بتاع المصلحة → وقت محلي مقروء. */
export function localTime(utc: string): string {
  const d = new Date(utc);
  if (isNaN(d.getTime())) return utc;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** بحث عربي مرن: بيوحّد الألف والياء والتاء المربوطة والأرقام. */
export function normalize(s: string): string {
  return s.toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/ؤ/g, "و").replace(/ئ/g, "ي")
    .replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 0x660))
    .replace(/\s+/g, " ").trim();
}

export function matches(text: string, query: string): boolean {
  const words = normalize(query).split(" ").filter(Boolean);
  const t = normalize(text);
  return words.every(w => t.includes(w));
}
