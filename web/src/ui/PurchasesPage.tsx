import { useEffect, useRef, useState } from "react";
import { show } from "../core/money";
import { api, localTime, type EtaStatus, type EtaTest, type ReceivedResponse, type SyncJob } from "./api";

const KIND = { "-1": "مرتجع (إشعار دائن)", "0": "إشعار مدين", "1": "فاتورة" } as Record<string, string>;

/** أول السنة أول مرة، وبعد كده آخر جلب ناقص 3 أيام (عشان الفواتير اللي اتأخرت أو اتلغت). */
function defaultFrom(lastSync: string, hasInvoices: boolean): string {
  const d = hasInvoices && lastSync ? new Date(new Date(lastSync).getTime() - 3 * 86_400_000) : new Date(new Date().getFullYear(), 0, 1);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function PurchasesPage({ onItemsChanged }: { onItemsChanged: () => void }) {
  const [status, setStatus] = useState<EtaStatus | null>(null);
  const [test, setTest] = useState<EtaTest | null>(null);
  const [data, setData] = useState<ReceivedResponse | null>(null);
  const [from, setFrom] = useState("");
  const [job, setJob] = useState<SyncJob | null>(null);
  const [onlyInStock, setOnlyInStock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const stop = useRef(false);
  const syncing = useRef(false);

  const loadData = async () => {
    const d = await api.received();
    setData(d);
    setFrom(f => f || defaultFrom(d.lastSync, d.invoices.length > 0));
  };
  const loadStatus = async () => { const s = await api.etaStatus(); setStatus(s); if (s.job) setJob(s.job); };
  useEffect(() => { loadData().catch(e => setErr(e.message)); loadStatus().catch(e => setErr(e.message)); }, []);

  const runTest = async () => {
    setBusy(true); setErr(""); setTest(null);
    try { setTest(await api.etaTest()); } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const sync = async () => {
    if (syncing.current) return;
    syncing.current = true;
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
    finally { setBusy(false); syncing.current = false; void loadStatus().catch(() => {}); }
  };

  const running = !!job && ["search", "recent", "lines"].includes(job.phase) && busy;
  const stock = (data?.stock ?? []).filter(s => !onlyInStock || Number(s.remaining) !== 0).sort((a, b) => Number(b.remaining) - Number(a.remaining));
  const left = (data?.stock ?? []).filter(s => Number(s.remaining) > 0);
  const valid = (data?.invoices ?? []).filter(i => i.valid);

  return (
    <>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>1. الاتصال بالمصلحة (حساب ERP)</h2>
        <p className="note">
          التطبيق بيكلم الـAPI الرسمي بتاع المصلحة بالـclient ID والـclient secret بتوع حساب الـERP بتاعك، من غير متصفح.
          الاتنين متخزنين كـsecrets مشفّرة على Cloudflare (ETA_CLIENT_ID و ETA_CLIENT_SECRET)، والتطبيق نفسه ما بيعرضهمش ولا بيحفظهمش في قاعدة البيانات.
        </p>
        <div className="row">
          <span className={status?.configured ? "ok" : "warn"}>{status ? (status.configured ? "حساب الـERP متظبط." : "حساب الـERP لسه مش متظبط.") : "…"}</span>
          <button onClick={runTest} disabled={busy || !status?.configured}>اختبر الاتصال</button>
        </div>
        {status && !status.configured && (
          <p className="note">ظبّطه من الترمينال في فولدر web: <span className="ltr">npx cf workers secrets update ETA_CLIENT_ID --worker eta-receipts --type secret_text</span> وكمان ETA_CLIENT_SECRET بنفس الطريقة.</p>
        )}
        {test && <p className={test.ok ? "ok" : "warn"}>{test.message} <span className="note">({test.ms} ms)</span></p>}
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>2. هات الفواتير المستلمة</h2>
        <p className="note">بيجيب كل المستندات المستلمة (المشتريات) من التاريخ ده لحد النهارده بالـAPI الرسمي (طلب كل ثانيتين، فترات 30 يوم)، وبعدين أصناف كل فاتورة جديدة. الأصناف الجديدة بتتضاف لقايمة الأصناف، والموجودة بيتحدث آخر سعر شراء ليها. سعر البيع والضريبة ما بيتغيروش. قراءة بس، ما بيتغيرش حاجة عند المصلحة.</p>
        <div className="row">
          <label>من تاريخ<input className="ltr" type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
          <button className="primary" onClick={sync} disabled={busy || !status?.configured || !from}>هات الفواتير المستلمة</button>
          {running && <button onClick={() => { stop.current = true; }}>إلغاء</button>}
        </div>
        {status && !status.configured && <p className="note">ظبّط حساب الـERP الأول.</p>}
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
