import { useEffect, useState } from "react";
import type { AppSettings } from "../core/catalog";
import { api, type EtaNotifications } from "./api";
import { DesktopImport } from "./DesktopImport";

type Field = [keyof AppSettings, string, boolean?];

const FIELDS: Field[] = [
  ["rin", "رقم التسجيل الضريبي (RIN)", true],
  ["companyTradeName", "الاسم التجاري"],
  ["branchCode", "كود الفرع", true],
  ["activityCode", "كود النشاط", true],
  ["deviceSerialNumber", "سيريال الجهاز", true],
  ["governate", "المحافظة"],
  ["regionCity", "المدينة / القسم"],
  ["street", "الشارع"],
  ["buildingNumber", "رقم المبنى", true],
  ["postalCode", "الرقم البريدي", true],
  ["receiptPrefix", "بادئة رقم الإيصال", true],
];

const KIND: Record<string, string> = { receipts: "إيصالات", documents: "فواتير", documentpackages: "حزمة مستندات" };

/** عنوان Worker الإشعارات: نفس عنوان التطبيق بس eta-callback بدل eta-receipts (callback/cloudflare.config.ts). */
function callbackUrl(): string {
  const h = window.location.host;
  return h.startsWith("eta-receipts.") ? `https://eta-callback.${h.slice("eta-receipts.".length)}` : "https://eta-callback.<حسابك>.workers.dev";
}

/** عنوان إشعارات المصلحة اللي بيتكتب في البوابة، وهل وصل حاجة. */
function EtaCallback() {
  const [n, setN] = useState<EtaNotifications | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { api.etaNotifications().then(setN).catch(e => setErr(e.message)); }, []);
  return (
    <div className="card">
      <h2>إشعارات المصلحة</h2>
      <p className="note">المصلحة بتبعت أول ما حالة إيصال أو فاتورة مستلمة تتغير، بدل ما تستنى المتابعة كل 10 دقايق (اللي فاضلة شغالة برضه).
        في بوابة المصلحة (إعدادات الـERP) اكتب العنوان ده في Callback URL، ونفس المفتاح اللي حاطه على Worker اسمه eta-callback
        (Settings ← Variables and Secrets، باسم ETA_CALLBACK_KEY) في API Key.</p>
      <label>Callback URL<input className="ltr" readOnly value={callbackUrl()} onFocus={e => e.target.select()} /></label>
      {err && <span className="warn">{err}</span>}
      {n && <>
        {n.last.length === 0 ? <p className="note">لسه ما وصلش ولا إشعار.</p> : (
          <ul className="note">{n.last.map((l, i) => (
            <li key={i}>{new Date(l.receivedAt).toLocaleString("ar-EG")}: {KIND[l.kind] ?? l.kind} ({l.count})
              {l.result.updated ? `، اتحدث ${l.result.updated}` : ""}{l.result.queued ? `، ${l.result.queued} فاتورة جديدة` : ""}</li>
          ))}</ul>
        )}
        {n.pendingDocs > 0 && <p className="note">{n.pendingDocs} فاتورة جديدة مستنية تتجاب سطورها (كل 10 دقايق).</p>}
      </>}
    </div>
  );
}

