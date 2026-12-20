import { useEffect, useMemo, useState } from "react";
import { Defaults } from "../core/model";
import { show, parseNumber, strip } from "../core/money";
import { isOwnCode, supplierCodeList, type CatalogItem } from "../core/catalog";
import { CodeRequests, EgsRequest } from "./EgsRequest";
import { AutoCodes } from "./AutoCodes";
import { api, matches } from "./api";

const UNIT_TYPES = ["EA", "BOX", "KGM", "GRM", "LTR", "PCE"];

interface Form {
  id: string | null; name: string; itemType: string; itemCode: string; internalCode: string; unitType: string;
  price: string; vat14: boolean; voiceAliases: string; restricted: boolean;
}

const emptyForm: Form = { id: null, name: "", itemType: "GS1", itemCode: "", internalCode: "", unitType: "EA", price: "", vat14: false, voiceAliases: "", restricted: false };

export function ItemsPage({ items, rin, sold, remaining, reload }: { items: CatalogItem[]; rin: string; sold: Record<string, string>; remaining: Record<string, string>; reload: () => Promise<void> }) {
  const [requestFor, setRequestFor] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [f, setF] = useState<Form>(emptyForm);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  const found = useMemo(() => items.filter(i => !q.trim() || matches(`${i.name} ${i.itemCode} ${i.internalCode} ${i.voiceAliases}`, q)), [items, q]);
  const noPrice = items.filter(i => !parseNumber(i.unitPrice)?.gt(0)).length;

  const pick = (i: CatalogItem) => {
    setF({ id: i.id, name: i.name, itemType: i.itemType, itemCode: i.itemCode, internalCode: i.internalCode, unitType: i.unitType,
      price: i.unitPrice === "0" ? "" : i.unitPrice, vat14: i.taxes.some(t => t.taxType === "T1"), voiceAliases: i.voiceAliases, restricted: !!i.restricted });
    setMsg(""); setErr("");
  };
  useEffect(() => { if (f.id && !items.some(i => i.id === f.id)) setF(emptyForm); }, [items, f.id]);

  const save = async () => {
    setBusy(true); setMsg(""); setErr("");
    try {
      const old = items.find(i => i.id === f.id);
      const otherTaxes = (old?.taxes ?? []).filter(t => t.taxType !== "T1");
      const body = {
        name: f.name, itemType: f.itemType, itemCode: f.itemCode, internalCode: f.internalCode, unitType: f.unitType,
        unitPrice: f.price.trim() || "0", taxes: f.vat14 ? [Defaults.vat14, ...otherTaxes] : otherTaxes, voiceAliases: f.voiceAliases,
        restricted: f.restricted,
      };
      const saved = old ? await api.updateItem({ ...old, ...body }) : await api.createItem(body);
      await reload();
      setF(fm => ({ ...fm, id: saved.id }));
      setMsg("اتحفظ.");
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const remove = async () => {
    if (!f.id || !confirm(`تمسح "${f.name}"؟ الإيصالات اللي اتصدرت بيه مش هتتأثر.`)) return;
    setBusy(true);
    try { await api.deleteItem(f.id); await reload(); setF(emptyForm); setMsg("اتمسح الصنف."); }
    catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const unlink = async (it: CatalogItem, code: string) => {
    if (!confirm(`تفك ربط كود المورد ${code} من "${it.name}"؟\nصنف المورد هيرجع صنف لوحده من غير كود، وفواتيره الجاية هتتربط بيه هو مش بالصنف ده. الإيصالات اللي اتصدرت مش هتتأثر.`)) return;
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await api.unlinkItem(it.id, code);
      await reload();
      setF(fm => ({ ...fm, voiceAliases: r.item.voiceAliases }));
      setMsg(`اتفك الربط. "${r.restored.name}" رجع صنف لوحده${r.restored.itemCode ? "" : " من غير كود (مكتوب جنبه «من غير كود»)"}، ولو عايز تربطه بصنف تاني اربطه من شاشة الإيصال.`);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF({ ...f, [k]: v });

  const fixCodes = async () => {
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await api.fixCodes();
      await reload();
      setMsg(r.merged.length + r.changed.length + r.needCode.length === 0 ? "كل الأصناف بأكوادك؛ مفيش أكواد موردين."
        : `اتربط ${r.merged.length} صنف بكودك المعتمد، و${r.changed.length} اتحول للباركود (GS1).` +
          (r.needCode.length ? ` ${r.needCode.length} صنف لسه محتاج كودك (مكتوب جنبهم «من غير كود»): ${r.needCode.slice(0, 5).map(x => x.name).join("، ")}${r.needCode.length > 5 ? "…" : ""}` : ""));
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="split">
      <div className="card">
        <input style={{ width: "100%" }} value={q} onChange={e => setQ(e.target.value)} placeholder="دوّر بالاسم أو الكود" />
        <div className="row"><button onClick={fixCodes} disabled={busy}>اربط أكواد الموردين بأكوادي</button></div>
        <p className="note">{items.length} صنف، منهم {noPrice} من غير سعر.{q.trim() ? ` ${found.length} نتيجة.` : ""}{found.length > 300 ? " ظاهر أول 300." : ""}</p>
        <div className="list">
          <table>
            <thead><tr><th>الصنف</th><th>الكود</th><th className="num">السعر</th><th>الضريبة</th><th className="num">المباع</th><th className="num">الرصيد</th></tr></thead>
            <tbody>
              {found.slice(0, 300).map(i => (
                <tr key={i.id} className={"click" + (i.id === f.id ? " sel" : "")} onClick={() => pick(i)}>
                  <td>{i.name}{i.restricted && <span className="note"> · قيد صرف</span>}</td>
                  <td className="ltr note">{i.itemType} {i.itemCode || <span className="warn">من غير كود</span>}</td>
                  <td className="num">{parseNumber(i.unitPrice)?.gt(0) ? show(i.unitPrice) : <span className="warn">من غير سعر</span>}</td>
                  <td className="note">{i.taxes.length ? i.taxes.map(t => `${t.taxType} ${strip(t.rate)}٪`).join(" + ") : "بدون"}</td>
                  <td className="num">{sold[i.id] ?? ""}</td>
                  <td className="num"><b className={Number(remaining[i.id]) < 0 ? "warn" : ""}>{remaining[i.id] ?? ""}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card">
        <h2 style={{ marginTop: 0 }}>{f.id ? "تعديل الصنف" : "صنف جديد"}</h2>
        <div style={{ display: "grid", gap: ".5rem" }}>
          <label>الاسم<input value={f.name} onChange={e => set("name", e.target.value)} /></label>
          <label>نوع الكود
            <select value={f.itemType} onChange={e => set("itemType", e.target.value)}><option>GS1</option><option>EGS</option></select>
          </label>
          <label>كود الصنف عند المصلحة (GS1 أرقام، أو EGS بالشكل EG-RIN-كودك)<input className="ltr" value={f.itemCode} onChange={e => set("itemCode", e.target.value)} /></label>
          <label>الكود الداخلي (اختياري)<input className="ltr" value={f.internalCode} onChange={e => set("internalCode", e.target.value)} /></label>
          <label>الوحدة
            <select value={f.unitType} onChange={e => set("unitType", e.target.value)}>{[...new Set([f.unitType, ...UNIT_TYPES])].map(u => <option key={u}>{u}</option>)}</select>
          </label>
          <label>السعر قبل الضريبة (جنيه)<input className="ltr" inputMode="decimal" value={f.price} onChange={e => set("price", e.target.value)} /></label>
          <label className="check"><input type="checkbox" checked={f.vat14} onChange={e => set("vat14", e.target.checked)} /> عليه ضريبة قيمة مضافة 14٪ (T1 / V009)</label>
          <label className="check"><input type="checkbox" checked={f.restricted} onChange={e => set("restricted", e.target.checked)} /> عليه قيد صرف (الإيصال اللي فيه ما بيتبعتش للمصلحة غير بموافقتك)</label>
          <label>أسماء بتتقال بالصوت (اختياري، مفصولة بفاصلة)<input value={f.voiceAliases} onChange={e => set("voiceAliases", e.target.value)} placeholder="مثلاً: بنادول احمر، بنادول اكسترا" /></label>
          {f.id && (() => {
            const it = items.find(i => i.id === f.id);
            return it && parseNumber(it.lastCost)?.gt(0) ? <p className="note">آخر سعر شراء: {show(it.lastCost)} ج{it.lastCostDate ? ` (${it.lastCostDate.slice(0, 10)})` : ""}</p> : null;
          })()}
          {f.id && (() => {
            const it = items.find(i => i.id === f.id);
            const codes = it ? supplierCodeList(it) : [];
            if (!it || codes.length === 0) return null;
            return (
              <div className="note">
                أكواد موردين مربوطة بالصنف ده (فواتيرهم بتتسجل عليه):
                {codes.map(code => (
                  <div key={code} className="row">
                    <span className="ltr">{code}</span>
                    <button onClick={() => void unlink(it, code)} disabled={busy}>فك الربط</button>
                  </div>
                ))}
              </div>
            );
          })()}
        </div>
        <div className="row" style={{ marginTop: ".8rem" }}>
          <button className="primary" onClick={save} disabled={busy}>حفظ</button>
          <button onClick={() => { setF(emptyForm); setMsg("صنف جديد."); setErr(""); }}>صنف جديد</button>
          {f.id && <button className="danger" onClick={remove} disabled={busy}>مسح</button>}
        </div>
        {msg && <p className="ok">{msg}</p>}
        {err && <p className="warn">{err}</p>}
        {(() => {
          const it = f.id ? items.find(i => i.id === f.id) : undefined;
          if (!it || !rin || isOwnCode(it.itemType, it.itemCode, rin)) return null;
          return requestFor === it.id
            ? <EgsRequest key={it.id} item={it} items={items} rin={rin} onClose={() => setRequestFor(null)} onSent={() => void reload()} />
            : <p className="note">الصنف ده مالوش كود معتمد باسمك. <button onClick={() => setRequestFor(it.id)}>اطلب له كود EGS من المصلحة</button></p>;
        })()}
        <CodeRequests onChanged={() => void reload()} />
        <AutoCodes items={items} rin={rin} onChanged={() => void reload()} />
      </div>
    </div>
  );
}
