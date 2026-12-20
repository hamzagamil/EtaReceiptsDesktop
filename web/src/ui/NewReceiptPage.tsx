import { useMemo, useRef, useState } from "react";
import { isOwnCode, type CatalogItem } from "../core/catalog";
import { calculate } from "../core/eta";
import { D, parseNumber, show, strip, ZERO } from "../core/money";
import { PaymentMethods, type LineInput } from "../core/model";
import { api, matches } from "./api";
import { EgsRequest } from "./EgsRequest";

interface Draft { key: number; itemId: string; quantity: string; price: string; discount: string; }

let nextKey = 1;

export function NewReceiptPage({ items, rin, settingsProblems, onIssued, onItemsChanged }: {
  items: CatalogItem[]; rin: string; settingsProblems: string[]; onIssued: () => void; onItemsChanged: () => Promise<void>;
}) {
  const [lines, setLines] = useState<Draft[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [q, setQ] = useState("");
  const [pickId, setPickId] = useState<string | null>(null);
  const [qty, setQty] = useState("1");
  const [price, setPrice] = useState("");
  const [discount, setDiscount] = useState("");
  const [savePrices, setSavePrices] = useState(true);
  const [payment, setPayment] = useState<string>(PaymentMethods.Cash);
  const [buyerName, setBuyerName] = useState("");
  const [buyerMobile, setBuyerMobile] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const priceRef = useRef<HTMLInputElement>(null);
  // دوستين على «إصدار» ورا بعض ما يطلّعوش إيصالين
  const issuing = useRef(false);

  const byId = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
  const found = useMemo(() => (q.trim() ? items.filter(i => matches(`${i.name} ${i.itemCode} ${i.internalCode} ${i.voiceAliases}`, q)) : items).slice(0, 100), [items, q]);

  const choose = (id: string) => {
    setPickId(id);
    const it = byId.get(id);
    setPrice(it && parseNumber(it.unitPrice)?.gt(0) ? it.unitPrice : "");
    if (it && !parseNumber(it.unitPrice)?.gt(0)) setTimeout(() => priceRef.current?.focus(), 0);
  };

  const unitPriceOf = (l: Draft, it: CatalogItem | undefined) => parseNumber(l.price) ?? parseNumber(it?.unitPrice ?? "") ?? ZERO;

  /** الحسابات زي الـWorker بالظبط، عشان الإجمالي اللي ظاهر هو اللي هيتصدر. */
  const calc = useMemo(() => {
    const rows = lines.map(l => {
      const it = byId.get(l.itemId);
      const p = unitPriceOf(l, it);
      return { l, it, p, ok: !!it && p.gt(0) && !!parseNumber(l.quantity)?.gt(0) };
    });
    let totals = null, error = "";
    const good = rows.filter(r => r.ok);
    if (good.length > 0) {
      try {
        totals = calculate(good.map((r): LineInput => ({
          description: r.it!.name, internalCode: r.it!.internalCode, itemType: r.it!.itemType, itemCode: r.it!.itemCode, unitType: r.it!.unitType,
          quantity: D(parseNumber(r.l.quantity)!), unitPrice: r.p, discountAmount: parseNumber(r.l.discount) ?? ZERO, taxes: r.it!.taxes,
        })));
      } catch (e) { error = (e as Error).message; }
    }
    return { rows, totals, error, missing: rows.filter(r => !r.ok).length };
  }, [lines, byId]);

  const draftFromForm = (): Draft | null => {
    if (!pickId) { setErr("اختار صنف."); return null; }
    if (!parseNumber(qty)?.gt(0)) { setErr("الكمية مش صحيحة."); return null; }
    if (price.trim() && !parseNumber(price)) { setErr("السعر مش رقم."); return null; }
    if (discount.trim() && !parseNumber(discount)) { setErr("الخصم مش رقم."); return null; }
    setErr("");
    return { key: nextKey++, itemId: pickId, quantity: qty.trim(), price: price.trim(), discount: discount.trim() };
  };

  const add = () => {
    const d = draftFromForm(); if (!d) return;
    setLines([...lines, d]); setQty("1"); setDiscount(""); setQ(""); setPickId(null); setPrice("");
  };
  const update = () => {
    if (selected === null) return;
    const d = draftFromForm(); if (!d) return;
    setLines(lines.map(l => (l.key === selected ? { ...d, key: selected } : l)));
  };
  const removeLine = () => { setLines(lines.filter(l => l.key !== selected)); setSelected(null); };
  const selectLine = (l: Draft) => {
    setSelected(l.key); setPickId(l.itemId); setQty(l.quantity); setPrice(l.price || byId.get(l.itemId)?.unitPrice || ""); setDiscount(l.discount);
  };
  const clear = () => { setLines([]); setSelected(null); setBuyerName(""); setBuyerMobile(""); setErr(""); };

  const issue = async () => {
    if (issuing.current) return;
    issuing.current = true;
    setBusy(true); setMsg(""); setErr("");
    try {
      const r = await api.issue({
        lines: lines.map(l => ({ itemId: l.itemId, quantity: l.quantity, unitPrice: l.price || null, discount: l.discount || null })),
        buyer: { name: buyerName, mobileNumber: buyerMobile }, paymentMethod: payment, savePrices,
      });
      if ("held" in r) setMsg(`الإيصال (${show(r.held.totalAmount)} ج) مستني أكواد: ${r.held.note}. أول ما الأكواد تتقبل بيتصدر ويتبعت للمصلحة لوحده. تقدر تتابعه في صفحة الإيصالات.`);
      else setMsg(`اتصدر الإيصال ${r.receiptNumber} بإجمالي ${show(r.totalAmount)} ج.`);
      clear();
      onIssued();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); issuing.current = false; }
  };

  /** الأصناف اللي مستنية كود من المصلحة: الإيصال يتحفظ ويتصدر لوحده لما الأكواد تتقبل. */
  const hold = async () => {
    if (issuing.current) return;
    issuing.current = true;
    setBusy(true); setMsg(""); setErr("");
    try {
      const h = await api.holdReceipt({
        lines: lines.map(l => ({ itemId: l.itemId, quantity: l.quantity, unitPrice: l.price || null, discount: l.discount || null })),
        buyer: { name: buyerName, mobileNumber: buyerMobile }, paymentMethod: payment, savePrices,
      });
      setMsg(`اتحفظ الإيصال (${show(h.totalAmount)} ج) لحد ما المصلحة توافق على الأكواد. بيتفحص كل نص ساعة، وأول ما الأكواد تتقبل بيتصدر لوحده ويروح لقايمة الـZIP. تقدر تتابعه في صفحة الإيصالات.`);
      clear();
      onIssued();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); issuing.current = false; }
  };

  const picked = pickId ? byId.get(pickId) : undefined;

  // أصناف في الإيصال من غير كود معتمد باسم البائع (مثلاً جت من فاتورة شراء بكود EGS بتاع المورد)
  const needCode = useMemo(() => {
    if (!rin) return [];
    const ids = [...new Set(lines.map(l => l.itemId))];
    return ids.map(id => byId.get(id)).filter((it): it is CatalogItem => !!it && !isOwnCode(it.itemType, it.itemCode, rin));
  }, [lines, byId, rin]);

  const linkTo = async (from: CatalogItem, to: CatalogItem) => {
    setBusy(true); setErr(""); setMsg("");
    try {
      await api.mergeItem(from.id, to.id);
      setLines(ls => ls.map(l => (l.itemId === from.id ? { ...l, itemId: to.id } : l)));
      await onItemsChanged();
      setMsg(`"${from.name}" اتربط بـ"${to.name}" (${to.itemCode}). المرة الجاية فاتورة المورد هتتربط بيه لوحدها.`);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <>
      {settingsProblems.length > 0 && <p className="box-warn">كمّل الإعدادات الأول: {settingsProblems.join("، ")}</p>}
      <div className="split">
        <div className="card">
          <table>
            <thead><tr><th>الصنف</th><th className="num">الكمية</th><th className="num">السعر</th><th className="num">خصم</th><th className="num">الإجمالي</th></tr></thead>
            <tbody>
              {calc.rows.map(({ l, it, p, ok }) => {
                const line = ok && calc.totals ? calc.totals.lines[calc.rows.filter(r => r.ok).findIndex(r => r.l.key === l.key)] : null;
                return (
                  <tr key={l.key} className={"click" + (l.key === selected ? " sel" : "")} onClick={() => selectLine(l)}>
                    <td>{it?.name ?? <span className="warn">صنف اتمسح</span>}</td>
                    <td className="num">{l.quantity}</td>
                    <td className="num">{p.gt(0) ? show(p) : <span className="warn">محتاج سعر</span>}</td>
                    <td className="num">{l.discount ? show(l.discount) : ""}</td>
                    <td className="num">{line ? show(line.total) : ""}</td>
                  </tr>
                );
              })}
              {lines.length === 0 && <tr><td colSpan={5} className="note">ضيف أصناف من الناحية التانية.</td></tr>}
            </tbody>
          </table>

          <div className="row" style={{ marginTop: "1rem" }}>
            <label>الدفع
              <select value={payment} onChange={e => setPayment(e.target.value)}>
                <option value={PaymentMethods.Cash}>كاش</option><option value={PaymentMethods.Visa}>فيزا</option>
              </select>
            </label>
            <label>اسم العميل (اختياري)<input value={buyerName} onChange={e => setBuyerName(e.target.value)} /></label>
            <label>موبايل (اختياري)<input className="ltr" inputMode="tel" value={buyerMobile} onChange={e => setBuyerMobile(e.target.value)} /></label>
          </div>

          <div style={{ marginTop: "1rem" }}>
            {calc.totals && (
              <p className="total">
                الإجمالي {show(calc.totals.totalAmount)} ج
                <span className="note"> (قبل الضريبة {show(calc.totals.netAmount)}، ضريبة {show(calc.totals.taxTotals.reduce((t, x) => t.plus(x[1]), ZERO))}
                  {calc.totals.totalCommercialDiscount.gt(0) ? `، خصم ${show(calc.totals.totalCommercialDiscount)}` : ""})</span>
              </p>
            )}
            {calc.missing > 0 && <p className="warn">{calc.missing} سطر محتاج سعر أو كمية.</p>}
            {calc.error && <p className="warn">{calc.error}</p>}
          </div>
          <div className="row">
            <button className="primary" onClick={issue} disabled={busy || lines.length === 0 || calc.missing > 0 || !!calc.error || settingsProblems.length > 0}>{needCode.length ? "إصدار (هيستنى الأكواد)" : "إصدار الإيصال"}</button>
            {needCode.length > 0 && (
              <button onClick={hold} disabled={busy || lines.length === 0 || calc.missing > 0 || !!calc.error || settingsProblems.length > 0}
                title="للأصناف اللي طلبت لها كود EGS ولسه المصلحة ما وافقتش">احفظه لحد ما الأكواد تتقبل</button>
            )}
            <button onClick={clear} disabled={busy}>فضّي</button>
          </div>
          {msg && <p className="ok">{msg}</p>}
          {err && <p className="warn">{err}</p>}
          {needCode.map(it => <CodePicker key={it.id} item={it} items={items} rin={rin} busy={busy} onPick={to => void linkTo(it, to)} />)}
        </div>

        <div className="card">
          <h2 style={{ marginTop: 0 }}>ضيف صنف</h2>
          <input style={{ width: "100%" }} value={q} onChange={e => setQ(e.target.value)} placeholder="دوّر بالاسم أو الكود" autoFocus />
          <p className="note">{q.trim() ? `${found.length}${found.length === 100 ? "+" : ""} نتيجة` : `${items.length} صنف`}</p>
          <div className="pick">
            {found.map(i => (
              <div key={i.id} className={i.id === pickId ? "on" : ""} onClick={() => choose(i.id)}>
                {i.name}
                <div className="note" style={{ padding: 0, border: 0 }}>
                  {parseNumber(i.unitPrice)?.gt(0) ? `${show(i.unitPrice)} ج` : "من غير سعر"} · {i.itemType} {i.itemCode}
                </div>
              </div>
            ))}
          </div>
          <div className="row" style={{ marginTop: ".5rem" }}>
            <label>الكمية<input className="ltr" inputMode="decimal" size={6} value={qty} onChange={e => setQty(e.target.value)} /></label>
            <label>سعر الوحدة<input ref={priceRef} className="ltr" inputMode="decimal" size={8} value={price} onChange={e => setPrice(e.target.value)} /></label>
            <label>خصم<input className="ltr" inputMode="decimal" size={6} value={discount} onChange={e => setDiscount(e.target.value)} /></label>
          </div>
          <label className="check" style={{ marginTop: ".4rem" }}><input type="checkbox" checked={savePrices} onChange={e => setSavePrices(e.target.checked)} /> احفظ السعر في الصنف للمرة الجاية</label>
          <div className="row" style={{ marginTop: ".5rem" }}>
            <button className="primary" onClick={add} disabled={!pickId}>ضيف للإيصال</button>
            <button onClick={update} disabled={selected === null}>عدّل السطر المختار</button>
            <button onClick={removeLine} disabled={selected === null}>شيل السطر</button>
          </div>
          {picked && <p className="note">المختار: {picked.name}</p>}
          {pickId && parseNumber(qty) && (parseNumber(price) ?? parseNumber(picked?.unitPrice ?? "")) && (
            <p className="note">السطر: {strip(parseNumber(qty)!)} × {show(parseNumber(price) ?? parseNumber(picked!.unitPrice)!)}</p>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * صنف من غير كود معتمد باسم البائع: بحث في الأصناف اللي ليها كود معتمد (EGS ببادئته أو GS1)،
 * واختيار واحد بيدمج الصنف فيه (السعر وأكواد المورد بتتنقل) ويكمّل الإيصال بيه.
 */
function CodePicker({ item, items, rin, busy, onPick }: { item: CatalogItem; items: CatalogItem[]; rin: string; busy: boolean; onPick: (to: CatalogItem) => void }) {
  const first = item.name.split(/\s+/).find(w => w.length >= 3) ?? "";
  const [q, setQ] = useState(first);
  const [requesting, setRequesting] = useState(false);
  const own = useMemo(() => items.filter(i => i.id !== item.id && isOwnCode(i.itemType, i.itemCode, rin)), [items, item.id, rin]);
  const found = useMemo(() => (q.trim() ? own.filter(i => matches(`${i.name} ${i.itemCode} ${i.internalCode} ${i.voiceAliases}`, q)) : own).slice(0, 8), [own, q]);
  const code = item.itemCode.trim();
  return (
    <div className="box-warn" style={{ marginTop: ".8rem" }}>
      <b>{item.name}</b>{" "}
      {code ? <>كوده <span className="ltr">{code}</span> كود EGS بتاع المورد، مش كودك، فالمصلحة هترفضه.</> : <>من غير كود معتمد باسمك.</>}
      {" "}اختار الصنف بكودك المعتمد (من الأكواد اللي اتجابت من البوابة):
      <input style={{ width: "100%", marginTop: ".4rem" }} value={q} onChange={e => setQ(e.target.value)} placeholder="دوّر بالاسم أو الكود" />
      <div className="pick" style={{ maxHeight: 220 }}>
        {found.map(i => (
          <div key={i.id} onClick={() => !busy && onPick(i)}>
            {i.name}
            <div className="note" style={{ padding: 0, border: 0 }}>{i.itemType} {i.itemCode}{parseNumber(i.unitPrice)?.gt(0) ? ` · ${show(i.unitPrice)} ج` : ""}</div>
          </div>
        ))}
        {found.length === 0 && <div className="note">ما لقيتش. جرّب كلمة تانية، أو اطلب له كود جديد من المصلحة.</div>}
      </div>
      {requesting
        ? <EgsRequest item={item} items={items} rin={rin} onClose={() => setRequesting(false)} onSent={() => {}} />
        : <p className="note" style={{ marginTop: ".4rem" }}>مالوش كود معتمد خالص؟ <button onClick={() => setRequesting(true)}>اطلب له كود EGS من المصلحة</button> (الإيصال بيستنى لحد ما المصلحة توافق).</p>}
    </div>
  );
}
