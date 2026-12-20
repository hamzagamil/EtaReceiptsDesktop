// إيصالات مستنية أكواد EGS: حالتها، فحص يدوي، وإعادة/إلغاء للي واقف.
import { useEffect, useState } from "react";
import type { HeldReceipt } from "../core/held";
import { show } from "../core/money";
import { api, localTime } from "./api";

const STATUS: Record<HeldReceipt["status"], [string, string]> = {
  waiting: ["note", "مستني موافقة المصلحة"],
  issuing: ["note", "بيتصدر"],
  needs_action: ["warn", "محتاجك"],
  issued: ["ok", "اتصدر"],
  cancelled: ["note", "اتلغى"],
};

export function HeldReceipts({ version, onIssued }: { version: number; onIssued: () => void }) {
  const [open, setOpen] = useState<HeldReceipt[]>([]);
  const [issued, setIssued] = useState<HeldReceipt[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const load = async () => {
    try { const r = await api.heldReceipts(); setOpen(r.open); setIssued(r.issued); }
    catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { void load(); }, [version]);

  const run = async (f: () => Promise<{ checked: number; issued: string[]; needAction: number; sent?: number } | { ok: true }>, done: (r: never) => string) => {
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await f();
      setMsg(done(r as never));
      await load();
      if ("issued" in r && r.issued.length) onIssued();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const summary = (r: { checked: number; issued: string[]; needAction: number; sent?: number }) =>
    r.checked === 0 ? "مفيش إيصالات مستنية."
      : (r.issued.length ? `اتصدر ${r.issued.length} إيصال (${r.issued.join("، ")})${r.sent ? ` واتبعت منهم ${r.sent} للمصلحة` : ": ارفعهم خلال 24 ساعة"}. ` : "لسه مفيش أكواد اتقبلت. ")
        + (r.needAction ? `${r.needAction} محتاجين تدخلك.` : "");

  if (open.length === 0 && issued.length === 0) return null;
  return (
    <div className="card" style={{ marginBottom: "1rem" }}>
      <h3 style={{ marginTop: 0 }}>إيصالات مستنية أكواد EGS</h3>
      <p className="note">بتتفحص لوحدها كل 10 دقايق، والأكواد الناقصة بتتطلب لوحدها لو ده شغال في الإعدادات. أول ما كل أصناف الإيصال ياخدوا أكواد معتمدة بيتصدر بوقت إصداره الفعلي (المصلحة بتقبل الإيصال لحد 24 ساعة من وقت إصداره بس)، ولو الإرسال المباشر متظبط بيتبعت للمصلحة على طول، وإلا بيروح لقايمة الـZIP.</p>
      <div className="row">
        <button onClick={() => run(api.checkHeld, summary)} disabled={busy}>افحص دلوقتي</button>
      </div>
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="warn">{err}</p>}
      <table>
        <thead><tr><th>البيعة</th><th>الأصناف</th><th className="num">الإجمالي</th><th>الحالة</th><th></th></tr></thead>
        <tbody>
          {[...open, ...issued].map(h => {
            const [cls, label] = STATUS[h.status];
            return (
              <tr key={h.id}>
                <td className="ltr note">{localTime(h.createdAt)}</td>
                <td>{h.names.join("، ")}</td>
                <td className="num">{show(h.totalAmount)}</td>
                <td>
                  <span className={cls}>{label}</span>
                  {h.status === "issued" && <div className="note">إيصال <span className="ltr">{h.receiptNumber}</span> اتصدر {localTime(h.issuedAt)}</div>}
                  {h.note && h.status !== "issued" && <div className="note">{h.note}</div>}
                  {h.checkedAt && h.status !== "issued" && <div className="note">آخر فحص {localTime(h.checkedAt)}</div>}
                </td>
                <td>
                  {h.status === "needs_action" && <button onClick={() => run(() => api.retryHeld(h.id), summary)} disabled={busy}>جرّب تاني</button>}
                  {(h.status === "waiting" || h.status === "needs_action") && (
                    <button className="danger" disabled={busy} onClick={() => confirm("تلغي الإيصال ده؟ مش هيتصدر خالص.") && run(() => api.cancelHeld(h.id), () => "اتلغى.")}>الغي</button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
