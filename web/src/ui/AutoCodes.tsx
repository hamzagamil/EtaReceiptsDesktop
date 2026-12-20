// ملخص طلبات الأكواد اللي اتعملت لوحدها في اليوم (استخدام GS1 أو EGS جديد).
import { useEffect, useState } from "react";
import type { AutoCodeLog } from "../core/autocodes";
import type { CatalogItem } from "../core/catalog";
import { api, localTime } from "./api";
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

  const load = async (d = day) => { try { setRows((await api.autoCodesLog(d)).entries); } catch (e) { setErr((e as Error).message); } };
  useEffect(() => { void load(day); }, [day]);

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
      <p className="note">
        {rows.length === 0 ? "مفيش طلبات في اليوم ده." : `${sent.length} طلب اتبعت (${sent.filter(r => r.type === "GS1").length} استخدام باركود GS1، و${sent.filter(r => r.type === "EGS").length} كود EGS جديد)${rows.length > sent.length ? `، و${rows.length - sent.length} ما اتبعتوش أو محتاجينك أو كانوا موجودين` : ""}.`}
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
                      <button onClick={() => setEditing(r.itemId)}>اكتب الاسم وابعت</button>}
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
