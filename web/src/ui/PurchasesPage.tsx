import { useEffect, useRef, useState } from "react";
import { show } from "../core/money";
import { api, localTime, type PortalStatus, type PortalView, type ReceivedResponse, type SyncJob } from "./api";

const KIND = { "-1": "مرتجع (إشعار دائن)", "0": "إشعار مدين", "1": "فاتورة" } as Record<string, string>;

/** أول السنة أول مرة، وبعد كده آخر جلب ناقص 3 أيام (عشان الفواتير اللي اتأخرت أو اتلغت). */
function defaultFrom(lastSync: string, hasInvoices: boolean): string {
  const d = hasInvoices && lastSync ? new Date(new Date(lastSync).getTime() - 3 * 86_400_000) : new Date(new Date().getFullYear(), 0, 1);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function PurchasesPage({ onItemsChanged }: { onItemsChanged: () => void }) {
  const [status, setStatus] = useState<PortalStatus | null>(null);
  const [view, setView] = useState<PortalView | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [data, setData] = useState<ReceivedResponse | null>(null);
  const [from, setFrom] = useState("");
  const [job, setJob] = useState<SyncJob | null>(null);
  const [onlyInStock, setOnlyInStock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const stop = useRef(false);

  const loadData = async () => {
    const d = await api.received();
    setData(d);
    setFrom(f => f || defaultFrom(d.lastSync, d.invoices.length > 0));
  };
  const loadStatus = async () => { const s = await api.portalStatus(); setStatus(s); if (s.job) setJob(s.job); };
  useEffect(() => { loadData().catch(e => setErr(e.message)); loadStatus().catch(e => setErr(e.message)); }, []);

  const showView = (v: PortalView) => {
    setView(v);
    setValues(Object.fromEntries(v.fields.filter(f => f.kind !== "password").map(f => [f.ref, f.value])));
  };

  const run = async (f: () => Promise<void>) => {
    setBusy(true); setErr("");
    try { await f(); } catch (e) { setErr((e as Error).message); if (/اتقفل/.test((e as Error).message)) setView(null); }
    finally { setBusy(false); void loadStatus().catch(() => {}); }
  };

  const open = () => run(async () => showView(await api.portalOpen()));
  const refresh = () => run(async () => showView(await api.portalAct({})));
  const press = (action: string | null) => run(async () => {
    // بنبعت بس الخانات اللي اتغيرت (والباسورد لو اتكتب)
    const fields = Object.fromEntries(Object.entries(values).filter(([ref, v]) => v !== (view?.fields.find(f => f.ref === ref)?.value ?? "")));
    showView(await api.portalAct({ fields, action }));
  });
  const close = () => run(async () => { await api.portalClose(); setView(null); });

  const sync = async () => {
    setBusy(true); setErr(""); stop.current = false;
    try {
      let j = await api.syncStart(from);
      setJob(j);
      while (!stop.current && (j.phase === "search" || j.phase === "recent" || j.phase === "lines")) {
        j = await api.syncStep();
        setJob(j);
      }
      if (stop.current) setJob(await api.syncCancel());
      await loadData();
      onItemsChanged();
      if (j.phase === "done") { const d = await api.received(); setFrom(defaultFrom(d.lastSync, d.invoices.length > 0)); }
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); void loadStatus().catch(() => {}); }
  };

  const running = !!job && ["search", "recent", "lines"].includes(job.phase) && busy;
  const stock = (data?.stock ?? []).filter(s => !onlyInStock || Number(s.remaining) !== 0).sort((a, b) => Number(b.remaining) - Number(a.remaining));
  const left = (data?.stock ?? []).filter(s => Number(s.remaining) > 0);
  const valid = (data?.invoices ?? []).filter(i => i.valid);

  return (
    <>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>1. ادخل على البوابة</h2>
        <p className="note">
          التطبيق بيفتح البوابة في متصفح على Cloudflare ويوريك صورة الصفحة والخانات اللي فيها. اكتب اليوزر والباسورد والكود هنا ودوس الزرار المناسب،
          والتطبيق بيعمل نفس الحاجة في الصفحة. الباسورد بيتكتب في صفحة البوابة بس وما بيتحفظش. المتصفح بيقفل لوحده بعد 10 دقايق من غير شغل.
        </p>
        <div className="row">
          <button className="primary" onClick={open} disabled={busy}>{view ? "افتح البوابة من جديد" : "افتح البوابة"}</button>
          {view && <button onClick={refresh} disabled={busy}>حدّث الصورة</button>}
          {view && <button onClick={close} disabled={busy}>اقفل المتصفح</button>}
          <span className="note">
            {status?.auth ? `الصلاحية متسجلة من ${localTime(status.auth.capturedAt)}.` : "لسه ما فيش صلاحية متسجلة."}
            {status?.session ? ` المتصفح مفتوح من ${localTime(status.session.startedAt)}.` : ""}
          </span>
        </div>
        {busy && !running && <p className="note">بستنى البوابة…</p>}

        {view && (
          <div className="split" style={{ marginTop: "1rem", gridTemplateColumns: "1fr 360px" }}>
            <div>
              <p className="note ltr url">{view.url.length > 140 ? view.url.slice(0, 140) + "…" : view.url}</p>
              <img src={view.screenshot} alt="صفحة البوابة" style={{ width: "100%", border: "1px solid var(--line)", borderRadius: 6 }} />
            </div>
            <div>
              {view.loggedIn && <p className="ok">اتسجل الدخول وأخدت الصلاحية. تقدر تجيب الفواتير تحت.</p>}
              {view.message && <p className="warn">{view.message}</p>}
              {view.fields.length > 0 && <h2>الخانات</h2>}
              <div style={{ display: "grid", gap: ".4rem" }}>
                {view.fields.map(f => (
                  f.kind === "checkbox" || f.kind === "radio"
                    ? <label key={f.ref} className="check"><input type="checkbox" checked={values[f.ref] === "true"} onChange={e => setValues({ ...values, [f.ref]: String(e.target.checked) })} /> {f.label}</label>
                    : <label key={f.ref}>{f.label}
                      <input type={f.kind === "password" ? "password" : "text"} autoComplete={f.kind === "password" ? "current-password" : "off"} className="ltr"
                        value={values[f.ref] ?? ""} onChange={e => setValues({ ...values, [f.ref]: e.target.value })}
                        onKeyDown={e => { if (e.key === "Enter") { const sub = view.actions.find(a => /دخول|login|sign in|تحقق|verify|submit|متابعة|continue/i.test(a.text)); if (sub) void press(sub.ref); } }} />
                    </label>
                ))}
              </div>
              {view.actions.length > 0 && <h2>الزراير واللينكات</h2>}
              <div className="row">
                {view.actions.map(a => <button key={a.ref} onClick={() => press(a.ref)} disabled={busy}>{a.text}</button>)}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>2. هات الفواتير المستلمة</h2>
        <p className="note">بيجيب كل المستندات المستلمة (المشتريات) من التاريخ ده لحد النهارده، وبعدين أصناف كل فاتورة جديدة. الأصناف الجديدة بتتضاف لقايمة الأصناف، والموجودة بيتحدث آخر سعر شراء ليها. سعر البيع والضريبة ما بيتغيروش. قراءة بس من البوابة.</p>
        <div className="row">
          <label>من تاريخ<input className="ltr" type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
          <button className="primary" onClick={sync} disabled={busy || !status?.auth || !from}>هات الفواتير المستلمة</button>
          {running && <button onClick={() => { stop.current = true; }}>إلغاء</button>}
        </div>
        {!status?.auth && <p className="note">سجّل دخول البوابة الأول.</p>}
        {job && <p className={job.phase === "failed" ? "warn" : job.phase === "done" ? "ok" : "note"}>{job.message}</p>}
        {job && job.errors.length > 0 && <details><summary className="note">{job.errors.length} ملاحظة</summary><pre className="json">{job.errors.join("\n")}</pre></details>}
        {err && <p className="warn">{err}</p>}
      </div>

      <div className="split" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>الفواتير المستلمة</h2>
          <p className="note">
            {data?.invoices.length ? `${data.invoices.length} مستند، منهم ${valid.length} Valid.` : "لسه ما اتجابتش فواتير."}
            {data?.lastSync ? ` آخر جلب: ${localTime(data.lastSync)}` : ""}
          </p>
          <div className="list">
            <table>
              <thead><tr><th>التاريخ</th><th>المورد</th><th className="num">الإجمالي</th><th>الحالة</th></tr></thead>
              <tbody>
                {(data?.invoices ?? []).map(i => (
                  <tr key={i.uuid}>
                    <td className="ltr note">{i.dateTimeIssued.slice(0, 10)}</td>
                    <td>{i.issuerName}<div className="note">{KIND[String(i.kind)]} {i.internalId}</div></td>
                    <td className="num">{show(i.total)}</td>
                    <td className="note">{i.status}{i.lines === null ? "، الأصناف لسه" : `، ${i.lines} صنف`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>المخزون (المستلم ناقص المباع)</h2>
          <p className="note">{data?.stock.length ? `${left.length} صنف لسه ليه رصيد.` : "مفيش مخزون لسه."}</p>
          <label className="check"><input type="checkbox" checked={onlyInStock} onChange={e => setOnlyInStock(e.target.checked)} /> اللي ليه رصيد بس</label>
          <div className="list">
            <table>
              <thead><tr><th>الصنف</th><th className="num">وارد</th><th className="num">مباع</th><th className="num">رصيد</th></tr></thead>
              <tbody>
                {stock.map(s => (
                  <tr key={s.key}>
                    <td>{s.name}<div className="note ltr">{s.key.replace(":", " ")}</div>
                      {Number(s.received) < 0 && <div className="warn">مرتجع من غير فاتورة شراء في الفترة اللي اتجابت: هات من تاريخ أقدم</div>}
                      {s.itemId === null && <div className="warn">مش في قايمة الأصناف</div>}
                    </td>
                    <td className="num">{s.received}</td>
                    <td className="num">{s.sold}</td>
                    <td className="num"><b className={Number(s.remaining) < 0 ? "warn" : ""}>{s.remaining}</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </>
  );
}
