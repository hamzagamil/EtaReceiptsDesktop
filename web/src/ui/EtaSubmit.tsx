// إرسال الإيصالات مباشرة للمصلحة ومتابعة حالتها (بديل الـZIP، والـZIP فاضل لو الإرسال مش متظبط أو وقف).
import { useEffect, useState } from "react";
import { api, type EtaSubmitStatus } from "./api";

export function EtaSubmit({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [st, setSt] = useState<EtaSubmitStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");

  const [approvals, setApprovals] = useState<Awaited<ReturnType<typeof api.etaApprovals>>["receipts"]>([]);
  const load = async () => {
    try { setSt(await api.etaSubmitStatus()); setApprovals((await api.etaApprovals()).receipts); }
    catch (e) { setErr((e as Error).message); }
  };

  const approve = async (uuids: string[], label: string) => {
    if (!confirm(`${label}\nفيه صنف عليه قيد صرف. تبعته للمصلحة؟`)) return;
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await api.etaSubmit(uuids);
      setMsg(`اتبعت ${r.accepted} إيصال والمصلحة بتراجعهم${r.rejected ? `، و${r.rejected} اترفضوا (السبب في صفحة الإيصالات)` : ""}.`);
      if (r.stopped) setErr(`الإرسال وقف: ${r.stopped}`);
      await load(); onChanged();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  useEffect(() => { void load(); }, [version]);

  const send = async () => {
    if (!st?.pending || !confirm(`تبعت ${st.pending} إيصال للمصلحة دلوقتي؟ بعد كده مش هيدخلوا ملفات ZIP.`)) return;
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await api.etaSubmit();
      setMsg(`اتبعت ${r.sent} إيصال: ${r.accepted} المصلحة استلمتهم وبتراجعهم، و${r.rejected} اترفضوا (السبب جنب كل إيصال في صفحة الإيصالات).`
        + (r.needApproval ? ` ${r.needApproval} فيهم صنف عليه قيد صرف ومستنيين موافقتك تحت.` : ""));
      if (r.stopped) setErr(`الإرسال وقف: ${r.stopped}`);
      await load(); onChanged();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const check = async () => {
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await api.etaSubmitCheck();
      setMsg(r.checked === 0 ? "مفيش إيصالات مستنية رد المصلحة." : `${r.valid} اتقبلوا (Valid)، ${r.invalid} فيهم غلط (Invalid)، و${r.waiting} لسه بيتراجعوا.`);
      await load(); onChanged();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const n = (k: string) => st?.counts[k] ?? 0;
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>إرسال مباشر للمصلحة</h2>
      {st && !st.configured ? (
        <p className="note">
          محتاج حساب الـERP (اللي بيجيب المشتريات والأكواد) أو بيانات نقطة البيع للجهاز بالسيريال <span className="ltr">{st.serial || "اللي في الإعدادات"}</span>
          متحطين Worker secrets. لحد ما يتحطوا، استخدم ملفات الـZIP تحت.
        </p>
      ) : (
        <>
          <p>{st ? (st.pending ? `${st.pending} إيصال لسه ما اتبعتوش.` : "مفيش إيصالات جديدة تتبعت.") : "…"}
            {st?.late ? <span className="warn"> {st.late} منهم عدّى على إصدارهم أكتر من 24 ساعة، والمصلحة غالباً هترفضهم.</span> : null}</p>
          <p className="note">
            عند المصلحة: {n("valid")} اتقبلوا، {n("submitted")} بيتراجعوا، {n("invalid")} فيهم غلط، {n("rejected")} اترفضوا قبل المراجعة.
            {st?.autoSubmit ? " الإيصالات بتتبعت لوحدها والحالة بتتحدّث كل 10 دقايق." : " الإرسال الآلي مقفول في الإعدادات؛ الحالة بتتحدّث كل 10 دقايق."}
            {st?.using === "erp" && " بيتبعت بحساب الـERP بسيريال الجهاز؛ لو المصلحة رفضته هيظهرلك إنك محتاج بيانات نقطة البيع."}
          </p>
          <div className="row">
            <button className="primary" onClick={send} disabled={busy || !st?.pending}>إرسال للمصلحة</button>
            <button onClick={check} disabled={busy}>حدّث الحالة</button>
          </div>
        </>
      )}
      {approvals.length > 0 && (
        <div className="box-warn" style={{ marginTop: ".8rem" }}>
          <b>{approvals.length} إيصال فيهم صنف عليه قيد صرف ومستنيين موافقتك</b>
          <table>
            <tbody>
              {approvals.map(a => (
                <tr key={a.uuid}>
                  <td className="ltr">{a.receiptNumber}</td>
                  <td>{a.summary}<div className="note">{a.reasons.join("، ")}</div></td>
                  <td className="num">{a.totalAmount}</td>
                  <td><button onClick={() => approve([a.uuid], `إيصال ${a.receiptNumber}: ${a.summary}`)} disabled={busy}>وافق وابعت</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {approvals.length > 1 && <button onClick={() => approve(approvals.map(a => a.uuid), `${approvals.length} إيصال`)} disabled={busy}>وافق وابعتهم كلهم</button>}
        </div>
      )}
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="warn">{err}</p>}
    </div>
  );
}
