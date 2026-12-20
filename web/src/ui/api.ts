// نداءات الـAPI. أي رد فيه error بيتحول لـException برسالته.
import type { AppSettings, CatalogItem } from "../core/catalog";
import type { ReceiptRecord } from "../core/model";

export type Receipt = ReceiptRecord & { seq: number };
export interface ReceiptStats { total: number; pending: number; oldestPending: string | null }
export interface PortalView {
  url: string; title: string; screenshot: string; loggedIn: boolean; message: string;
  fields: { ref: string; kind: string; label: string; value: string }[];
  actions: { ref: string; text: string }[];
}
export interface SyncJob {
  phase: "search" | "recent" | "lines" | "done" | "failed"; message: string; errors: string[];
  found: number; added: number; linesDone: number; linesFailed: number; linesTotal: number; startedAt: string; finishedAt: string;
}
export interface PortalStatus {
  session: { startedAt: string } | null; auth: { capturedAt: string; apiBase: string } | null; job: SyncJob | null;
}
export interface ReceivedResponse {
  invoices: { uuid: string; internalId: string; issuerName: string; dateTimeIssued: string; total: string; status: string; kind: number; lines: number | null; valid: boolean }[];
  stock: { itemId: string | null; key: string; name: string; received: string; sold: string; remaining: string; problems: boolean }[];
  lastSync: string;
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

  issue: (body: {
    lines: { itemId: string; quantity: string; unitPrice?: string | null; discount?: string | null }[];
    buyer: { name?: string; mobileNumber?: string }; paymentMethod: string; savePrices: boolean;
  }) => call<ReceiptRecord>("POST", "/receipts", body),
  receipts: (before?: number) => call<{ receipts: Receipt[]; stats: ReceiptStats }>("GET", "/receipts" + (before ? `?before=${before}` : "")),
  receipt: (uuid: string) => call<Receipt>("GET", `/receipts/${encodeURIComponent(uuid)}`),
  checkChain: () => call<{ count: number; problems: string[] }>("GET", "/receipts/check-chain"),

  zips: () => call<{ zips: { name: string; receipts: number; exportedAt: string }[]; stats: ReceiptStats }>("GET", "/zips"),
  makeZips: () => call<{ zips: { name: string; receipts: number; files: number }[] }>("POST", "/zips"),
  returnZip: (name: string) => call<{ returned: number }>("POST", `/zips/${encodeURIComponent(name)}/return`),
  zipUrl: (name: string) => `/api/zips/${encodeURIComponent(name)}`,

  portalStatus: () => call<PortalStatus>("GET", "/portal/status"),
  portalOpen: () => call<PortalView>("POST", "/portal/open"),
  portalAct: (body: { fields?: Record<string, string>; action?: string | null; goto?: string | null }) => call<PortalView>("POST", "/portal/act", body),
  portalClose: () => call<{ ok: true }>("POST", "/portal/close"),
  portalForget: () => call<{ ok: true }>("POST", "/portal/forget"),

  received: () => call<ReceivedResponse>("GET", "/received"),
  syncStart: (from: string) => call<SyncJob>("POST", "/received/sync", { from }),
  syncStep: () => call<SyncJob>("POST", "/received/sync/step"),
  syncCancel: () => call<SyncJob | null>("POST", "/received/sync/cancel"),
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
