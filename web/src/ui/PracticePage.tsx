// إيصالات تجريبية: للتمرين بس. مفيش هنا زرار إصدار ولا إرسال، والتجريبي ما بيتحولش لإيصال حقيقي.
import { useEffect, useRef, useState } from "react";
import { show, strip } from "../core/money";
import type { PracticeConfig, PracticeReceipt } from "../core/practice";
import { localTime } from "./api";

interface Data { config: PracticeConfig; days: { day: string; count: number; total: number }[]; day: string; receipts: PracticeReceipt[] }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch("/api" + path, { method, headers: body === undefined ? {} : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j as { error?: string } | null)?.error ?? `الخادم رد بـ${r.status}`);
  return j as T;
}

export function PracticePage() {
  const [data, setData] = useState<Data | null>(null);
  const [cfg, setCfg] = useState<PracticeConfig | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);

  const load = async (day = "") => {
    const d = await call<Data>("GET", "/practice" + (day ? `?day=${day}` : ""));
    setData(d); setCfg(c => c ?? d.config);
  };
  useEffect(() => { load().catch(e => setErr((e as Error).message)); }, []);

  const run = async (f: () => Promise<void>) => {
    if (running.current) return;
    running.current = true; setBusy(true); setErr(""); setMsg("");
    try { await f(); } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); running.current = false; }
  };

  const saveCfg = () => run(async () => { setCfg(await call<PracticeConfig>("PUT", "/practice/config", cfg)); setMsg("اتحفظ."); });
  const generate = () => run(async () => {
    const r = await call<{ made: number; day: string | null }>("POST", "/practice/generate");
    setMsg(r.made ? `اتعمل ${r.made} إيصال تجريبي.` : "مفيش أصناف ليها رصيد وسعر بيع، فما اتعملش حاجة.");
    await load(r.day ?? "");
  });
  // ملف JSON بشكل التجريبي نفسه (مش مستند إيصال للمصلحة): من غير رقم ولا UUID، وكل إيصال عليه practice: true
  const download = () => {
    if (!data?.day) return;
    const file = { practice: true, note: "إيصالات تجريبية للتدريب: مش إيصالات ومش للإرسال للمصلحة", day: data.day, receipts: data.receipts };
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = `practice-${data.day}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const remove = (id: string) => run(async () => { await call("DELETE", `/practice/${id}`); await load(data?.day ?? ""); });
  const clearDay = () => run(async () => {
    if (!data?.day || !confirm(`تمسح كل التجريبي بتاع ${data.day}؟`)) return;
    const r = await call<{ deleted: number }>("DELETE", `/practice?day=${data.day}`);
    setMsg(`اتمسح ${r.deleted}.`); await load();
  });

  if (!data || !cfg) return <div className="card">{err ? <span className="warn">{err}</span> : "بحمّل…"}</div>;
  const set = <K extends keyof PracticeConfig>(k: K, v: PracticeConfig[K]) => setCfg({ ...cfg, [k]: v });

  return (
    <>
      <p className="box-warn">
        تجريبي بس: الإيصالات دي للتمرين، مش بتتبعت للمصلحة، وما لهاش رقم إيصال ولا UUID، وما بتأثرش على سلسلة الإيصالات ولا المخزون،
        وما بتتحولش لإيصال حقيقي. البيع الحقيقي بيتسجل من «إيصال جديد».
      </p>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>التوليد</h2>
        <p className="note">الأصناف بتتاخد من اللي ليها رصيد من الفواتير المستلمة وليها سعر بيع، ومن غير ما الكمية تعدّي الرصيد.</p>
        <div className="row">
          <label className="check"><input type="checkbox" checked={cfg.enabled} onChange={e => set("enabled", e.target.checked)} /> اعمل مجموعة لوحدها كل يوم الساعة 6 الصبح</label>
          <label>عدد الإيصالات<input className="ltr" type="number" min={1} max={200} value={cfg.perDay} onChange={e => set("perDay", Number(e.target.value))} style={{ width: 80 }} /></label>
          <label>أقصى أصناف في الإيصال<input className="ltr" type="number" min={1} max={20} value={cfg.maxLines} onChange={e => set("maxLines", Number(e.target.value))} style={{ width: 80 }} /></label>
          <label>أقصى كمية للصنف<input className="ltr" type="number" min={1} max={50} value={cfg.maxQty} onChange={e => set("maxQty", Number(e.target.value))} style={{ width: 80 }} /></label>
          <button onClick={saveCfg} disabled={busy}>حفظ</button>
          <button className="primary" onClick={generate} disabled={busy}>اعمل مجموعة دلوقتي</button>
        </div>
        {msg && <p className="ok">{msg}</p>}
        {err && <p className="warn">{err}</p>}
      </div>

      <div className="card">
        <div className="row">
          <label>اليوم
            <select value={data.day} onChange={e => void load(e.target.value).catch(x => setErr((x as Error).message))}>
              {data.days.length === 0 && <option value="">مفيش</option>}
              {data.days.map(d => <option key={d.day} value={d.day}>{d.day} · {d.count} إيصال · {show(d.total)} ج</option>)}
            </select>
          </label>
          {data.day && data.receipts.length > 0 && <button onClick={download}>نزّل JSON</button>}
          {data.day && <button className="danger" onClick={clearDay} disabled={busy}>امسح اليوم ده</button>}
        </div>
        <div className="list" style={{ marginTop: ".6rem" }}>
          <table>
            <thead><tr><th>#</th><th>الأصناف</th><th className="num">الإجمالي</th><th>اتعمل</th><th></th></tr></thead>
            <tbody>
              {data.receipts.map((p, i) => (
                <tr key={p.id}>
                  <td className="note">تجريبي {i + 1}</td>
                  <td>{p.lines.map(l => <div key={l.itemId}>{strip(l.quantity)} × {l.name} <span className="note">({show(l.unitPrice)}{l.taxes.length ? " + ضريبة" : ""})</span></div>)}</td>
                  <td className="num">{show(p.totalAmount)}</td>
                  <td className="ltr note">{localTime(p.createdAt)}</td>
                  <td><button className="danger" onClick={() => remove(p.id)} disabled={busy}>مسح</button></td>
                </tr>
              ))}
              {data.receipts.length === 0 && <tr><td colSpan={5} className="note">مفيش إيصالات تجريبية.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
