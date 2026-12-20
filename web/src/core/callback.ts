// إشعارات المصلحة (الـcallback): المصلحة بتنادي عنوان عندنا لما حالة إيصال أو فاتورة تتغير، بدل ما نسأل كل 10 دقايق.
// العنوان الأساسي اللي بيتكتب في بوابة المصلحة، والمصلحة بتزود عليه:
//   PUT /ping                           تأكيد إن العنوان شغال وقت التسجيل، والرد بنفس الـrin
//   PUT /notifications/receipts         الإيصالات: Received / Validated (Valid أو Invalid) / Cancelled
//   PUT /notifications/documents        الفواتير: document-received / -validated / -rejected / -cancelled
//   PUT /notifications/documentpackages حزمة مستندات جاهزة للتحميل (مش بنستخدمها، بنرد 200 وبس)
// كل نداء عليه Authorization: ApiKey <المفتاح> اللي اتكتب في البوابة، ولازم نرد 200، وإلا المصلحة بتعيد.
// https://sdk.invoicing.eta.gov.eg/ereceiptapi/09-receive-receipt-notifications
// https://sdk.invoicing.eta.gov.eg/api/16-receive-document-notifications/
// https://sdk.invoicing.eta.gov.eg/api/08-erp-ping/

/** المفتاح من هيدر Authorization: «ApiKey <المفتاح>». null لو الهيدر مش بالشكل ده. */
export function apiKeyOf(header: string | null | undefined): string | null {
  const m = /^\s*apikey\s+(\S.*?)\s*$/i.exec(header ?? "");
  return m ? m[1] : null;
}

/** مقارنة المفتاح من غير ما الوقت يكشف أي حاجة عنه: بنقارن بصمات SHA-256 بطول ثابت، كل البايتات. */
export async function sameKey(given: string, expected: string): Promise<boolean> {
  if (!expected) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map(s => crypto.subtle.digest("SHA-256", enc.encode(s))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

export interface NotificationMessage {
  type: string;
  uuid: string;
  submissionUuid: string;
  longId: string;
  internalId: string;
  status: string;
  packageId: string;
}

export interface Notification {
  deliveryId: string;
  type: string;
  count: number;
  messages: NotificationMessage[];
}

const str = (v: unknown, max = 300) => (typeof v === "string" || typeof v === "number" ? String(v).trim().slice(0, max) : "");

/** بيقرا جسم الإشعار. بيرمي Error لو مش بالشكل المتوقع (والرد ساعتها 400، فالمصلحة تعيد). */
export function parseNotification(body: unknown): Notification {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("الجسم لازم يبقى object");
  const o = body as Record<string, unknown>;
  const deliveryId = str(o.deliveryId, 200);
  if (!deliveryId) throw new Error("deliveryId ناقص");
  const raw = Array.isArray(o.message) ? o.message : [];
  if (raw.length > 5000) throw new Error("رسايل كتير قوي في نداء واحد");
  const messages = raw.filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null).map(m => ({
    type: str(m.type, 50),
    uuid: str(m.uuid, 100),
    submissionUuid: str(m.submissionUUID ?? m.submissionUuid, 100),
    longId: str(m.longId, 200),
    internalId: str(m.internalId, 50),
    status: str(m.status, 250),
    packageId: str(m.packageId, 100),
  }));
  const count = Number(o.count);
  return { deliveryId, type: str(o.type, 50), count: Number.isFinite(count) ? count : messages.length, messages };
}

export type ReceiptCallbackStatus = "submitted" | "valid" | "invalid" | "cancelled";

/** حالة الإيصال اللي الإشعار بيقولها. null = رسالة مش مفهومة (بنتجاهلها). */
export function receiptStatusOf(m: Pick<NotificationMessage, "type" | "status">): ReceiptCallbackStatus | null {
  const t = m.type.toLowerCase(), s = m.status.toLowerCase();
  if (t === "cancelled" || s === "cancelled") return "cancelled";
  if (t === "validated") return s === "valid" ? "valid" : s === "invalid" ? "invalid" : null;
  if (t === "received") return "submitted";
  return null;
}

/**
 * الحالة الجديدة تغلب القديمة؟ الإشعارات ممكن توصل متأخرة أو مكررة:
 * «اتلغى» ما بيرجعش، و«اتبعت» ما بيغطيش على Valid/Invalid.
 */
export function receiptStatusWins(current: string, next: ReceiptCallbackStatus): boolean {
  if (current === "cancelled") return false;
  if (next === "submitted") return ["", "submitted", "rejected", "needs_approval"].includes(current);
  return true;
}

/** حالة الفاتورة (Valid / Invalid / Rejected / Cancelled) زي ما البوابة بتكتبها. "" = مفيش حالة نهائية لسه. */
export function documentStatusOf(m: Pick<NotificationMessage, "type" | "status">): string {
  const t = m.type.toLowerCase(), s = m.status.toLowerCase();
  if (t === "document-cancelled" || s === "cancelled") return "Cancelled";
  if (t === "document-rejected" || s === "rejected") return "Rejected";
  if (s === "valid") return "Valid";
  if (s === "invalid") return "Invalid";
  return "";
}

/** رد الـping: نفس الـrin اللي وصل. لو رقمك متسجل في الإعدادات ومختلف، غلط في الإعداد (null = ارفض). */
export function pingReply(body: unknown, ownRin: string): { rin: string } | null {
  const rin = typeof body === "object" && body !== null ? str((body as Record<string, unknown>).rin, 50) : "";
  if (!rin) return null;
  if (ownRin.trim() && ownRin.trim() !== rin) return null;
  return { rin };
}
