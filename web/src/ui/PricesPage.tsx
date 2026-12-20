// أسعار البيع من صورة فاتورة الورق: OCR، مطابقة مع الفاتورة الإلكترونية، سعر الجمهور لكل صنف، مراجعة، وبعدين تحديث.
import { useEffect, useMemo, useRef, useState } from "react";
import { matchLines, rankInvoices, sellingPriceFromPublic, type LineMatch, type OcrLine } from "../core/invoiceMatch";
import { D, parseNumber, show } from "../core/money";
import type { ReceivedInvoice, ReceivedLine } from "../core/portal";
import { api, type ReceivedDetail } from "./api";
import { readInvoiceImages } from "./ocr";

const CONF: Record<string, [string, string]> = {
  high: ["ok", "متأكد"], medium: ["note", "راجعه"], low: ["warn", "مش متأكد"], none: ["warn", "ما اتلاقاش في الصورة"],
};

interface Row {
  key: number;
  line: ReceivedLine & { item: ReceivedDetail["lines"][number]["item"] };
  match: LineMatch | null;
  publicPrice: string;
  checked: boolean;
}

export function PricesPage({ onItemsChanged }: { onItemsChanged: () => void }) {
  const [invoices, setInvoices] = useState<ReceivedInvoice[]>([]);
  const [images, setImages] = useState<string[]>([]);
  const [ocr, setOcr] = useState<{ text: string; lines: OcrLine[]; confidence: number; engine: "paddle" | "tesseract" } | null>(null);
  const [progress, setProgress] = useState("");
  const [invoiceId, setInvoiceId] = useState("");
  const [why, setWhy] = useState("");
  const [detail, setDetail] = useState<ReceivedDetail | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const applying = useRef(false);

  useEffect(() => {
    // الملخصات كفاية للاختيار والمطابقة (رقم الفاتورة، الإجمالي، التاريخ، المورد)
    api.received().then(r => setInvoices(r.invoices.filter(i => i.valid && i.kind === 1).map(i => ({
      uuid: i.uuid, internalId: i.internalId, documentType: "i", issuerId: "", issuerName: i.issuerName, dateTimeIssued: i.dateTimeIssued,
      dateTimeReceived: "", total: i.total, status: i.status, lines: [], hasLines: (i.lines ?? 0) > 0, fetchedAtUtc: "",
    })))).catch(e => setErr((e as Error).message));
  }, []);

  // روابط الصور القديمة بتتشال من الذاكرة لما صور جديدة تيجي
  useEffect(() => () => images.forEach(u => URL.revokeObjectURL(u)), [images]);

  const pick = async (list: FileList | null) => {
    const files = [...(list ?? [])];
    if (files.length === 0) return;
    setErr(""); setMsg(""); setDetail(null); setRows([]); setOcr(null); setWhy(""); setInvoiceId("");
    setImages(files.map(f => URL.createObjectURL(f)));
    setBusy(true);
    try {
      const r = await readInvoiceImages(files, setProgress);
      setOcr(r);
      const ranked = rankInvoices(r.text, invoices);
      const top = ranked[0];
      // نختار لوحدنا بس لو الدليل قوي (رقم الفاتورة) أو الأول أوضح بكتير من التاني
      if (top && (top.reasons.includes("رقم الفاتورة") || (top.score >= 6 && (ranked[1]?.score ?? 0) <= top.score - 4))) {
        setWhy(`اتعرفت من: ${top.reasons.join("، ")}`);
        await load(top.invoice.uuid, r.lines);
      } else setWhy(ranked.length ? "مش متأكد أنهي فاتورة؛ اختارها من القايمة." : "ما لقيتش رقم الفاتورة في الصورة؛ اختارها من القايمة.");
    } catch (e) { setErr("ما قدرتش أقرا الصورة: " + (e as Error).message); }
    finally { setBusy(false); setProgress(""); }
  };

  const load = async (uuid: string, lines = ocr?.lines ?? []) => {
    setInvoiceId(uuid);
    if (!uuid) { setDetail(null); setRows([]); return; }
    const d = await api.receivedDetail(uuid);
    setDetail(d);
    const goods = d.lines.filter(l => l.goods);
    const matches = matchLines(lines, goods);
    setRows(goods.map((line, i) => {
      const m = matches[i];
      const price = m?.publicPrice ?? "";
      const next = line.item && price ? sellingPriceFromPublic(price, line.item.taxes) : null;
      const changes = !!next && !!line.item && !D(line.item.unitPrice || "0").eq(next);
      return { key: i, line, match: m ?? null, publicPrice: price, checked: changes && (m?.confidence === "high" || m?.confidence === "medium") };
    }));
  };

  const setRow = (key: number, p: Partial<Row>) => setRows(rs => rs.map(r => (r.key === key ? { ...r, ...p } : r)));

  const updates = useMemo(() => rows.flatMap(r => {
    const pp = parseNumber(r.publicPrice);
    if (!r.checked || !r.line.item || !pp || pp.lte(0)) return [];
    return [{ itemId: r.line.item.id, unitPrice: sellingPriceFromPublic(pp, r.line.item.taxes) }];
  }), [rows]);

  const apply = async () => {
    if (applying.current || updates.length === 0) return;
    applying.current = true; setBusy(true); setErr(""); setMsg("");
    try {
      const r = await api.savePrices(updates);
      setMsg(`اتحدث سعر البيع لـ${r.updated} صنف.`);
      onItemsChanged();
      if (invoiceId) await load(invoiceId);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); applying.current = false; }
  };

  const found = rows.filter(r => r.match?.ocr).length;

  return (
    <>
      <div className="card">
        <h2 style={{ marginTop: 0 }}>أسعار البيع من صورة الفاتورة</h2>
        <p className="note">
          صوّر فاتورة المورد الورق (لو أكتر من صفحة اختار كل الصور مرة واحدة بالترتيب). التطبيق بيقراها على جهازك (من غير ما الصورة تخرج منه)، ويلاقي الفاتورة الإلكترونية بتاعتها،
          ويطابق كل صنف بسعر الشراء والكود والاسم، ويقرا سعر الجمهور. سعر البيع اللي بيتحفظ = سعر الجمهور، ولو على الصنف ضريبة 14٪ بيتحفظ قبل الضريبة.
          ما بيتغيرش أي سعر غير لما تراجع وتدوس «حدّث الأسعار».
        </p>
        <div className="row">
          <input type="file" accept="image/*" multiple onChange={e => { void pick(e.target.files); e.target.value = ""; }} disabled={busy} />
          {progress && <span className="note">{progress}</span>}
        </div>
        {ocr && (
          <div className="row" style={{ marginTop: ".6rem" }}>
            <label>الفاتورة الإلكترونية
              <select value={invoiceId} onChange={e => void load(e.target.value).catch(x => setErr((x as Error).message))} disabled={busy}>
                <option value="">اختار…</option>
                {invoices.map(i => <option key={i.uuid} value={i.uuid}>{i.dateTimeIssued.slice(0, 10)} · {i.issuerName} · {i.internalId} · {show(i.total)}</option>)}
              </select>
            </label>
            {why && <span className="note">{why}</span>}
          </div>
        )}
        {err && <p className="warn">{err}</p>}
        {msg && <p className="ok">{msg}</p>}
      </div>

      {detail && (
        <div className="split" style={{ gridTemplateColumns: "1fr 320px" }}>
          <div className="card">
            <p className="note">
              {detail.issuerName} · {detail.internalId} · {detail.dateTimeIssued.slice(0, 10)} — اتلاقى {found} من {rows.length} صنف في الصورة.
              جودة القراية {Math.round(ocr?.confidence ?? 0)}٪.
              {ocr?.engine === "tesseract" && " موديل قراية الأرقام ما اشتغلش على الجهاز ده، فالقراية أضعف: راجع الأسعار كويس."}
            </p>
            <div className="list" style={{ maxHeight: "70vh" }}>
              <table>
                <thead><tr><th></th><th>الصنف</th><th className="num">سعر الشراء</th><th className="num">سعر الجمهور</th><th className="num">سعر البيع الحالي</th><th className="num">الجديد</th><th>المطابقة</th></tr></thead>
                <tbody>
                  {rows.map(r => {
                    const pp = parseNumber(r.publicPrice);
                    const next = r.line.item && pp && pp.gt(0) ? sellingPriceFromPublic(pp, r.line.item.taxes) : null;
                    const [cls, label] = CONF[r.match?.confidence ?? "none"];
                    return (
                      <tr key={r.key}>
                        <td><input type="checkbox" checked={r.checked} disabled={!r.line.item || !next} onChange={e => setRow(r.key, { checked: e.target.checked })} /></td>
                        <td>
                          {r.line.item?.name ?? r.line.description}
                          {!r.line.item && <div className="warn">مش في قايمة الأصناف</div>}
                          {r.line.item && r.line.item.taxes.length > 0 && <div className="note">عليه ضريبة: هيتحفظ قبل الضريبة</div>}
                          {r.match?.ocr && <div className="note" title={r.match.ocr.text} style={{ maxWidth: 380, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.match.ocr.text}</div>}
                        </td>
                        <td className="num">{show(r.line.unitCostEgp)}</td>
                        <td className="num">
                          <input className="ltr" size={7} inputMode="decimal" value={r.publicPrice}
                            onChange={e => setRow(r.key, { publicPrice: e.target.value, checked: !!r.line.item && !!parseNumber(e.target.value) })} />
                          {r.match && r.match.alternatives.length > 0 && (
                            <div className="note">أو: {r.match.alternatives.map(a => <a key={a} href="#" onClick={e => { e.preventDefault(); setRow(r.key, { publicPrice: a, checked: true }); }}>{a} </a>)}</div>
                          )}
                        </td>
                        <td className="num">{r.line.item ? (D(r.line.item.unitPrice || "0").gt(0) ? show(r.line.item.unitPrice) : "—") : ""}</td>
                        <td className="num"><b>{next ? show(next) : ""}</b></td>
                        <td className={cls}>{label}{r.match?.evidence.length ? <div className="note">{r.match.evidence.join("، ")}</div> : null}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="row" style={{ marginTop: ".6rem" }}>
              <button className="primary" onClick={apply} disabled={busy || updates.length === 0}>حدّث الأسعار ({updates.length})</button>
              <button onClick={() => setRows(rs => rs.map(r => ({ ...r, checked: false })))} disabled={busy}>شيل التعليم</button>
            </div>
          </div>
          <div className="card">
            {images.map((src, i) => <img key={src} src={src} alt={`الفاتورة ${i + 1}`} style={{ width: "100%", borderRadius: 6, border: "1px solid var(--line)", marginBottom: ".4rem" }} />)}
            {ocr && <details style={{ marginTop: ".5rem" }}><summary className="note">النص اللي اتقرا</summary><pre className="json" dir="auto">{ocr.text}</pre></details>}
          </div>
        </div>
      )}
    </>
  );
}
