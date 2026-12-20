// رفع الإيصالات مباشرة للمصلحة (e-Receipt API) ومتابعة حالتها:
//  - POST /api/v1/receiptsubmissions بنفس جسم ملفات الـZIP: {"receipts":[...],"signatures":[]}
//    الرد 202: submissionUUID + acceptedDocuments (اتقبلت للمراجعة) + rejectedDocuments (اترفضت على طول، بسببها).
//  - GET /api/v1/receiptsubmissions/{submissionUuid}/details: حالة كل إيصال Valid / Invalid / Cancelled وغلطاته.
// هنا قراية الردود بس (من غير شبكة)؛ الاتصال في worker/eta-receipts.ts.

/** حالة الإيصال عند المصلحة. "" = لسه ما اتبعتش مباشرة. */
export type EtaReceiptStatus = "" | "submitted" | "valid" | "invalid" | "cancelled" | "rejected" | "needs_approval";

export interface SubmitResult {
  submissionUuid: string;
  accepted: { uuid: string; receiptNumber: string; longId: string }[];
  rejected: { uuid: string; receiptNumber: string; errors: string[] }[];
}

export interface SubmissionDetails {
  /** InProgress / Valid / Invalid */
  status: string;
  errors: string[];
  receipts: { uuid: string; receiptNumber: string; status: EtaReceiptStatus; longId: string; errors: string[] }[];
  totalPages: number;
}

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? v as J : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** الحقل بأي حالة حروف (المصلحة مش ثابتة: submissionUUID و submissionuuid). */
const get = (o: J, ...keys: string[]): unknown => {
  for (const k of keys) {
    const hit = Object.keys(o).find(x => x.toLowerCase() === k.toLowerCase());
    if (hit !== undefined && o[hit] != null) return o[hit];
  }
  return undefined;
};
const str = (v: unknown) => (v == null ? "" : String(v));

/**
 * غلطة المصلحة → سطور مفهومة. بتيجي بشكلين: Error {message, target, propertyPath, details[]}
 * أو Submission Error {error, errorAr, errorCode, propertyPath, innerError}. بنفضّل العربي، وبنضيف مكان الغلطة.
 */
export function errorLines(e: unknown): string[] {
  const o = obj(e);
  if (typeof e === "string") return e.trim() ? [e.trim()] : [];
  const text = str(get(o, "errorAr")) || str(get(o, "error")) || str(get(o, "message"));
  const where = str(get(o, "propertyPath")) || "";
  const code = str(get(o, "errorCode"));
  const own = text ? [`${text}${where ? ` (${where})` : ""}${code && !text.includes(code) ? ` [${code}]` : ""}`] : [];
  const nested = [...arr(get(o, "details")), ...(get(o, "innerError") ? [get(o, "innerError")] : [])].flatMap(errorLines);
  // الرسالة العامة ("Validation failed") مالهاش لازمة لو التفاصيل موجودة
  return nested.length && own.length && /^(one or more|validation|bad ?structure)/i.test(text) ? nested : [...own, ...nested];
}

export function parseSubmitResponse(body: string): SubmitResult {
  const o = obj(JSON.parse(body));
  return {
    submissionUuid: str(get(o, "submissionUUID", "submissionUuid", "submissionId")),
    accepted: arr(get(o, "acceptedDocuments")).map(obj).map(d => ({
      uuid: str(get(d, "uuid")), receiptNumber: str(get(d, "receiptNumber")), longId: str(get(d, "longId")),
    })),
    rejected: arr(get(o, "rejectedDocuments")).map(obj).map(d => ({
      uuid: str(get(d, "uuid")), receiptNumber: str(get(d, "receiptNumber")), errors: errorLines(get(d, "error")),
    })),
  };
}

const STATUS: Record<string, EtaReceiptStatus> = { valid: "valid", invalid: "invalid", cancelled: "cancelled", canceled: "cancelled", submitted: "submitted", inprogress: "submitted" };

export function parseSubmissionDetails(body: string): SubmissionDetails {
  const o = obj(JSON.parse(body));
  return {
    status: str(get(o, "status")),
    errors: arr(get(o, "submissionErrors")).flatMap(errorLines),
    receipts: arr(get(o, "receipts")).map(obj).map(r => ({
      uuid: str(get(r, "uuid")),
      receiptNumber: str(get(r, "receiptNumber")),
      status: STATUS[str(get(r, "status")).toLowerCase()] ?? "submitted",
      longId: str(get(r, "longId")),
      // كل خطوة تحقق فشلت: {stepName, stepNameAr, error}
      errors: arr(get(r, "errors")).map(obj).flatMap(s => {
        const step = str(get(s, "stepNameAr")) || str(get(s, "stepName"));
        const lines = errorLines(get(s, "error"));
        return lines.length ? lines.map(l => (step ? `${step}: ${l}` : l)) : step ? [step] : [];
      }),
    })),
    totalPages: Number(get(obj(get(o, "metadata")), "totalPages")) || 1,
  };
}

/** المصلحة بتقبل الإيصال لحد 24 ساعة من وقت إصداره (Receipt Issuance FAQ). */
export const SUBMIT_WINDOW_MS = 24 * 3600 * 1000;
export const tooLate = (issuedUtc: string, now = Date.now()) => now - Date.parse(issuedUtc) > SUBMIT_WINDOW_MS;
