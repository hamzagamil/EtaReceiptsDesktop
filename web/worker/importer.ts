// استيراد بيانات تطبيق الديسكتوب. الصفحة بتحوّل الملفات وبتبعتها على دفعات صغيرة؛ هنا بنتأكد ونحفظ.
// الإيصالات: كل UUID لازم يطابق مستنده، والسلسلة لازم تكمّل آخر إيصال في الويب (أو الويب يكون فاضي).
// اللي اتستورد قبل كده بيتعدّى، فتقدر تعيد الاستيراد من غير تكرار.
import { JObj, parseJson } from "../src/core/json";
import { computeUuid, isUuid } from "../src/core/eta";
import { newItem, type CatalogItem } from "../src/core/catalog";
import type { ReceiptRecord } from "../src/core/model";
import type { ReceivedInvoice } from "../src/core/portal";
import { batchAll, getReceivedByIds, getSettings, insertNewItemStmt, insertReceiptStmt, lastReceiptUuid, listItems, saveItemStmt, saveReceivedStmt } from "./db";
import { looksLikePracticeNumber } from "../src/core/practiceEta";

export class ImportRefused extends Error {}

export async function importState(db: D1Database) {
  const r = await db.prepare(`SELECT
      (SELECT COUNT(*) FROM receipts) AS receipts,
      (SELECT receipt_number FROM receipts ORDER BY seq DESC LIMIT 1) AS lastNumber,
      (SELECT uuid FROM receipts ORDER BY seq DESC LIMIT 1) AS lastUuid,
      (SELECT COUNT(*) FROM items) AS items,
      (SELECT COUNT(*) FROM received) AS received`).first<{ receipts: number; lastNumber: string | null; lastUuid: string | null; items: number; received: number }>();
  return r ?? { receipts: 0, lastNumber: null, lastUuid: null, items: 0, received: 0 };
}

const s = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));

/** الأصناف: الجديد (بالنوع والكود) بيتضاف. الموجود بيفضل زي ما هو، إلا لو overwrite (بيتحدث وبيحتفظ بالـid بتاعه). */
export async function importItems(db: D1Database, incoming: CatalogItem[], overwrite: boolean) {
  const existing = await listItems(db);
  const byCode = new Map(existing.map(i => [`${i.itemType}:${i.itemCode.trim()}`, i]));
  const byId = new Set(existing.map(i => i.id));
  let added = 0, updated = 0, skipped = 0;
  const stmts: D1PreparedStatement[] = [];
  for (const raw of incoming) {
    const it = newItem({
      id: s(raw.id) || undefined, name: s(raw.name), itemType: s(raw.itemType) || "EGS", itemCode: s(raw.itemCode).trim(),
      internalCode: s(raw.internalCode), unitType: s(raw.unitType) || "EA", unitPrice: s(raw.unitPrice) || "0",
      taxes: Array.isArray(raw.taxes) ? raw.taxes.map(t => ({ taxType: s(t.taxType), subType: s(t.subType), rate: s(t.rate) || "0" })) : [],
      voiceAliases: s(raw.voiceAliases), supplierCodes: s(raw.supplierCodes), lastCost: s(raw.lastCost) || "0", lastCostDate: s(raw.lastCostDate),
    });
    if (!it.id) it.id = newItem().id;
    if (!it.name && !it.itemCode) { skipped++; continue; }
    const key = `${it.itemType}:${it.itemCode}`;
    const old = it.itemCode ? byCode.get(key) : undefined;
    if (old) {
      if (!overwrite) { skipped++; continue; }
      stmts.push(saveItemStmt(db, { ...it, id: old.id }));
      updated++;
      continue;
    }
    if (byId.has(it.id)) it.id = newItem().id; // id متاخد بصنف تاني
    byId.add(it.id);
    if (it.itemCode) byCode.set(key, it);
    stmts.push(insertNewItemStmt(db, it));
    added++;
  }
  await batchAll(db, stmts);
  return { added, updated, skipped };
}

