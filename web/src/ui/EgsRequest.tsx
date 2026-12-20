// طلب كود EGS للصنف من المصلحة: الطلب بيتملا من الصنف، البائع يراجعه كامل، وبيتبعت بس لما يدوس «ابعت».
import { useEffect, useMemo, useRef, useState } from "react";
import type { CatalogItem } from "../core/catalog";
import { egsRequestBody, egsRequestProblems, suggestEgsRequest, type EgsRequestInput, type GpcCode } from "../core/codes";
import { api, type CodeRequestsResponse } from "./api";

const today = () => new Date().toISOString().slice(0, 10);
const STATUS: Record<string, [string, string]> = {
  approved: ["ok", "اتوافق عليه"], submitted: ["note", "مستني موافقة المصلحة"], rejected: ["warn", "اترفض"],
};
const statusOf = (s: string) => STATUS[s.toLowerCase()] ?? ["note", s];

export function EgsRequest({ item, items, rin, onClose, onSent }: {
  item: CatalogItem; items: CatalogItem[]; rin: string; onClose: () => void; onSent: () => void;
}) {
  const [f, setF] = useState<EgsRequestInput>(() => suggestEgsRequest(item, rin, items, today()));
  const [state, setState] = useState<CodeRequestsResponse | null>(null);
  const [q, setQ] = useState("");
  const [gpc, setGpc] = useState<GpcCode[]>([]);
  const [gpcNote, setGpcNote] = useState("");
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const sending = useRef(false);

  // الرقم الداخلي من السيرفر: أكبر من كل الأكواد والطلبات اللي قبل كده (حتى المرفوضة)، فما بيتكررش
  const takeNumber = (s: CodeRequestsResponse) => { if (s.nextNumber) setF(x => ({ ...x, itemCode: `EG-${rin.trim()}-${s.nextNumber}` })); };

  useEffect(() => {
    api.codeRequests().then(s => {
      setState(s);
      takeNumber(s);
      // كود GPC من الإعدادات (الأدوية)، وإلا أول كود استخدمته قبل كده كاقتراح. البحث لسه موجود لأي نوع تاني.
      const gpc = s.defaultGpc?.trim() || s.parents[0]?.code;
      if (gpc) setF(x => (x.parentCode ? x : { ...x, parentCode: gpc }));
    }).catch(() => {});
  }, []);

  const problems = useMemo(() => egsRequestProblems(f, rin), [f, rin]);
  const body = useMemo(() => egsRequestBody(f), [f]);
  const set = <K extends keyof EgsRequestInput>(k: K, v: EgsRequestInput[K]) => { setF({ ...f, [k]: v }); setReview(false); };
  const pendingFor = state && Object.entries(state.pending).find(([id]) => id === item.id)?.[1];

  const search = async () => {
    setBusy(true); setGpcNote(""); setErr("");
    try {
      const r = await api.gpc(q);
      setGpc(r.results);
      if (!r.results.length) setGpcNote("ما لقيتش كود GPC بالكلمة دي. جرّب كلمة إنجليزي (زي Medicine أو Vitamin)، أو اكتب الكود لو عارفه.");
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const send = async () => {
    if (sending.current || problems.length) return;
    sending.current = true; setBusy(true); setErr(""); setMsg("");
    try {
      await api.requestCode(item.id, f);
      setMsg(`اتبعت طلب الكود ${f.itemCode}. المصلحة بتراجعه؛ لما يتوافق عليه الصنف هياخد الكود لوحده لما تدوس «حدّث حالة الطلبات».`);
      setReview(false);
      onSent();
      setState(await api.codeRequests());
    } catch (e) {
      setErr((e as Error).message);
      // لو الرقم اتاخد: ناخد الرقم الجديد والطلب يرجع للمراجعة
      try { const s = await api.codeRequests(); setState(s); takeNumber(s); setReview(false); } catch { /* الغلط الأصلي ظاهر */ }
    }
    finally { setBusy(false); sending.current = false; }
  };

  return (
    <div className="card" style={{ marginTop: ".8rem" }}>
      <h3 style={{ marginTop: 0 }}>طلب كود EGS لـ«{item.name}»</h3>
      {pendingFor && <p className="note">فيه طلب للصنف ده بالكود <span className="ltr">{pendingFor}</span> مستني موافقة المصلحة.</p>}
      <div className="row">
        <label>الكود (رقم التسجيل + رقم داخلي جديد، بيتحدد لوحده)<input className="ltr" size={28} value={f.itemCode} readOnly /></label>
        <label>من تاريخ<input className="ltr" type="date" value={f.activeFrom} onChange={e => set("activeFrom", e.target.value)} /></label>
      </div>
      <div className="row">
        <label>الاسم بالعربي<input size={30} value={f.codeNameAr} onChange={e => set("codeNameAr", e.target.value)} /></label>
        <label>الاسم بالإنجليزي<input className="ltr" size={30} value={f.codeName} onChange={e => set("codeName", e.target.value)} /></label>
      </div>
      <div className="row">
        <label>وصف بالعربي (اختياري)<input size={30} value={f.descriptionAr ?? ""} onChange={e => set("descriptionAr", e.target.value)} /></label>
        <label>وصف بالإنجليزي (اختياري)<input className="ltr" size={30} value={f.description ?? ""} onChange={e => set("description", e.target.value)} /></label>
      </div>
      <label>كود GPC (مستوى 4): نوع المنتج عند المصلحة. لو غلط المصلحة بترفض الطلب.
        <input className="ltr" size={10} value={f.parentCode} onChange={e => set("parentCode", e.target.value.trim())} placeholder="8 أرقام" />
      </label>
      {state && state.parents.length > 0 && (
        <p className="note">استخدمت قبل كده: {state.parents.slice(0, 6).map(g => (
          <a key={g.code} href="#" onClick={e => { e.preventDefault(); set("parentCode", g.code); }}><span className="ltr">{g.code}</span>{g.name ? ` ${g.name}` : ""} </a>
        ))}</p>
      )}
      <div className="row">
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="دوّر على كود GPC (بالإنجليزي أو الرقم)" onKeyDown={e => { if (e.key === "Enter") void search(); }} />
        <button onClick={search} disabled={busy || q.trim().length < 2}>دوّر عند المصلحة</button>
      </div>
      {gpcNote && <p className="note">{gpcNote}</p>}
      {gpc.length > 0 && (
        <div className="pick" style={{ maxHeight: 200 }}>
          {gpc.map(g => (
            <div key={g.code} className={g.code === f.parentCode ? "on" : ""} onClick={() => set("parentCode", g.code)}>
              <span className="ltr">{g.code}</span> {g.nameAr || g.name}
              <div className="note" style={{ padding: 0, border: 0 }}>{g.nameAr && g.name ? g.name : ""} {g.level}</div>
            </div>
          ))}
        </div>
      )}

      {problems.length > 0 && <p className="warn">ناقص: {problems.join("، ")}</p>}
      {!review ? (
        <div className="row" style={{ marginTop: ".5rem" }}>
          <button className="primary" onClick={() => setReview(true)} disabled={problems.length > 0 || busy}>راجع الطلب</button>
          <button onClick={onClose} disabled={busy}>اقفل</button>
        </div>
      ) : (
        <>
          <p className="note">ده اللي هيتبعت للمصلحة بالظبط. الطلب بيروح لموظفين المصلحة يوافقوا عليه، والكود ما ينفعش في الإيصالات غير بعد الموافقة.</p>
          <pre className="json ltr">{JSON.stringify(body, null, 2)}</pre>
          <div className="row">
            <button className="primary" onClick={send} disabled={busy}>ابعت الطلب للمصلحة</button>
            <button onClick={() => setReview(false)} disabled={busy}>عدّل</button>
          </div>
        </>
      )}
      {err && <p className="warn">{err}</p>}
      {msg && <p className="ok">{msg}</p>}
    </div>
  );
}

/** طلبات الأكواد وحالتها، وتحديثها من المصلحة (بيربط الأصناف اللي اتوافق عليها). */
export function CodeRequests({ onChanged }: { onChanged: () => void }) {
  const [state, setState] = useState<CodeRequestsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  useEffect(() => { api.codeRequests().then(setState).catch(e => setErr((e as Error).message)); }, []);
  const refresh = async () => {
    setBusy(true); setErr(""); setMsg("");
    try {
      const s = await api.codeRequests(true);
      setState(s);
      setMsg(`اتحدثت ${s.requests.length} طلب.` + (s.linked.length ? ` اتوافق على ${s.linked.length} واتربطت بأصنافها: ${s.linked.join("، ")}.` : "")
        + (s.added ? ` واتضاف ${s.added} صنف بأكواد معتمدة جديدة.` : ""));
      if (s.linked.length || s.added) onChanged();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const recent = state?.requests.slice(0, 30) ?? [];
  return (
    <div className="card" style={{ marginTop: ".8rem" }}>
      <div className="row">
        <h3 style={{ margin: 0 }}>طلبات أكواد EGS</h3>
        <button onClick={refresh} disabled={busy}>حدّث حالة الطلبات</button>
        {state?.refreshedAt && <span className="note">آخر تحديث {state.refreshedAt.slice(0, 16).replace("T", " ")}</span>}
      </div>
      {err && <p className="warn">{err}</p>}
      {msg && <p className="ok">{msg}</p>}
      {recent.length > 0 ? (
        <table>
          <thead><tr><th>الكود</th><th>الاسم</th><th>الحالة</th></tr></thead>
          <tbody>
            {recent.map(r => { const [cls, label] = statusOf(r.status); return (
              <tr key={r.itemCode + r.requestId}><td className="ltr note">{r.itemCode}</td><td>{r.codeName}</td><td className={cls}>{label}</td></tr>
            ); })}
          </tbody>
        </table>
      ) : <p className="note">مفيش طلبات متسجلة هنا. دوس «حدّث» عشان تجيب طلباتك من المصلحة.</p>}
    </div>
  );
}