export function SettingsPage({ onSaved }: { onSaved: () => void }) {
  const [s, setS] = useState<AppSettings | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [nextPrev, setNextPrev] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [importText, setImportText] = useState("");
  const [importItems, setImportItems] = useState(true);
  const [busy, setBusy] = useState(false);

  const load = (r: { settings: AppSettings; problems: string[]; nextPreviousUuid: string }) => {
    setS(r.settings); setProblems(r.problems); setNextPrev(r.nextPreviousUuid);
  };
  useEffect(() => { api.settings().then(load).catch(e => setErr(e.message)); }, []);
  if (!s) return <div className="card">{err ? <span className="warn">{err}</span> : "بحمّل…"}</div>;

  const set = <K extends keyof AppSettings>(k: K, v: AppSettings[K]) => setS({ ...s, [k]: v });

  const save = async () => {
    setBusy(true); setMsg(""); setErr("");
    try { load(await api.saveSettings(s)); setMsg("اتحفظ."); onSaved(); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const doImport = async () => {
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await api.importReceipt(importText, importItems);
      load(r);
      setMsg(`اتملت البيانات من الإيصال ${r.receiptNumber}${r.status ? ` (${r.status})` : ""}. ` +
        (r.uuidVerified ? "الـUUID اتحسب وطلع مطابق. " : "تنبيه: الـUUID اللي اتحسب مش مطابق للي في الإيصال. ") +
        (importItems ? `اتضاف ${r.itemsAdded} صنف من ${r.itemsInReceipt}.` : ""));
      setImportText("");
      onSaved();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <>
      <EtaCallback />
      <DesktopImport onDone={() => { void api.settings().then(load); onSaved(); }} />
      <div className="card">
        <h2>املا من إيصال قديم</h2>
        <p className="note">الزق JSON آخر إيصال من البوابة (اللي فيه rawDocument). بياخد منه بيانات البائع والسيريال و UUID آخر إيصال والأصناف.</p>
        <textarea className="ltr" rows={4} value={importText} onChange={e => setImportText(e.target.value)} placeholder='{"rawDocument":"…"}' />
        <div className="row" style={{ marginTop: ".5rem" }}>
          <button onClick={doImport} disabled={busy || !importText.trim()}>املا من الإيصال</button>
          <label className="check"><input type="checkbox" checked={importItems} onChange={e => setImportItems(e.target.checked)} /> ضيف الأصناف اللي في الإيصال</label>
        </div>
      </div>

      <div className="card">
        <h2>بيانات البائع والجهاز</h2>
        <div className="grid">
          {FIELDS.map(([k, label, ltr]) => (
            <label key={k}>{label}
              <input className={ltr ? "ltr" : ""} value={String(s[k] ?? "")} onChange={e => set(k, e.target.value as never)} />
            </label>
          ))}
          <label>رقم الإيصال الجاي
            <input className="ltr" type="number" min={1} value={s.nextReceiptNumber} onChange={e => set("nextReceiptNumber", parseInt(e.target.value || "0", 10))} />
          </label>
          <label>عنوان البوابة
            <input className="ltr" value={s.portalUrl} onChange={e => set("portalUrl", e.target.value)} />
          </label>
        </div>

        <h2>سلسلة الإيصالات (previousUUID)</h2>
        <p className="note">كل إيصال بيتربط باللي قبله، وأول واحد بآخر إيصال من تطبيق المصلحة لو كتبت الـUUID بتاعه. لو المصلحة رفضت الربط، اقفل الاختيار ده.</p>
        <label className="check"><input type="checkbox" checked={s.chainPreviousUuid} onChange={e => set("chainPreviousUuid", e.target.checked)} /> اربط كل إيصال بالإيصال اللي قبله</label>
        <label style={{ marginTop: ".5rem" }}>UUID آخر إيصال من تطبيق المصلحة (اختياري)
          <input className="ltr" value={s.firstPreviousUuid} onChange={e => set("firstPreviousUuid", e.target.value)} placeholder="64 حرف" />
        </label>
        <p className="note">الإيصال الجاي هيتربط بـ: <span className="ltr">{nextPrev || "(فاضي)"}</span></p>

        <h2>المخزون والإرسال</h2>
        <label>المخزون يبدأ من يوم (فواتير الشراء والمرتجعات والإيصالات اللي قبله ما بتتحسبش في المخزون)
          <input className="ltr" type="date" value={s.stockStartDate} onChange={e => set("stockStartDate", e.target.value)} />
        </label>
        <label className="check"><input type="checkbox" checked={s.autoSubmit} onChange={e => set("autoSubmit", e.target.checked)} /> ابعت الإيصالات للمصلحة لوحدها (كل 10 دقايق). الإيصالات اللي فيها صنف عليه قيد صرف بتستنى موافقتك.</label>
        <label>كود GPC لطلبات أكواد EGS الجديدة (8 أرقام، الأدوية: 10005845)
          <input className="ltr" value={s.defaultGpc} onChange={e => set("defaultGpc", e.target.value)} />
        </label>
        <label className="check"><input type="checkbox" checked={s.autoRequestCodes} onChange={e => set("autoRequestCodes", e.target.checked)} /> اطلب أكواد الأصناف لوحدها: طلب استخدام كود GS1 للباركود اللي مش مسجل استخدامه ليك، أو طلب استخدام كود EGS بتاع المورد نفسه للصنف اللي ليه كود EGS عند المورد بس (مش كود جديد).</label>

        <div className="row" style={{ marginTop: "1rem" }}>
          <button className="primary" onClick={save} disabled={busy}>حفظ</button>
          {msg && <span className="ok">{msg}</span>}
          {err && <span className="warn">{err}</span>}
        </div>
        {problems.length > 0 && <p className="box-warn">ناقص قبل الإصدار: {problems.join("، ")}</p>}
      </div>
    </>
  );
}
