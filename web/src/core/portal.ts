// قراءة ردود البوابة: أكواد الأصناف، والمستندات المستلمة (المشتريات)، وحساب المخزون.
// نسخة من PortalCodes.cs و Purchases.cs.
import { JArr, JBool, JNum, JObj, JStr, parseJson, firstDec, firstInt, firstStr, type JValue } from "./json";
import { D, ZERO, strip, Decimal } from "./money";
import { Defaults, type ReceiptRecord } from "./model";
import { isOwnCode, newItem, ownCodeFor, supplierCodeList, type CatalogItem } from "./catalog";

// ===================== أكواد الأصناف =====================

/** كود صنف جاي من البوابة (Search my EGS code usage requests). */
export interface PortalCode { codeType: string; itemCode: string; name: string; status: string; active: boolean; }

export function parseCodes(json: string): { codes: PortalCode[]; totalPages: number | null } {
  const root = parseJson(json);
  let arr: JArr | null = root instanceof JArr ? root : null;
  let pages: number | null = null;
  if (root instanceof JObj) {
    for (const k of ["result", "data", "items", "codes", "results", "value"]) {
      const v = root.getCi(k);
      if (v instanceof JArr) { arr = v; break; }
      if (v instanceof JObj && v.get("items") instanceof JArr) { arr = v.get("items") as JArr; break; }
    }
    const meta = (root.getCi("metadata") ?? root.getCi("pagination")) as JValue | undefined;
    pages = firstInt(meta instanceof JObj ? meta : null, "totalPages", "pageCount") ?? firstInt(root, "totalPages", "pageCount");
  }
  const codes = (arr?.items ?? []).filter((x): x is JObj => x instanceof JObj).map(x => {
    const activeField = x.getCi("active");
    return {
      codeType: firstStr(x, "codeTypeName", "codeType", "codeTypeNamePrimaryLang", "itemType").toUpperCase(),
      itemCode: firstStr(x, "itemCode", "codeLookupValue", "lookupValue", "code"),
      name: firstStr(x, "description", "codeDescription", "codeDescriptionSecondaryLang", "descriptionAr",
        "codeNameSecondaryLang", "codeNameAr", "nameAr", "codeName", "codeNamePrimaryLang", "codeDescriptionPrimaryLang", "name"),
      status: firstStr(x, "status"),
      active: !(activeField instanceof JBool) || activeField.value,
    };
  }).filter(c => c.itemCode.length > 0);
  return { codes, totalPages: pages };
}

const notUsable = new Set(["rejected", "submitted", "pending", "cancelled", "canceled"]);

/** بيضيف الجديد بس (حسب نوع الكود + الكود). اللي موجود بيفضل زي ما هو بسعره واسمه. */
export function mergeCodes(items: CatalogItem[], codes: readonly PortalCode[]): CatalogItem[] {
  const added: CatalogItem[] = [];
  for (const c of codes) {
    if (!c.active || notUsable.has(c.status.trim().toLowerCase())) continue;
    const type = c.codeType === "GS1" || c.codeType === "EGS" ? c.codeType : c.itemCode.startsWith("EG-") ? "EGS" : "GS1";
    if (items.some(i => i.itemType === type && i.itemCode.trim() === c.itemCode)) continue;
    const item = newItem({ name: c.name || c.itemCode, itemType: type, itemCode: c.itemCode, internalCode: c.itemCode, unitType: Defaults.unitEach, unitPrice: "0", taxes: [] });
    items.push(item);
    added.push(item);
  }
  return added;
}

// ===================== المستندات المستلمة =====================

export interface ReceivedLine {
  description: string; itemType: string; itemCode: string; internalCode: string; unitType: string;
  quantity: string; unitCostEgp: string; total: string;
}

export interface ReceivedInvoice {
  uuid: string; internalId: string;
  /** i فاتورة، c إشعار دائن (مرتجع)، d إشعار مدين. */
  documentType: string;
  issuerId: string; issuerName: string; dateTimeIssued: string; dateTimeReceived: string;
  total: string; status: string; lines: ReceivedLine[]; hasLines: boolean; fetchedAtUtc: string;
}

