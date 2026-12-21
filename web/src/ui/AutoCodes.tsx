// ملخص طلبات الأكواد اللي اتعملت لوحدها في اليوم (استخدام GS1 أو كود EGS بتاع المورد)، ودورة الطلبات لكل الأصناف.
import { useEffect, useRef, useState } from "react";
import type { AutoCodeLog } from "../core/autocodes";
import type { CatalogItem } from "../core/catalog";
import { api, localTime, type CodesSummary } from "./api";
import { EgsRequest } from "./EgsRequest";

const RESULT: Record<AutoCodeLog["result"], [string, string]> = {
  sent: ["ok", "اتبعت"], already: ["note", "موجود قبل كده"], failed: ["warn", "ما اتبعتش"], needs_input: ["warn", "محتاجك"],
};

export function AutoCodes({ items, rin, onChanged }: { items: CatalogItem[]; rin: string; onChanged: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
  const [day, setDay] = useState(today);
  const [rows, setRows] = useState<AutoCodeLog[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");

  const [sum, setSum] = useState<CodesSummary | null>(null);
  const [cycle, setCycle] = useState("");
  const stop = useRef(false);
  const running = useRef(false);

  const load = async (d = day) => {
    try {
      const [log, s] = await Promise.all([api.autoCodesLog(d), api.codesSummary()]);
      setRows(log.entries); setSum(s);
    } catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { void load(day); }, [day]);

  // دورة لكل الأصناف: كل نداء لحد 10 طلبات (والنداء اللي يقع بيتعاد مرتين بعد شوية)، لحد ما مفيش أصناف محتاجة طلب (أو نداء ما بعتش حاجة)
  const runCycle = async () => {
    if (running.current) return;
    running.current = true; stop.current = false;
    setBusy(true); setErr(""); setMsg("");
    let sent = 0, already = 0, failed = 0;
    try {
      for (let first = true; ; first = false) {
        let r: Awaited<ReturnType<typeof api.requestAllCodes>> | undefined;
        for (let attempt = 0; !r; attempt++) {
          try { r = await api.requestAllCodes(first); }
          catch (e) {
            if (attempt >= 2 || stop.current) throw e;
            setCycle(c => `${c} السيرفر وقع (${(e as Error).message})، بجرّب تاني…`);
            await new Promise(res => setTimeout(res, 5000));
          }
        }
        sent += r.entries.filter(x => x.result === "sent").length;
        already += r.entries.filter(x => x.result === "already").length;
        failed += r.entries.filter(x => x.result === "failed" || x.result === "needs_input").length;
        setCycle(`اتبعت ${sent} طلب، و${already} كانوا موجودين، و${failed} فشلوا. فاضل ${r.remaining} صنف (${r.remainingGs1} باركود، ${r.remainingEgs} كود مورد).`);
        if (r.remaining === 0 || r.entries.length === 0 || stop.current) break;
      }
      setMsg("الدورة خلصت. الطلبات دلوقتي عند المصلحة: الصنف بياخد الكود لوحده أول ما يتوافق عليه.");
      await load(); onChanged();
    } catch (e) { setErr((e as Error).message); }
    finally { running.current = false; setBusy(false); }
  };

  const now = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await api.autoRequestNow();
      setMsg(r.entries.length ? `اتعمل ${r.entries.filter(x => x.result === "sent").length} طلب جديد.` : "مفيش أصناف محتاجة طلب دلوقتي.");
      await load(); onChanged();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const sent = rows.filter(r => r.result === "sent");
  return (
    <div className="card" style={{ marginTop: ".8rem" }}>
      <h3 style={{ marginTop: 0 }}>طلبات الأكواد اللي اتعملت لوحدها</h3>
      <div className="row">
        <label>يوم<input className="ltr" type="date" value={day} onChange={e => setDay(e.target.value)} /></label>
        <button onClick={now} disabled={busy}>اطلب دلوقتي</button>
      </div>
      {sum && (
        <div className="card" style={{ margin: ".6rem 0" }}>
          <b>دورة طلب استخدام الأكواد لكل الأصناف</b>
          <p className="note">
            من {sum.total} صنف: {sum.ok} كودهم مسموح، {sum.waiting} مستنيين المصلحة، {sum.rejected} اترفضوا،
            {" "}{sum.request_gs1 + sum.request_egs} محتاجين طلب استخدام ({sum.request_gs1} باركود GS1، {sum.request_egs} كود EGS بتاع المورد
            {sum.failedToday ? `، منهم ${sum.failedToday} فشلوا النهارده ومش هيتعادوا لحد بكرة` : ""})،
            {" "}و{sum.none} مالهمش كود في المصدر نطلبه (محتاجين كود EGS جديد أو تربطهم بصنف من صفحة الأصناف).
          </p>
          <p className="note">الطلب بيروح للمصلحة باستخدام نفس الكود من مصدره (الباركود أو كود المورد)، مش كود جديد. موظف المصلحة بيوافق، وبعدها الكود ينفع في الإيصالات.</p>
          <div className="row">
            <button className="primary" onClick={runCycle} disabled={busy || sum.request_gs1 + sum.request_egs - sum.failedToday <= 0}>ابدأ الدورة</button>
            {busy && running.current && <button onClick={() => { stop.current = true; }}>وقّف بعد الدفعة دي</button>}
          </div>
          {cycle && <p className="ok">{cycle}</p>}
        </div>
      )}
      <p className="note">
        {rows.length === 0 ? "مفيش طلبات في اليوم ده." : `${sent.length} طلب اتبعت (${sent.filter(r => r.type === "GS1").length} استخدام باركود GS1، و${sent.filter(r => r.type === "EGS").length} استخدام كود EGS بتاع المورد)${rows.length > sent.length ? `، و${rows.length - sent.length} ما اتبعتوش أو محتاجينك أو كانوا موجودين` : ""}.`}
        {" "}بتتعمل لوحدها كل 10 دقايق للأصناف اللي في فواتير الشراء من يوم بداية المخزون والإيصالات المستنية.
      </p>
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="warn">{err}</p>}
      {editing && (() => {
        const it = items.find(x => x.id === editing);
        return it ? <EgsRequest key={it.id} item={it} items={items} rin={rin} onClose={() => setEditing(null)} onSent={() => { setEditing(null); onChanged(); }} /> : null;
      })()}
      {rows.length > 0 && (
        <table>
          <thead><tr><th>الوقت</th><th>الصنف</th><th>الكود</th><th>النتيجة</th></tr></thead>
          <tbody>
            {rows.map((r, i) => {
              const [cls, label] = RESULT[r.result];
              return (
                <tr key={i}>
                  <td className="ltr note">{localTime(r.at)}</td>
                  <td>{r.name}</td>
                  <td className="ltr">{r.type} {r.code || "—"}</td>
                  <td>
                    <span className={cls}>{label}</span><div className="note">{r.note}</div>
                    {(r.result === "needs_input" || r.result === "failed") && r.type === "EGS" && items.some(x => x.id === r.itemId) &&
                      <button onClick={() => setEditing(r.itemId)}>اطلب كود EGS جديد بداله</button>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
