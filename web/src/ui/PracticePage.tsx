// الإيصالات المولدة بتستخدم نفس مسار إصدار وإرسال إيصال جديد.
import { useEffect, useRef, useState } from "react";
import { show, strip } from "../core/money";
import type { PracticeConfig, PracticeReceipt } from "../core/practice";
import type { PreprodProfile } from "../core/practiceEta";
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
    setMsg(r.made ? `اتسجل ${r.made} إيصال باسم عميل عشوائي. متابعة الإصدار والإرسال من تاب الإيصالات.` : "مفيش أصناف ليها رصيد وسعر بيع، فما اتعملش حاجة.");
    await load(r.day ?? "");
  });
  // نفس مستندات الإصدار المحفوظة؛ التنزيل لا يعيد إنشاء الإيصال.
  const download = () => {
    if (!data?.day) return;
    const json = '{"receipts":[' + data.receipts.filter(p => p.issued).map(p => p.issued!.json).join(",") + '],"signatures":[]}';
    const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url; a.download = `receipts-${data.day}.json`;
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
        التوليد الجديد بيسجل إيصالات بأسماء عملاء عربية عشوائية، بنفس مسار «إيصال جديد»، وبيأثر على الدفتر والمخزون وسلسلة الإيصالات.
        الإرسال حسب إعداد الإرسال التلقائي وبيانات نقطة البيع، والأصناف اللي مستنية أكواد بتنتظر اعتمادها. مسح السجل هنا مش بيلغي الإيصال الصادر.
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
          {data.day && data.receipts.some(p => p.issued) && <button onClick={download}>نزّل JSON الإيصالات الصادرة</button>}
          {data.day && <button className="danger" onClick={clearDay} disabled={busy}>امسح اليوم ده</button>}
        </div>
        <div className="list" style={{ marginTop: ".6rem" }}>
          <table>
            <thead><tr><th>#</th><th>العميل</th><th>الأصناف</th><th className="num">الإجمالي</th><th>اتعمل</th><th></th></tr></thead>
            <tbody>
              {data.receipts.map((p, i) => (
                <tr key={p.id}>
                  <td className="note">{p.issued ? p.issued.number : p.heldId ? "مستني أكواد" : `تجريبي قديم ${i + 1}`}</td>
                  <td>{p.buyerName || "—"}</td>
                  <td>{p.lines.map(l => <div key={l.itemId}>{strip(l.quantity)} × {l.name} <span className="note">({show(l.unitPrice)}{l.taxes.length ? " + ضريبة" : ""})</span></div>)}</td>
                  <td className="num">{show(p.totalAmount)}</td>
                  <td className="ltr note">{localTime(p.createdAt)}</td>
                  <td><button className="danger" onClick={() => remove(p.id)} disabled={busy}>مسح</button></td>
                </tr>
              ))}
              {data.receipts.length === 0 && <tr><td colSpan={6} className="note">مفيش إيصالات.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      {data.day && data.receipts.some(p => !p.issued && !p.heldId) && <Preprod day={data.day} onDone={() => void load(data.day)} />}
    </>
  );
}

const FIELDS: [keyof PreprodProfile, string][] = [
  ["rin", "رقم التسجيل (RIN)"], ["companyTradeName", "الاسم التجاري"], ["branchCode", "كود الفرع"], ["activityCode", "كود النشاط"],
  ["deviceSerialNumber", "سيريال الجهاز"], ["governate", "المحافظة"], ["regionCity", "المدينة/المنطقة"], ["street", "الشارع"],
  ["buildingNumber", "رقم المبنى"], ["postalCode", "الرقم البريدي"], ["receiptPrefix", "بادئة الرقم (فاضية = من غير)"],
  ["lastUuid", "UUID آخر إيصال تجريبي (فاضي لأول مرة)"],
];

/** ملف بصيغة مستند المصلحة للبيئة التجريبية (preprod) بس: بيانات وجهاز وأرقام وسلسلة لوحدهم. */
function Preprod({ day, onDone }: { day: string; onDone: () => void }) {
  const [p, setP] = useState<PreprodProfile | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const going = useRef(false);

  useEffect(() => {
    call<{ profile: PreprodProfile; problems: string[] }>("GET", "/practice/preprod")
      .then(r => { setP(r.profile); setProblems(r.problems); setOpen(r.problems.length > 0); }).catch(e => setErr((e as Error).message));
  }, []);

  const save = async () => {
    if (!p) return;
    setBusy(true); setErr("");
    try { const r = await call<{ profile: PreprodProfile; problems: string[] }>("PUT", "/practice/preprod", p); setP(r.profile); setProblems(r.problems); }
    catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };

  const download = async () => {
    if (going.current) return;
    going.current = true; setBusy(true); setErr("");
    try {
      const r = await fetch(`/api/practice/preprod/export?day=${day}`, { method: "POST" });
      const text = await r.text();
      if (!r.ok) throw new Error((JSON.parse(text) as { error?: string }).error ?? `الخادم رد بـ${r.status}`);
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url; a.download = `preprod-${day}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onDone();
      const again = await call<{ profile: PreprodProfile; problems: string[] }>("GET", "/practice/preprod");
      setP(again.profile);
    } catch (e) { setErr((e as Error).message); }
    finally { going.current = false; setBusy(false); }
  };

  if (!p) return err ? <div className="card"><span className="warn">{err}</span></div> : null;
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>ملف البيئة التجريبية للمصلحة (preprod)</h2>
      <p className="note">
        بصيغة مستند الإيصال (v1.2)، للرفع على البيئة التجريبية بس، مش على المنظومة الحقيقية. ليه بيانات بائع لوحده
        (بتبدأ زي الحقيقية)، وأرقام لوحدها (التاريخ والساعة ورقم عشوائي ما بيتكررش، زي 20261221-1530-4821) وسلسلة UUID لوحدها. الإيصالات الحقيقية وسلستها ما بتتلمسش.
        الإيصال التجريبي بياخد رقمه أول مرة يتنزل، والتنزيل التاني لنفس اليوم بيطلع نفس الملف.
      </p>
      <div className="row">
        <button onClick={() => setOpen(!open)}>{open ? "اقفل البيانات" : "بيانات البيئة التجريبية"}</button>
        <button className="primary" onClick={download} disabled={busy || problems.length > 0}>نزّل ملف {day} للبيئة التجريبية</button>
      </div>
      {problems.length > 0 && <p className="warn">ناقص: {problems.join("، ")}</p>}
      {open && (
        <div className="row" style={{ flexWrap: "wrap", marginTop: ".6rem" }}>
          {FIELDS.map(([k, label]) => (
            <label key={k}>{label}
              <input className="ltr" type={k === "nextReceiptNumber" ? "number" : "text"} value={String(p[k])}
                onChange={e => setP({ ...p, [k]: k === "nextReceiptNumber" ? Number(e.target.value) : e.target.value })} />
            </label>
          ))}
          <button onClick={save} disabled={busy}>حفظ</button>
        </div>
      )}
      {err && <p className="warn">{err}</p>}
    </div>
  );
}