export const stockKey = (type: string, code: string) => `${type.trim().toUpperCase()}:${code.trim()}`;
export const lineKey = (l: Pick<ReceivedLine, "itemType" | "itemCode">) => stockKey(l.itemType, l.itemCode);

const nonGoods = /خصم|تعجيل|تسوي[هة]|فرق سعر|فروق|discount|rebate|settlement|price diff/i;
/** سطر مش بضاعة (خصم تعجيل دفع، تسوية…): ما بيدخلش المخزون ولا قايمة الأصناف. */
export const isGoods = (l: Pick<ReceivedLine, "description">) => !nonGoods.test(l.description);

export const isValidDoc = (i: Pick<ReceivedInvoice, "status">) => i.status.toLowerCase() === "valid";
/** المرتجع بيقلل المخزون، والإشعار المدين ما بيغيرش الكمية. */
export function quantitySign(i: Pick<ReceivedInvoice, "documentType">): number {
  const t = i.documentType.trim().toLowerCase();
  return t === "c" || t === "ec" ? -1 : t === "d" || t === "ed" ? 0 : 1;
}

function typeCode(t: string): string {
  const s = t.trim().toLowerCase();
  if (!s) return "i";
  if (s.startsWith("credit") || s === "c" || s === "ec") return "c";
  if (s.startsWith("debit") || s === "d" || s === "ed") return "d";
  return "i";
}

function summary(x: JObj): ReceivedInvoice {
  return {
    uuid: firstStr(x, "uuid"),
    internalId: firstStr(x, "internalId", "internalID"),
    documentType: typeCode(firstStr(x, "documentType", "typeName")),
    issuerId: firstStr(x, "issuerId"),
    issuerName: firstStr(x, "issuerName"),
    dateTimeIssued: firstStr(x, "dateTimeIssued"),
    dateTimeReceived: firstStr(x, "dateTimeReceived"),
    total: strip(firstDec(x, "total", "totalAmount")),
    status: firstStr(x, "status"),
    lines: [], hasLines: false, fetchedAtUtc: "",
  };
}

/** رد Search/Recent documents: الملخصات، والـcontinuationToken (null لو خلصت)، وعدد الصفحات. */
export function parseSearch(json: string): { items: ReceivedInvoice[]; continuationToken: string | null; totalPages: number | null } {
  const root = parseJson(json);
  let arr: JArr | null = root instanceof JArr ? root : null;
  let meta: JObj | null = null;
  if (root instanceof JObj) {
    const a = root.getCi("result") ?? root.getCi("data") ?? root.getCi("items") ?? root.getCi("documents");
    arr = a instanceof JArr ? a : null;
    const m = root.getCi("metadata");
    meta = m instanceof JObj ? m : null;
  }
  const token = firstStr(meta, "continuationToken");
  const pages = parseInt(firstStr(meta, "totalPages"), 10);
  // البوابة بترجّع نتايج البحث أحياناً بشكل {"id":..,"source":{uuid,…}}
  const items = (arr?.items ?? []).filter((x): x is JObj => x instanceof JObj)
    .map(x => { const s = x.getCi("source"); return summary(s instanceof JObj ? s : x); })
    .filter(x => x.uuid.length > 0);
  return {
    items,
    continuationToken: !token || token.toLowerCase() === "endofresultset" ? null : token,
    totalPages: Number.isFinite(pages) ? pages : null,
  };
}

const trimDoc = (s: string) => s.replace(/^[\uFEFF\s]+/, "");

