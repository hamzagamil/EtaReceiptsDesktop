import { useEffect, useState } from "react";
import { api, localTime, type ReceiptStats } from "./api";
import { EtaSubmit } from "./EtaSubmit";
import { ZipUpload } from "./ZipUpload";

export function ZipsPage({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [zips, setZips] = useState<{ name: string; receipts: number; exportedAt: string }[]>([]);
  const [stats, setStats] = useState<ReceiptStats | null>(null);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try { const r = await api.zips(); setZips(r.zips); setStats(r.stats); } catch (e) { setErr((e as Error).message); }
  };
  useEffect(() => { void load(); }, [version]);

  const make = async () => {
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await api.makeZips();
      if (r.zips.length === 0) setMsg("مفيش إيصالات جديدة.");
      else setMsg(r.zips.length === 1
        ? `اتعمل ${r.zips[0].name} فيه ${r.zips[0].receipts} إيصال في ${r.zips[0].files} ملف JSON. نزّله وارفعه.`
        : `اتعمل ${r.zips.length} ملف ZIP. ارفعهم بالترتيب: ${r.zips.map(z => z.name).join("، ")}`);
      await load(); onChanged();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const giveBack = async (name: string) => {
    if (!confirm(`ترجّع إيصالات ${name} لقايمة الانتظار؟ استخدمها بس لو الرفع فشل أو المصلحة رفضت الملف.`)) return;
    setBusy(true); setMsg(""); setErr("");
    try { const r = await api.returnZip(name); setMsg(`رجعت ${r.returned} إيصال لقايمة الانتظار.`); await load(); onChanged(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <>
      <EtaSubmit version={version} onChanged={() => { void load(); onChanged(); }} />
      <ZipUpload onChanged={() => { void load(); onChanged(); }} />
      <div className="card">
        <h2 style={{ marginTop: 0 }}>أو: 1. اعمل ملف ZIP</h2>
        <p>{stats ? (stats.pending === 0 ? "كل الإيصالات اتحطت في ZIP قبل كده." : `${stats.pending} إيصال مستنيين يتحطوا في ZIP (أقدمهم ${localTime(stats.oldestPending ?? "")}).`) : "…"}</p>
        <p className="note">كل ملف JSON جواه لحد 500 إيصال ومش أكبر من 2.5 ميجا، وكل ZIP لحد 100 ملف ومش أكبر من 25 ميجا، زي حدود صفحة Upload Receipts.</p>
        <button className="primary" onClick={make} disabled={busy || !stats?.pending}>اعمل ZIP بالإيصالات الجديدة</button>
        {msg && <p className="ok">{msg}</p>}
        {err && <p className="warn">{err}</p>}
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>2. نزّل الملف وارفعه على البوابة</h2>
        <p className="note">افتح البوابة، وروح Receipts ثم Upload Receipts، وارفع الملف. أو ابعتهم مباشرة من «إرسال للمصلحة» فوق.</p>
        <table>
          <thead><tr><th>الملف</th><th className="num">إيصالات</th><th>اتعمل</th><th></th></tr></thead>
          <tbody>
            {zips.map(z => (
              <tr key={z.name}>
                <td className="ltr">{z.name}</td>
                <td className="num">{z.receipts}</td>
                <td className="ltr note">{localTime(z.exportedAt)}</td>
                <td>
                  <div className="row">
                    <a href={api.zipUrl(z.name)} download={z.name}><button>نزّل</button></a>
                    <button className="danger" onClick={() => giveBack(z.name)} disabled={busy}>رجّع لقايمة الانتظار</button>
                  </div>
                </td>
              </tr>
            ))}
            {zips.length === 0 && <tr><td colSpan={4} className="note">مفيش ملفات لسه.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
