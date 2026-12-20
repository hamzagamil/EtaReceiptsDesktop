// إيصال مستني أكواد: البيعة اتسجلت بس فيها أصناف لسه طلب كود EGS بتاعها عند المصلحة.
// الإيصال ما بيتصدرش (لا UUID ولا رقم ولا مكان في السلسلة) غير لما كل أصنافه ياخدوا أكواد معتمدة،
// وساعتها بيتصدر بوقت الإصدار الفعلي: المصلحة بترفض أي إيصال اترفع بعد أكتر من 24 ساعة من وقت إصداره،
// ووقت الإصدار ما ينفعش يبقى في المستقبل، فوقت البيعة القديم ما ينفعش يتحط فيه.
import type { CodeState } from "./autocodes";
import { isOwnCode, type CatalogItem } from "./catalog";

export interface HeldLine { itemId: string; quantity: string; unitPrice: string; discount: string | null }

export type HeldStatus = "waiting" | "issuing" | "needs_action" | "issued" | "cancelled";

export interface HeldReceipt {
  id: string;
  /** وقت البيعة (UTC). */
  createdAt: string;
  lines: HeldLine[];
  /** أسامي الأصناف وقت البيعة (للعرض). */
  names: string[];
  buyer: { name: string | null; mobileNumber: string | null };
  paymentMethod: string;
  totalAmount: string;
  status: HeldStatus;
  /** ليه واقف (needs_action) أو مستني إيه. */
  note: string;
  checkedAt: string;
  receiptUuid: string;
  receiptNumber: string;
  issuedAt: string;
}

export interface HeldItemRef { itemId: string; name: string; code: string }

export interface HeldCheck {
  /** كل الأصناف ليها أكواد معتمدة: يتصدر. */
  ready: boolean;
  /** طلب الكود لسه عند المصلحة. */
  waiting: HeldItemRef[];
  /** المصلحة رفضت الكود. */
  rejected: HeldItemRef[];
  /** مالوش كود معتمد ولا طلب. */
  noRequest: HeldItemRef[];
  /** الصنف اتمسح. */
  missing: string[];
}

/**
 * حالة أصناف الإيصال: pending و rejected من حالة طلبات الأكواد (رقم الصنف → الكود المطلوب).
 * stateOf (اختياري): حالة كود الصنف بالتفصيل (core/autocodes)؛ من غيرها الكود المسموح = isOwnCode.
 */
export function checkHeld(h: Pick<HeldReceipt, "lines" | "names">, items: readonly CatalogItem[], rin: string,
  pending: Record<string, string>, rejected: Record<string, string>, stateOf?: (it: CatalogItem) => CodeState): HeldCheck {
  if (stateOf) return checkWith(h, items, stateOf);
  const c: HeldCheck = { ready: false, waiting: [], rejected: [], noRequest: [], missing: [] };
  const seen = new Set<string>();
  h.lines.forEach((l, i) => {
    if (seen.has(l.itemId)) return;
    seen.add(l.itemId);
    const it = items.find(x => x.id === l.itemId);
    if (!it) { c.missing.push(h.names[i] || l.itemId); return; }
    if (isOwnCode(it.itemType, it.itemCode, rin)) return;
    const ref = (code: string) => ({ itemId: it.id, name: it.name, code });
    if (pending[it.id]) c.waiting.push(ref(pending[it.id]));
    else if (rejected[it.id]) c.rejected.push(ref(rejected[it.id]));
    else c.noRequest.push(ref(""));
  });
  c.ready = !c.waiting.length && !c.rejected.length && !c.noRequest.length && !c.missing.length;
  return c;
}

function checkWith(h: Pick<HeldReceipt, "lines" | "names">, items: readonly CatalogItem[], stateOf: (it: CatalogItem) => CodeState): HeldCheck {
  const c: HeldCheck = { ready: false, waiting: [], rejected: [], noRequest: [], missing: [] };
  const seen = new Set<string>();
  h.lines.forEach((l, i) => {
    if (seen.has(l.itemId)) return;
    seen.add(l.itemId);
    const it = items.find(x => x.id === l.itemId);
    if (!it) { c.missing.push(h.names[i] || l.itemId); return; }
    const st = stateOf(it);
    const ref = { itemId: it.id, name: it.name, code: st.code };
    // request_*: الطلب هيتعمل لوحده (لو الطلب الآلي شغال)، فبيستنى
    if (st.state === "waiting" || st.state === "request_gs1" || st.state === "request_egs") c.waiting.push(ref);
    else if (st.state === "rejected") c.rejected.push(ref);
    else if (st.state === "none") c.noRequest.push(ref);
  });
  c.ready = !c.waiting.length && !c.rejected.length && !c.noRequest.length && !c.missing.length;
  return c;
}

/** محتاج تدخّل البائع؟ (كود اترفض، صنف من غير طلب، صنف اتمسح) */
export const needsAction = (c: HeldCheck) => c.rejected.length + c.noRequest.length + c.missing.length > 0;

/** وصف بالعربي لحالة الإيصال. */
export function heldNote(c: HeldCheck): string {
  const parts: string[] = [];
  if (c.rejected.length)
    parts.push(`المصلحة رفضت الكود لـ${c.rejected.map(r => `«${r.name}» (${r.code})`).join("، ")}. المصلحة مش بتبعت سبب الرفض في الـAPI، فشوفه على البوابة في «طلبات الأكواد»، وبعدين اطلب كود تاني أو اربط الصنف بكود معتمد عندك ودوس «جرّب تاني»`);
  if (c.noRequest.length)
    parts.push(`${c.noRequest.map(r => `«${r.name}»`).join("، ")} مالوش كود معتمد ولا طلب كود: اطلبله كود أو اربطه بكود معتمد، ودوس «جرّب تاني»`);
  if (c.missing.length) parts.push(`صنف اتمسح من الأصناف: ${c.missing.join("، ")}. الغي الإيصال ده واعمله من جديد`);
  if (!parts.length && c.waiting.length)
    parts.push(`مستني موافقة المصلحة على كود ${c.waiting.map(r => `«${r.name}»${r.code ? ` (${r.code})` : ""}`).join("، ")}`);
  return parts.join(". ");
}