/** رد Get document (raw) أو details: بيملا السطور. الـdocument ممكن ييجي object، أو نص JSON أو XML. */
export function fillFromDocument(inv: ReceivedInvoice, json: string): void {
  const text = trimDoc(json);
  if (text.startsWith("<")) { fillFromXml(inv, text); return; }
  const root = parseJson(text);
  if (!(root instanceof JObj)) throw new Error("رد المستند مش object");
  const src = root.getCi("source");
  let docField: JValue | undefined = root.getCi("document") ?? (src instanceof JObj ? src.getCi("document") : undefined);
  if (docField instanceof JStr) {
    const inner = trimDoc(docField.value);
    if (inner.startsWith("<")) { fillFromXml(inv, inner); if (!inv.status) inv.status = firstStr(root, "status"); return; }
    if (inner.startsWith("{")) docField = parseJson(inner);
  }
  const doc = docField instanceof JObj ? docField : root.getCi("invoiceLines") instanceof JArr ? root : null;
  if (!doc) throw new Error("المستند نفسه مش موجود في الرد");

  const issuer = doc.getCi("issuer");
  const issuerObj = issuer instanceof JObj ? issuer : null;
  if (!inv.status) inv.status = firstStr(root, "status");
  if (!inv.issuerName) inv.issuerName = firstStr(root, "issuerName") || firstStr(issuerObj, "name");
  if (!inv.issuerId) inv.issuerId = firstStr(root, "issuerId") || firstStr(issuerObj, "id");
  if (!inv.internalId) inv.internalId = firstStr(doc, "internalID", "internalId");
  if (!inv.dateTimeIssued) inv.dateTimeIssued = firstStr(doc, "dateTimeIssued");
  if (D(inv.total || "0").isZero()) inv.total = strip(firstDec(doc, "totalAmount"));
  const dt = firstStr(doc, "documentType");
  if (dt) inv.documentType = typeCode(dt);

  const linesV = doc.getCi("invoiceLines") ?? doc.getCi("itemData");
  inv.lines = (linesV instanceof JArr ? linesV.items : []).filter((l): l is JObj => l instanceof JObj).map(l => {
    const uv = l.getCi("unitValue");
    return {
      description: firstStr(l, "description"),
      itemType: firstStr(l, "itemType").toUpperCase(),
      itemCode: firstStr(l, "itemCode"),
      internalCode: firstStr(l, "internalCode"),
      unitType: firstStr(l, "unitType"),
      quantity: strip(firstDec(l, "quantity")),
      unitCostEgp: strip(uv instanceof JObj ? firstDec(uv, "amountEGP") : firstDec(l, "unitPrice")),
      total: strip(firstDec(l, "total")),
    };
  }).filter(l => l.itemCode && !D(l.quantity).isZero());
  inv.hasLines = true;
}

/** المستند لو المورد رفعه XML: نفس أسماء الحقول بس عناصر. من غير DOMParser عشان يشتغل في الـWorker. */
function fillFromXml(inv: ReceivedInvoice, xml: string): void {
  const el = parseXml(xml);
  const is = (e: XmlEl, n: string) => e.name.toLowerCase() === n.toLowerCase();
  const v = (e: XmlEl | undefined, n: string) => e?.children.find(c => is(c, n))?.text.trim() ?? "";
  const num = (s: string) => { try { return strip(D(s || "0")); } catch { return "0"; } };
  const dt = v(el, "documentType");
  if (dt) inv.documentType = typeCode(dt);
  if (!inv.internalId) inv.internalId = v(el, "internalID");
  if (!inv.dateTimeIssued) inv.dateTimeIssued = v(el, "dateTimeIssued");
  const issuer = el.children.find(e => is(e, "issuer"));
  if (!inv.issuerName) inv.issuerName = v(issuer, "name");
  if (!inv.issuerId) inv.issuerId = v(issuer, "id");
  const lines = descendants(el).filter(e => e.children.some(c => is(c, "itemCode")) && e.children.some(c => is(c, "quantity")));
  inv.lines = lines.map(l => ({
    description: v(l, "description"),
    itemType: v(l, "itemType").toUpperCase(),
    itemCode: v(l, "itemCode"),
    internalCode: v(l, "internalCode"),
    unitType: v(l, "unitType"),
    quantity: num(v(l, "quantity")),
    unitCostEgp: num(v(l.children.find(c => is(c, "unitValue")), "amountEGP")),
    total: num(v(l, "total")),
  })).filter(l => l.itemCode && !D(l.quantity).isZero());
  inv.hasLines = true;
}

interface XmlEl { name: string; children: XmlEl[]; text: string; }

const decodeXml = (s: string) => s.replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-f]+);/gi, (_, e: string) =>
  e === "lt" ? "<" : e === "gt" ? ">" : e === "amp" ? "&" : e === "quot" ? '"' : e === "apos" ? "'"
    : String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));

