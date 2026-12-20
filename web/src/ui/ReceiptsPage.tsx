import { useEffect, useState } from "react";
import { show } from "../core/money";
import { api, localTime, type Receipt, type ReceiptStats } from "./api";
import { HeldReceipts } from "./HeldReceipts";

export function ReceiptsPage({ version }: { version: number }) {
  const [rows, setRows] = useState<Receipt[]>([]);
  const [stats, setStats] = useState<ReceiptStats | null>(null);
  const [sel, setSel] = useState<Receipt | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [more, setMore] = useState(false);

  const load = async (before?: number) => {
    try {
      const r = await api.receipts(before);
      setRows(prev => (before ? [...prev, ...r.receipts] : r.receipts));
      setStats(r.stats);
      setMore(r.receipts.length === 200);
    } catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { void load(); }, [version]);

  const open = async (r: Receipt) => {
    setSel(r); setErr("");
    try { setSel(await api.receipt(r.uuid)); } catch (e) { setErr((e as Error).message); }
  };

  const copy = async (text: string, what: string) => {
    try { await navigator.clipboard.writeText(text); setMsg(`اتنسخ ${what}.`); } catch { setErr("المتصفح ما سمحش بالنسخ."); }
  };

  const check = async () => {
    setMsg("بفحص السلسلة…"); setErr("");
    try {
      const r = await api.checkChain();
      if (r.problems.length === 0) setMsg(`السلسلة سليمة (${r.count} إيصال): كل UUID مطابق لمستنده، وكل إيصال بيشاور على اللي قبله.`);
      else { setMsg(""); setErr(r.problems.join("\n")); }
    } catch (e) { setErr((e as Error).message); }
  };

  let pretty = "";
  if (sel?.documentJson) { try { pretty = JSON.stringify(JSON.parse(sel.documentJson), null, 2); } catch { pretty = sel.documentJson; } }

  return (
    <>
    <HeldReceipts version={version} onIssued={() => void load()} />
    <div className="split" style={{ gridTemplateColumns: "1fr 1fr" }}>
      <div className="card">
        <p className="note">{stats ? `${stats.total} إيصال، منهم ${stats.pending} لسه ما اتحطوش في ZIP.` : ""}</p>
        <div className="list">
          <table>
            <thead><tr><th>الرقم</th><th>الوقت</th><th className="num">الإجمالي</th><th>الأصناف</th></tr></thead>
            <tbody>
              {rows.map(r => (
                <tr key={r.uuid} className={"click" + (sel?.uuid === r.uuid ? " sel" : "")} onClick={() => open(r)}>
                  <td className="ltr">{r.receiptNumber}</td>
                  <td className="ltr note">{localTime(r.dateTimeIssuedUtc)}</td>
                  <td className="num">{show(r.totalAmount)}</td>
                  <td>{r.summary}<div className="note">{r.exportedZip ? "في " + r.exportedZip : "لسه ما اتحطش في ZIP"}</div></td>
                </tr>
              ))}
              {rows.length === 0 && <tr><td colSpan={4} className="note">مفيش إيصالات لسه.</td></tr>}
            </tbody>
          </table>
          {more && <button style={{ margin: ".5rem" }} onClick={() => load(rows.at(-1)?.seq)}>هات أقدم</button>}
        </div>
        <div className="row" style={{ marginTop: ".6rem" }}>
          <button onClick={check}>افحص السلسلة</button>
          <button onClick={() => sel && copy(sel.uuid, "الـUUID")} disabled={!sel}>انسخ الـUUID</button>
          <button onClick={() => sel?.documentJson && copy(sel.documentJson, "الـJSON")} disabled={!sel?.documentJson}>انسخ الـJSON</button>
        </div>
        {msg && <p className="ok">{msg}</p>}
        {err && <p className="warn" style={{ whiteSpace: "pre-wrap" }}>{err}</p>}
      </div>
      <div className="card">
        {sel ? (
          <>
            <p className="ltr note">UUID: {sel.uuid}<br />previousUUID: {sel.previousUuid || "(فاضي)"}</p>
            <pre className="json">{pretty || "بحمّل…"}</pre>
          </>
        ) : <p className="note">اختار إيصال عشان تشوف المستند.</p>}
      </div>
    </div>
    </>
  );
}
