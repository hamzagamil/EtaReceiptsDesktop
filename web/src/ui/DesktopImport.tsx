import { useRef, useState } from "react";
import type { AppSettings, CatalogItem } from "../core/catalog";
import type { ReceiptRecord } from "../core/model";
import type { ReceivedInvoice } from "../core/portal";
import { chunks, desktopItems, desktopReceipts, desktopReceived, desktopSettings, detectDesktopFile } from "../core/desktop";
import { api } from "./api";

interface Loaded {
  settings?: AppSettings;
  items?: CatalogItem[];
  receipts?: ReceiptRecord[];
  received?: ReceivedInvoice[];
  unknown: string[];
}

interface WebState { receipts: number; lastNumber: string | null; lastUuid: string | null; items: number; received: number }

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch("/api" + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  if (!r.ok) throw new Error((j as { error?: string } | null)?.error ?? `الخادم رد بـ${r.status}`);
  return j as T;
}

export function DesktopImport({ onDone }: { onDone: () => void }) {
  const [data, setData] = useState<Loaded | null>(null);
  const [web, setWeb] = useState<WebState | null>(null);
  const [use, setUse] = useState({ settings: true, items: true, receipts: true, received: true });
  const [overwrite, setOverwrite] = useState(false);
  const [progress, setProgress] = useState("");
  const [result, setResult] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // بيتقفل فوراً مع أول دوسة (الـstate بياخد وقت)، عشان دوستين ورا بعض ما يشغلوش الاستيراد مرتين
  const running = useRef(false);

  const pick = async (files: FileList | null) => {
    setErr(""); setResult([]); setProgress("");
    if (!files?.length) return;
    const out: Loaded = { unknown: [] };
    try {
      for (const f of Array.from(files)) {
        const text = await f.text();
        const kind = detectDesktopFile(text);
        if (kind === "settings") out.settings = desktopSettings(text);
        else if (kind === "items") out.items = desktopItems(text);
        else if (kind === "receipts") out.receipts = desktopReceipts(text);
        else if (kind === "received") out.received = desktopReceived(text);
        else out.unknown.push(f.name);
      }
      setData(out);
      setWeb(await fetch("/api/import/state").then(r => r.json() as Promise<WebState>));
    } catch (e) { setErr((e as Error).message); }
  };

  const run = async () => {
    if (!data || running.current) return;
    running.current = true;
    setBusy(true); setErr(""); setResult([]);
    const done: string[] = [];
    try {
      if (use.items && data.items?.length) {
        let a = 0, u = 0, s = 0;
        const parts = chunks(data.items, 250);
        for (let i = 0; i < parts.length; i++) {
          setProgress(`الأصناف: دفعة ${i + 1} من ${parts.length}`);
          const r = await post<{ added: number; updated: number; skipped: number }>("/import/items", { items: parts[i], overwrite });
          a += r.added; u += r.updated; s += r.skipped;
        }
        done.push(`الأصناف: ${a} جديد${overwrite ? `، ${u} اتحدّث` : ""}، ${s} كان موجود${overwrite ? "" : " وما اتغيرش"}.`);
      }
      if (use.receipts && data.receipts?.length) {
        let a = 0, s = 0;
        const parts = chunks(data.receipts, 50);
        for (let i = 0; i < parts.length; i++) {
          setProgress(`الإيصالات: دفعة ${i + 1} من ${parts.length}`);
          const r = await post<{ added: number; skipped: number }>("/import/receipts", { receipts: parts[i] });
          a += r.added; s += r.skipped;
        }
        done.push(`الإيصالات: ${a} اتستورد${s ? `، ${s} كان موجود قبل كده` : ""}. كل UUID اتراجع على مستنده والسلسلة متصلة.`);
      }
      if (use.received && data.received?.length) {
        let a = 0, u = 0, s = 0;
        const parts = chunks(data.received, 80);
        for (let i = 0; i < parts.length; i++) {
          setProgress(`الفواتير المستلمة: دفعة ${i + 1} من ${parts.length}`);
          const r = await post<{ added: number; updated: number; skipped: number }>("/import/received", { invoices: parts[i] });
          a += r.added; u += r.updated; s += r.skipped;
        }
        done.push(`الفواتير المستلمة: ${a} جديد، ${u} اتحدّث${s ? `، ${s} اتساب (الموجود أكمل)` : ""}.`);
      }
      if (use.settings && data.settings) {
        setProgress("الإعدادات…");
        const current = (await api.settings()).settings;
        // رقم الإيصال الجاي ما يرجعش لورا أبداً
        const next = Math.max(data.settings.nextReceiptNumber, current.nextReceiptNumber);
        await api.saveSettings({ ...data.settings, nextReceiptNumber: next });
        done.push(`الإعدادات: اتنقلت، ورقم الإيصال الجاي ${next}.`);
      }
      setProgress("");
      setResult(done);
      setWeb(await fetch("/api/import/state").then(r => r.json() as Promise<WebState>));
      onDone();
    } catch (e) {
      setProgress("");
      setResult(done);
      setErr((e as Error).message);
    } finally { setBusy(false); running.current = false; }
  };

  const lastDesk = data?.receipts?.at(-1);
  const conflict = !!(web && web.receipts > 0 && data?.receipts?.length && use.receipts);

  return (
    <div className="card">
      <h2 style={{ marginTop: 0 }}>استيراد من تطبيق الديسكتوب</h2>
      <p className="note">
        اختار الملفات من فولدر <span className="ltr">%AppData%\EtaReceiptsDesktop</span> على جهاز الديسكتوب (settings.json و items.json و receipts.json و received.json).
        التطبيق بيعرف كل ملف من محتواه. لو عملت الاستيراد مرتين، اللي اتستورد قبل كده بيتعدّى.
      </p>
      <input type="file" accept=".json,application/json" multiple onChange={e => void pick(e.target.files)} disabled={busy} />

      {data && (
        <div style={{ marginTop: ".8rem", display: "grid", gap: ".35rem" }}>
          <label className="check"><input type="checkbox" checked={use.settings && !!data.settings} disabled={!data.settings} onChange={e => setUse({ ...use, settings: e.target.checked })} />
            الإعدادات {data.settings ? `(RIN ${data.settings.rin}، رقم الإيصال الجاي ${data.settings.nextReceiptNumber})` : "(مش موجودة)"}</label>
          <label className="check"><input type="checkbox" checked={use.items && !!data.items?.length} disabled={!data.items?.length} onChange={e => setUse({ ...use, items: e.target.checked })} />
            الأصناف ({data.items?.length ?? 0})</label>
          {use.items && !!data.items?.length && (
            <label className="check" style={{ marginInlineStart: "1.6rem" }}><input type="checkbox" checked={overwrite} onChange={e => setOverwrite(e.target.checked)} />
              الصنف اللي موجود في الويب بنفس الكود ياخد بيانات الديسكتوب (سعره واسمه)</label>
          )}
          <label className="check"><input type="checkbox" checked={use.receipts && !!data.receipts?.length} disabled={!data.receipts?.length} onChange={e => setUse({ ...use, receipts: e.target.checked })} />
            الإيصالات ({data.receipts?.length ?? 0}{lastDesk ? `، آخرها ${lastDesk.receiptNumber}` : ""}{data.receipts?.length ? `، ${data.receipts.filter(r => r.exportedZip).length} منهم اتحطوا في ZIP قبل كده` : ""})</label>
          <label className="check"><input type="checkbox" checked={use.received && !!data.received?.length} disabled={!data.received?.length} onChange={e => setUse({ ...use, received: e.target.checked })} />
            الفواتير المستلمة ({data.received?.length ?? 0})</label>
          {data.unknown.length > 0 && <p className="warn">ملفات مش معروفة اتسابت: {data.unknown.join("، ")}</p>}
          {web && <p className="note">في الويب دلوقتي: {web.items} صنف، {web.receipts} إيصال{web.lastNumber ? ` (آخرهم ${web.lastNumber})` : ""}، {web.received} فاتورة مستلمة.</p>}
          {conflict && <p className="box-warn">فيه إيصالات في الويب بالفعل. الاستيراد هيكمّل بس لو إيصالات الديسكتوب بتتربط بآخر إيصال هنا؛ غير كده هيتوقف من غير ما يحفظ حاجة، عشان السلسلة ما تتفرعش.</p>}
          <p className="box-warn">بعد الاستيراد، بطّل تصدر إيصالات من تطبيق الديسكتوب. الاتنين على نفس السيريال ونفس السلسلة، فلو اتصدر من الاتنين الأرقام والسلسلة هيتلخبطوا.</p>
          <div className="row">
            <button className="primary" onClick={run} disabled={busy}>استورد</button>
            {progress && <span className="note">{progress}</span>}
          </div>
        </div>
      )}
      {result.length > 0 && <ul className="ok">{result.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      {err && <p className="warn">وقف: {err}</p>}
    </div>
  );
}