/** قارئ XML صغير كفاية لمستندات المصلحة (عناصر ونصوص، من غير attributes مهمة). */
export function parseXml(xml: string): XmlEl {
  const root: XmlEl = { name: "#root", children: [], text: "" };
  const stack = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/\s*([^\s>]+)\s*>|<\s*([^\s/>]+)[^>]*?(\/?)>|([^<]+)/gi;
  for (const m of xml.matchAll(re)) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length > 1) stack.pop(); }
    else if (m[3]) {
      const name = m[3].includes(":") ? m[3].split(":").pop()! : m[3];
      const e: XmlEl = { name, children: [], text: "" };
      top.children.push(e);
      if (m[4] !== "/") stack.push(e);
    } else if (m[5]) top.text += decodeXml(m[5]);
  }
  const first = root.children[0];
  if (!first) throw new Error("XML فاضي");
  return first;
}

function descendants(e: XmlEl): XmlEl[] { return e.children.flatMap(c => [c, ...descendants(c)]); }

/** بيدمج الملخصات الجديدة مع المحفوظ: الجديد بيتضاف، والموجود حالته بتتحدث. */
export function mergeSummaries(stored: ReceivedInvoice[], found: readonly ReceivedInvoice[]): { added: number; statusChanged: number } {
  let added = 0, statusChanged = 0;
  for (const f of found) {
    const s = stored.find(x => x.uuid === f.uuid);
    if (!s) { stored.push(f); added++; continue; }
    if (f.status && f.status.toLowerCase() !== s.status.toLowerCase()) { s.status = f.status; statusChanged++; }
  }
  return { added, statusChanged };
}

/** الصنف اللي يخص كود ده: نفس النوع والكود، أو كود مورد متسجل عليه، أو نفس الكود (GS1) لو المورد كتب النوع غلط. */
export function findItem(items: readonly CatalogItem[], type: string, code: string): CatalogItem | undefined {
  const key = stockKey(type, code);
  return items.find(i => stockKey(i.itemType, i.itemCode) === key)
    ?? items.find(i => supplierCodeList(i).includes(key))
    // بعض الموردين بيكتبوا نوع الكود غلط؛ الكود نفسه (GS1 بالذات) كفاية
    ?? items.find(i => i.itemCode.trim() === code.trim() && code.trim().length >= 8);
}

/**
 * بيضيف/يحدّث الأصناف من سطور الفواتير الـValid. الصنف الجديد بكود المورد من غير سعر بيع ولا ضريبة.
 * الموجود بيتحدث آخر سعر شراء ليه. سعر البيع والضريبة ما بيتغيروش أبداً.
 */
export function mergeIntoCatalog(items: CatalogItem[], invoices: readonly ReceivedInvoice[], rin = ""): { added: CatalogItem[]; updated: CatalogItem[] } {
  const added: CatalogItem[] = [];
  const updated: CatalogItem[] = [];
  const ordered = invoices.filter(i => isValidDoc(i) && i.hasLines).sort((a, b) => (a.dateTimeIssued < b.dateTimeIssued ? -1 : a.dateTimeIssued > b.dateTimeIssued ? 1 : 0));
  for (const inv of ordered) {
    for (const line of inv.lines.filter(isGoods)) {
      const key = lineKey(line);
      let item = findItem(items, line.itemType, line.itemCode);
      const type = line.itemType === "GS1" || line.itemType === "EGS" ? line.itemType : line.itemCode.startsWith("EG-") ? "EGS" : "GS1";
      // كود EGS بتاع المورد مش كود البائع: بنربطه بصنف البائع لو اتلاقى (نفس الكود ببادئته، أو الباركود)
      const own = !item && rin ? ownCodeFor(type, line.itemCode, line.internalCode, rin, items) : null;
      if (!item && own?.item) {
        item = own.item;
        const codes = supplierCodeList(item);
        if (!codes.includes(key)) item.supplierCodes = [...codes, key].join(",");
        if (!added.includes(item) && !updated.includes(item)) updated.push(item);
      }
      if (!item) {
        // من غير كود معروف للبائع: الصنف بيتسجل من غير كود (البائع يختار كوده المعتمد) وكود المورد في أكواد الموردين
        const foreign = !!rin && !own && !isOwnCode(type, line.itemCode, rin);
        item = newItem({
          name: line.description || line.itemCode,
          itemType: own?.type ?? type,
          itemCode: foreign ? "" : own?.code ?? line.itemCode,
          internalCode: line.internalCode || line.itemCode,
          unitType: line.unitType || Defaults.unitEach,
          unitPrice: "0", taxes: [], supplierCodes: key,
        });
        items.push(item);
        added.push(item);
      } else {
        const codes = supplierCodeList(item);
        if (!codes.includes(key)) item.supplierCodes = [...codes, key].join(",");
        if (!item.name.trim() && line.description) item.name = line.description;
        if (!added.includes(item) && !updated.includes(item) && !D(item.lastCost || "0").eq(line.unitCostEgp)) updated.push(item);
      }
      if (D(line.unitCostEgp).gt(0) && quantitySign(inv) === 1) {
        item.lastCost = line.unitCostEgp;
        item.lastCostDate = inv.dateTimeIssued;
      }
    }
  }
  return { added, updated };
}

