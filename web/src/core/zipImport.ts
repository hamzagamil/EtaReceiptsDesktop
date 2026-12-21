// رفع ZIP إيصالات (زي ملفات الرفع على البوابة): كل ملف JSON فيه {"receipts":[...]} أو مستند واحد أو rawDocument.
// بيطلع إيصالات بترتيب السلسلة (كل واحد بعد اللي previousUUID بتاعه بيشاور عليه)، والسيرفر بيتأكد من كل حاجة تاني
// (UUID، رقم الإيصال، رقم تسجيل البائع، والإيصالات التجريبية بتترفض: worker/importer.ts). مش لازم تكمّل سلسلة التطبيق.
import { unzipSync, strFromU8 } from "fflate";
import { JArr, JNum, JObj, JStr, parseJson, writeJson } from "./json";
import type { ReceiptRecord } from "./model";
import { strip } from "./money";

export interface ZipRead { receipts: ReceiptRecord[]; files: number; problems: string[] }

/** المستندات في ملف JSON واحد. */
export function documentsIn(text: string): JObj[] {
  const root = parseJson(text.replace(/^\uFEFF/, "").trim());
  if (!(root instanceof JObj)) return [];
  const list = root.get("receipts") ?? root.get("documents");
  if (list instanceof JArr) return list.items.filter((x): x is JObj => x instanceof JObj);
  const raw = root.get("rawDocument");
  if (raw instanceof JStr) { const d = parseJson(raw.value); return d instanceof JObj ? [d] : []; }
  return root.get("header") instanceof JObj ? [root] : [];
}

export function recordOf(doc: JObj): ReceiptRecord {
  const h = doc.get("header") instanceof JObj ? doc.get("header") as JObj : new JObj();
  const lines = doc.get("itemData");
  const items = (lines instanceof JArr ? lines.items : []).filter((x): x is JObj => x instanceof JObj);
  const qty = (o: JObj) => { const q = o.get("quantity"); return q instanceof JNum ? strip(q.raw) : "?"; };
  const total = doc.get("totalAmount");
  return {
    uuid: h.str("uuid"), previousUuid: h.str("previousUUID"), receiptNumber: h.str("receiptNumber"),
    dateTimeIssuedUtc: h.str("dateTimeIssued"), totalAmount: total instanceof JNum ? strip(total.raw) : "0",
    lineCount: items.length, summary: items.map(o => `${qty(o)} × ${o.str("description")}`).join("، "),
    documentJson: writeJson(doc), exportedZip: "", exportedAtUtc: "",
  };
}

/** ترتيب السلسلة: اللي previousUUID بتاعه مش في الملف الأول، وبعده اللي بيشاور عليه. الباقي بالوقت. */
export function chainOrder(rs: readonly ReceiptRecord[]): ReceiptRecord[] {
  const byTime = [...rs].sort((a, b) => a.dateTimeIssuedUtc.localeCompare(b.dateTimeIssuedUtc));
  const ids = new Set(rs.map(r => r.uuid));
  const next = new Map<string, ReceiptRecord>();
  for (const r of byTime) if (r.previousUuid && ids.has(r.previousUuid) && !next.has(r.previousUuid)) next.set(r.previousUuid, r);
  const out: ReceiptRecord[] = [], seen = new Set<string>();
  for (const start of byTime.filter(r => !r.previousUuid || !ids.has(r.previousUuid))) {
    for (let r: ReceiptRecord | undefined = start; r && !seen.has(r.uuid); r = next.get(r.uuid)) { seen.add(r.uuid); out.push(r); }
  }
  for (const r of byTime) if (!seen.has(r.uuid)) out.push(r);
  return out;
}

/** بيقرا ZIP (أو ملف JSON لوحده). */
export function readReceiptsZip(bytes: Uint8Array, name = ""): ZipRead {
  const problems: string[] = [];
  const entries: [string, Uint8Array][] = name.toLowerCase().endsWith(".json")
    ? [[name, bytes]]
    : Object.entries(unzipSync(bytes)).filter(([n]) => n.toLowerCase().endsWith(".json"));
  const all: ReceiptRecord[] = [];
  for (const [n, data] of entries) {
    try {
      const docs = documentsIn(strFromU8(data));
      if (!docs.length) problems.push(`${n}: مفيش إيصالات`);
      all.push(...docs.map(recordOf));
    } catch (e) { problems.push(`${n}: ${(e as Error).message}`); }
  }
  const unique = [...new Map(all.map(r => [r.uuid, r])).values()];
  if (unique.length < all.length) problems.push(`${all.length - unique.length} إيصال متكرر في الملف اتشال`);
  return { receipts: chainOrder(unique), files: entries.length, problems };
}