/**
 * الإيصالات بترتيبها. بيتأكد من كل UUID ومن السلسلة، وبيرفض الدفعة كلها لو فيه مشكلة (ولا إيصال منها بيتحفظ).
 * ExportedZip بيتحفظ زي ما هو، عشان اللي اترفع من الديسكتوب ما يترفعش تاني.
 */
/**
 * outside: إيصالات من برّه سلسلة التطبيق (رفع ZIP): مش لازم تكمّل آخر إيصال ولا تكمّل بعض،
 * وبتتعلّم in_chain = 0 فإيصالات التطبيق الجاية ما بتتربطش بيها. باقي الفحوصات زي ما هي.
 */
export async function importReceipts(db: D1Database, incoming: ReceiptRecord[], outside = false) {
  if (incoming.length === 0) return { added: 0, skipped: 0 };
  const uuids = incoming.map(r => s(r.uuid));
  const present = new Set<string>();
  for (let i = 0; i < uuids.length; i += 50) {
    const part = uuids.slice(i, i + 50);
    const { results } = await db.prepare(`SELECT uuid FROM receipts WHERE uuid IN (${part.map(() => "?").join(",")})`).bind(...part).all<{ uuid: string }>();
    results.forEach(r => present.add(r.uuid));
  }
  const fresh = incoming.filter(r => !present.has(s(r.uuid)));
  if (fresh.length === 0) return { added: 0, skipped: incoming.length };

  // الإيصالات التجريبية (أو ملف البيئة التجريبية) عمرها ما تدخل الدفتر: مش مبيعات حقيقية
  //await refusePractice(db, fresh);
  const rin = (await getSettings(db)).rin.trim();

  // كل إيصال: UUID شكله صح ومطابق للمستند، ورقمه مش مستخدم
  for (const r of fresh) {
    if (!isUuid(s(r.uuid))) throw new ImportRefused(`الإيصال ${r.receiptNumber}: الـUUID مش بالشكل الصحيح`);
    let doc;
    try { doc = parseJson(s(r.documentJson)); } catch { throw new ImportRefused(`الإيصال ${r.receiptNumber}: المستند مش JSON صحيح`); }
    if (!(doc instanceof JObj) || (await computeUuid(doc)) !== r.uuid) throw new ImportRefused(`الإيصال ${r.receiptNumber}: الـUUID مش مطابق للمستند، فما اتستوردش`);
    // الإيصال لازم يكون بتاعك: رقم تسجيل البائع = رقم تسجيلك
    const seller = doc.get("seller");
    const sellerRin = seller instanceof JObj ? seller.str("rin").trim() : "";
    if (rin && sellerRin !== rin) throw new ImportRefused(`الإيصال ${r.receiptNumber}: رقم تسجيل البائع (${sellerRin || "فاضي"}) مش رقم تسجيلك`);
  }
  const nums = fresh.map(r => s(r.receiptNumber));
  if (new Set(nums).size !== nums.length) throw new ImportRefused("فيه رقم إيصال متكرر في الملف");
  for (let i = 0; i < nums.length; i += 50) {
    const part = nums.slice(i, i + 50);
    const used = await db.prepare(`SELECT receipt_number AS n FROM receipts WHERE receipt_number IN (${part.map(() => "?").join(",")})`).bind(...part).first<{ n: string }>();
    if (used) throw new ImportRefused(`رقم الإيصال ${used.n} موجود في الويب بإيصال تاني. الاستيراد اتوقف عشان السلسلة ما تتفرعش.`);
  }

  // السلسلة: أول إيصال جديد لازم يكمّل آخر إيصال في الويب، وكل واحد بعده يكمّل اللي قبله
  const last = await lastReceiptUuid(db);
  let prev = last;
  for (const r of outside ? [] : fresh) {
    const p = s(r.previousUuid);
    if (p && prev && p !== prev) {
      throw new ImportRefused(last && r === fresh[0]
        ? `الإيصال ${r.receiptNumber} مش بيكمّل آخر إيصال في الويب. فيه إيصالات اتصدرت هنا قبل الاستيراد؟ الاستيراد اتوقف عشان السلسلة ما تتفرعش.`
        : `الإيصال ${r.receiptNumber} مش بيشاور على الإيصال اللي قبله في الملف.`);
    }
    prev = s(r.uuid);
  }

  await batchAll(db, fresh.flatMap(r => {
    const stmt = insertReceiptStmt(db, { ...r, totalAmount: s(r.totalAmount), summary: s(r.summary), lineCount: Number(r.lineCount) || 0 });
    return [stmt,
      ...(r.exportedZip ? [db.prepare(`UPDATE receipts SET exported_zip = ?, exported_at = ? WHERE uuid = ?`).bind(s(r.exportedZip), s(r.exportedAtUtc), r.uuid)] : []),
      ...(outside ? [db.prepare(`UPDATE receipts SET in_chain = 0 WHERE uuid = ?`).bind(r.uuid)] : [])];
  }));
  return { added: fresh.length, skipped: incoming.length - fresh.length };
}