/**
 * فك ربط كود مورد من صنف: الكود بيتشال من أكواد الموردين بتاعة الصنف (واسم صنف المورد من الأسماء الصوتية)،
 * وصنف المورد بيرجع لوحده من غير كود (البائع يختار كوده أو يطلبه)، باسمه وآخر سعر شراء من فواتير المورد.
 * بعد كده فواتير المورد بتتربط بالصنف الراجع ده، مش بالصنف القديم. null لو الكود مش مربوط بالصنف ده.
 */
export function unlinkSupplierCode(item: CatalogItem, key: string, invoices: readonly ReceivedInvoice[], items: readonly CatalogItem[] = []):
  { item: CatalogItem; restored: CatalogItem } | null {
  const codes = supplierCodeList(item);
  if (!codes.includes(key)) return null;
  const at = key.indexOf(":");
  const type = key.slice(0, at), code = key.slice(at + 1);
  const lines = invoices.filter(i => isValidDoc(i) && i.hasLines)
    .sort((a, b) => (a.dateTimeIssued < b.dateTimeIssued ? 1 : a.dateTimeIssued > b.dateTimeIssued ? -1 : 0))
    .flatMap(inv => inv.lines.filter(l => isGoods(l) && lineKey(l) === key).map(l => ({ inv, l })));
  const last = lines[0]?.l;
  const bought = lines.find(x => quantitySign(x.inv) === 1 && D(x.l.unitCostEgp).gt(0));
  const name = last?.description.trim() || code;
  // باركود المورد ينفع يفضل كود الصنف الراجع (GS1 أرقام)، إلا لو صنف تاني واخده
  const keepCode = type === "GS1" && /^\d+$/.test(code) && !items.some(i => i.id !== item.id && i.itemType === "GS1" && i.itemCode.trim() === code);
  const restored = newItem({
    name,
    itemType: type === "GS1" || type === "EGS" ? type : "EGS",
    itemCode: keepCode ? code : "",
    internalCode: last?.internalCode || "",
    unitType: last?.unitType || item.unitType,
    unitPrice: "0", taxes: [], supplierCodes: key,
    lastCost: bought?.l.unitCostEgp ?? "0", lastCostDate: bought?.inv.dateTimeIssued ?? "",
  });
  const aliases = item.voiceAliases.split(/[,،]/).map(x => x.trim()).filter(Boolean);
  const drop = new Set([name, ...lines.map(x => x.l.description.trim())].filter(Boolean));
  return {
    item: { ...item, supplierCodes: codes.filter(c => c !== key).join(","), voiceAliases: aliases.filter(a => !drop.has(a)).join("، ") },
    restored,
  };
}

export interface StockRow { item: CatalogItem | null; key: string; name: string; received: Decimal; sold: Decimal; remaining: Decimal; }

