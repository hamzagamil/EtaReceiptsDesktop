// رفع ZIP إيصالات حقيقية (اتعملت على الديسكتوب أو تطبيق المصلحة): بتدخل الدفتر والمخزون، وبتتبعت للمصلحة زي أي إيصال.
// الإيصالات التجريبية بتترفض في السيرفر (worker/importer.ts).
import { useRef, useState } from "react";
import { readReceiptsZip, type ZipRead } from "../core/zipImport";
import { show } from "../core/money";

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch("/api" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j as { error?: string } | null)?.error ?? `الخادم رد بـ${r.status}`);
  return j as T;
}

export function ZipUpload({ onChanged }: { onChanged: () => void }) {
  const [read, setRead] = useState<(ZipRead & { name: string }) | null>(null);
  const [alreadySent, setAlreadySent] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const going = useRef(false);

  const pick = async (f: File | undefined) => {
    setRead(null); setMsg(""); setErr("");
    if (!f) return;
    try { setRead({ ...readReceiptsZip(new Uint8Array(await f.arrayBuffer()), f.name), name: f.name }); }
    catch (e) { setErr(`مش قادر أقرا الملف: ${(e as Error).message}`); }
  };

  const upload = async () => {
    if (!read?.receipts.length || going.current) return;
    going.current = true; setBusy(true); setMsg(""); setErr("");
    let added = 0, skipped = 0;
    try {
      const now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      const rs = read.receipts.map(r => alreadySent ? { ...r, exportedZip: read.name, exportedAtUtc: now } : r);
      // دفعات: الإيصالات دي من برّه سلسلة التطبيق (مش لازم تكمّل آخر إيصال)
      for (let i = 0; i < rs.length; i += 100) {
        const r = await post<{ added: number; skipped: number }>("/import/receipts", { receipts: rs.slice(i, i + 100), outside: true });
        added += r.added; skipped += r.skipped;
      }
      setMsg(`اتضاف ${added} إيصال${skipped ? `، و${skipped} كانوا موجودين` : ""}. ` +
        (alreadySent ? "اتعلّموا إنهم اترفعوا قبل كده." : "هيتبعتوا للمصلحة مع الإيصالات المستنية (لوحدهم لو الإرسال التلقائي شغال، أو من «إرسال للمصلحة»)."));
      setRead(null);
      onChanged();
    } catch (e) { setErr(`${(e as Error).message}${added ? ` (اتضاف ${added} قبل الوقفة)` : ""}`); }
    finally { going.current = false; setBusy(false); }
  };

  const total = read ? read.receipts.reduce((s, r) => s + Number(r.totalAmount || 0), 0) : 0;
  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>ارفع ZIP إيصالات</h2>
      <p className="note">
        لإيصالات بيع حقيقية اتعملت برّه التطبيق (الديسكتوب أو تطبيق المصلحة): ZIP فيه ملفات JSON، أو ملف JSON لوحده.
        الإيصالات بتدخل الدفتر والمخزون، وبتتبعت للمصلحة زي أي إيصال. لازم تكون برقم تسجيلك، والـUUID مطابق، ورقمها مش مستخدم.
        مش لازم تكمّل آخر إيصال ولا تكمّل بعض، وإيصالات التطبيق بتكمّل سلستها هي. الإيصالات التجريبية (وملف البيئة التجريبية) بتترفض.
      </p>
      <div className="row">
        <input type="file" accept=".zip,.json" onChange={e => void pick(e.target.files?.[0])} disabled={busy} />
      </div>
      {read && (
        <>
          <p>{read.files} ملف، {read.receipts.length} إيصال، إجمالي {show(total)} ج
            {read.receipts.length > 0 && <> — من {read.receipts[0].receiptNumber} لـ{read.receipts[read.receipts.length - 1].receiptNumber}</>}</p>
          {read.problems.length > 0 && <p className="warn">{read.problems.join("، ")}</p>}
          <label className="check"><input type="checkbox" checked={alreadySent} onChange={e => setAlreadySent(e.target.checked)} /> الإيصالات دي اترفعت على المصلحة قبل كده (ما تتبعتش تاني)</label>
          <div className="row"><button className="primary" onClick={upload} disabled={busy || !read.receipts.length}>ضيف الإيصالات</button></div>
        </>
      )}
      {msg && <p className="ok">{msg}</p>}
      {err && <p className="warn">{err}</p>}
    </div>
  );
}