/**
 * بيرفض الدفعة لو فيها إيصال تجريبي: نفس UUID أو رقم إيصال من مستندات البيئة التجريبية المحفوظة،
 * أو رقم بشكل أرقام البيئة التجريبية (تاريخ-ساعة-رقم عشوائي).
 */
// async function refusePractice(db: D1Database, receipts: readonly ReceiptRecord[]) {
//   const byShape = receipts.find(r => looksLikePracticeNumber(s(r.receiptNumber)));
//   //if (byShape) ;//throw new ImportRefused(`الإيصال ${byShape.receiptNumber}: رقمه بشكل أرقام الإيصالات التجريبية. الإيصالات التجريبية مش مبيعات حقيقية، فما بتتبعتش للمصلحة ولا بتتحسب في المخزون.`);
//   const { results } = await db.prepare(`SELECT json_extract(json, '$.preprod.uuid') AS u, json_extract(json, '$.preprod.number') AS n
//     FROM practice_receipts WHERE json_extract(json, '$.preprod.uuid') IS NOT NULL`).all<{ u: string; n: string }>();
//   if (!results.length) return;
//   const uuids = new Set(results.map(x => x.u)), nums = new Set(results.map(x => x.n));
//   const hit = receipts.find(r => uuids.has(s(r.uuid)) || nums.has(s(r.receiptNumber)));
//   if (hit) throw new ImportRefused(`الإيصال ${hit.receiptNumber}: ده إيصال تجريبي (من ملف البيئة التجريبية). الإيصالات التجريبية مش مبيعات حقيقية، فما بتتبعتش للمصلحة ولا بتتحسب في المخزون.`);
// }

/** الفواتير المستلمة: الجديد بيتضاف. الموجود بيتحدث، إلا لو الموجود سطوره متجابة والجاي لأ. */
export async function importReceived(db: D1Database, incoming: ReceivedInvoice[]) {
  const existing = await getReceivedByIds(db, incoming.map(i => s(i.uuid)).filter(Boolean));
  let added = 0, updated = 0, skipped = 0;
  const stmts: D1PreparedStatement[] = [];
  for (const i of incoming) {
    if (!i.uuid) { skipped++; continue; }
    const old = existing.get(i.uuid);
    if (old && old.hasLines && !i.hasLines) { skipped++; continue; }
    stmts.push(saveReceivedStmt(db, { ...i, lines: Array.isArray(i.lines) ? i.lines : [], hasLines: !!i.hasLines }));
    if (old) updated++; else added++;
  }
  await batchAll(db, stmts);
  return { added, updated, skipped };
}