/** المخزون: المستلم (Valid، والمرتجعات بالسالب) ناقص المباع في الإيصالات اللي اتصدرت. */
/** تاريخ اليوم بتوقيت القاهرة (YYYY-MM-DD) لوقت UTC. */
export function cairoDate(utc: string | Date): string {
  const d = typeof utc === "string" ? new Date(utc) : utc;
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/**
 * المخزون: المستلم ناقص المرتجع ناقص المباع.
 * from (YYYY-MM-DD بتوقيت القاهرة): فواتير الشراء والمرتجعات والإيصالات اللي قبله ما بتتحسبش.
 * المرتجع (إشعار دائن) بيقلل المخزون بس بقد اللي دخل فعلاً من from، وعمره ما ينزله تحت كده.
 * الإشعار المدين ما بيغيرش الكمية.
 */
export function computeStock(items: readonly CatalogItem[], invoices: readonly ReceivedInvoice[],
  receipts: readonly (Pick<ReceiptRecord, "documentJson"> & { dateTimeIssuedUtc?: string })[], from = ""): StockRow[] {
  const inside = (utc: string) => !from || (cairoDate(utc) || "9999") >= from;
  const bought = new Map<string, Decimal>();
  const returned = new Map<string, Decimal>();
  const names = new Map<string, string>();
  for (const inv of invoices.filter(i => isValidDoc(i) && i.hasLines && inside(i.dateTimeIssued))) {
    const sign = quantitySign(inv);
    if (sign === 0) continue;
    const into = sign > 0 ? bought : returned;
    for (const l of inv.lines.filter(isGoods)) {
      const k = lineKey(l);
      into.set(k, (into.get(k) ?? ZERO).plus(D(l.quantity)));
      if (!names.has(k)) names.set(k, l.description);
    }
  }
  const received = new Map<string, Decimal>();
  for (const k of new Set([...bought.keys(), ...returned.keys()])) {
    const b = bought.get(k) ?? ZERO, r = returned.get(k) ?? ZERO;
    received.set(k, b.minus(Decimal.min(r, b)));
  }
  const sold = new Map<string, Decimal>();
  for (const r of receipts) {
    if (!r.documentJson) continue;
    let doc: JValue;
    try { doc = parseJson(r.documentJson); } catch { continue; }
    const header = doc instanceof JObj ? doc.getCi("header") : undefined;
    const issued = r.dateTimeIssuedUtc ?? (header instanceof JObj ? firstStr(header, "dateTimeIssued") : "");
    if (issued && !inside(issued)) continue;
    const data = doc instanceof JObj ? doc.getCi("itemData") : undefined;
    for (const l of (data instanceof JArr ? data.items : []).filter((x): x is JObj => x instanceof JObj)) {
      const k = stockKey(firstStr(l, "itemType"), firstStr(l, "itemCode"));
      sold.set(k, (sold.get(k) ?? ZERO).plus(firstDec(l, "quantity")));
    }
  }
  const rows: StockRow[] = [];
  const used = new Set<string>();
  for (const item of items) {
    const keys = [...new Set([stockKey(item.itemType, item.itemCode), ...supplierCodeList(item)])];
    const rec = keys.reduce((t, k) => t.plus(received.get(k) ?? ZERO), ZERO);
    // المباع بيتحسب بالكود اللي بتبيع بيه بس
    const s = sold.get(keys[0]) ?? ZERO;
    keys.forEach(k => used.add(k));
    if (!rec.isZero() || !s.isZero()) rows.push({ item, key: keys[0], name: item.name, received: rec, sold: s, remaining: rec.minus(s) });
  }
  for (const [k, q] of received) {
    if (used.has(k) || q.isZero()) continue;
    const s = sold.get(k) ?? ZERO;
    rows.push({ item: null, key: k, name: names.get(k) ?? k, received: q, sold: s, remaining: q.minus(s) });
  }
  return rows;
}

/** فترات بحث كل واحدة 30 يوم أو أقل (حد البوابة)، من الأقدم للأحدث. */
export function searchWindows(fromUtc: Date, toUtc: Date, days = 30): { from: Date; to: Date }[] {
  const w: { from: Date; to: Date }[] = [];
  for (let start = fromUtc; start < toUtc;) {
    const next = new Date(start.getTime() + days * 86_400_000);
    const end = next < toUtc ? next : toUtc;
    w.push({ from: start, to: end });
    start = end;
  }
  return w;
}

export { JNum };
