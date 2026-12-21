// التخزين في D1. الجداول بتتعمل لوحدها أول مرة، ورقم نسخة الـschema في جدول meta.
import { defaultSettings, type AppSettings, type CatalogItem } from "../src/core/catalog";
import type { ReceiptRecord } from "../src/core/model";
import type { ReceivedInvoice } from "../src/core/portal";

const SCHEMA_VERSION = 9;

const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, json TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS items (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     item_type TEXT NOT NULL,
     item_code TEXT NOT NULL,
     json TEXT NOT NULL,
     updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS items_code ON items (item_type, item_code)`,
  // seq = ترتيب الإصدار، وهو ترتيب السلسلة والرفع
  `CREATE TABLE IF NOT EXISTS receipts (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     uuid TEXT NOT NULL UNIQUE,
     previous_uuid TEXT NOT NULL,
     receipt_number TEXT NOT NULL UNIQUE,
     issued_utc TEXT NOT NULL,
     total_amount TEXT NOT NULL,
     line_count INTEGER NOT NULL,
     summary TEXT NOT NULL,
     document_json TEXT NOT NULL,
     exported_zip TEXT NOT NULL DEFAULT '',
     exported_at TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS receipts_zip ON receipts (exported_zip)`,
  // v2: البوابة (جلسة المتصفح والصلاحية)، والفواتير المستلمة، وشغلانة الجلب
  `CREATE TABLE IF NOT EXISTS portal (key TEXT PRIMARY KEY, json TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS received (
     uuid TEXT PRIMARY KEY,
     status TEXT NOT NULL,
     issued TEXT NOT NULL,
     has_lines INTEGER NOT NULL DEFAULT 0,
     json TEXT NOT NULL,
     updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS received_pending ON received (has_lines, status)`,
  `CREATE TABLE IF NOT EXISTS sync (key TEXT PRIMARY KEY, json TEXT NOT NULL)`,
  // v4: إيصالات مستنية أكواد EGS (src/core/held.ts)
  `CREATE TABLE IF NOT EXISTS held_receipts (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, status TEXT NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS held_status ON held_receipts (status, created_at)`,
  // v5: الرفع المباشر للمصلحة (src/core/submission.ts): حالة كل إيصال اتبعت بالـAPI
  `CREATE TABLE IF NOT EXISTS receipt_eta (
     uuid TEXT PRIMARY KEY,
     status TEXT NOT NULL,
     submission_uuid TEXT NOT NULL DEFAULT '',
     long_id TEXT NOT NULL DEFAULT '',
     errors TEXT NOT NULL DEFAULT '[]',
     submitted_at TEXT NOT NULL DEFAULT '',
     checked_at TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS receipt_eta_status ON receipt_eta (status, submission_uuid)`,
  // v6: إشعارات المصلحة (worker/callback.ts): اللي اتعالج (عشان المكرر)، والفواتير الجديدة المستنية تتجاب
  `CREATE TABLE IF NOT EXISTS eta_deliveries (
     delivery_id TEXT PRIMARY KEY,
     kind TEXT NOT NULL,
     count INTEGER NOT NULL DEFAULT 0,
     received_at TEXT NOT NULL,
     result TEXT NOT NULL DEFAULT '{}')`,
  `CREATE INDEX IF NOT EXISTS eta_deliveries_at ON eta_deliveries (received_at)`,
  `CREATE TABLE IF NOT EXISTS eta_new_docs (uuid TEXT PRIMARY KEY, added_at TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT '')`,
  // v7: إيصالات تجريبية (src/core/practice.ts). جدول لوحده: مش إيصالات، ومحدش بيبعته ولا بيحسبه في المخزون.
  `CREATE TABLE IF NOT EXISTS practice_receipts (id TEXT PRIMARY KEY, day TEXT NOT NULL, created_at TEXT NOT NULL, json TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS practice_day ON practice_receipts (day, created_at)`,
  // v8: كل كود اتبعت له طلب استخدام (codeusages): بيتحجز قبل الإرسال، فما يتبعتش مرتين حتى لو نداءين في نفس الوقت.
  // المصلحة بتقبل الطلب المكرر من غير ما ترفضه، وطلبات GS1 مش بتظهر في «طلباتي»، فده سجلنا الوحيد.
  `CREATE TABLE IF NOT EXISTS code_usage_sent (code TEXT PRIMARY KEY, item_id TEXT NOT NULL, type TEXT NOT NULL, sent_at TEXT NOT NULL)`,
  // اللي اتبعت قبل الجدول ده: من سجل الطلبات الآلية، ومن الطلبات المستنية
  `INSERT OR IGNORE INTO code_usage_sent (code, item_id, type, sent_at)
     SELECT json_extract(j.value, '$.code'), json_extract(j.value, '$.itemId'), json_extract(j.value, '$.type'), json_extract(j.value, '$.at')
     FROM portal p, json_each(p.json) j
     WHERE p.key = 'code_auto_log' AND json_valid(p.json) AND json_extract(j.value, '$.result') IN ('sent', 'already') AND json_extract(j.value, '$.code') <> ''`,
  `INSERT OR IGNORE INTO code_usage_sent (code, item_id, type, sent_at)
     SELECT j.value, j.key, CASE WHEN j.value GLOB 'EG-*' THEN 'EGS' ELSE 'GS1' END, ''
     FROM portal p, json_each(json_extract(p.json, '$.pending')) j
     WHERE p.key = 'egs_requests' AND json_valid(p.json)`,
];

let ready: Promise<void> | null = null;

/** بيتأكد إن الجداول موجودة (مرة واحدة لكل isolate). */
export function ensureSchema(db: D1Database): Promise<void> {
  ready ??= (async () => {
    const row = await db.prepare(`SELECT value FROM meta WHERE key = 'schema'`).first<{ value: string }>().catch(() => null);
    if (row && Number(row.value) >= SCHEMA_VERSION) return;
    await db.batch(SCHEMA.map(s => db.prepare(s)));
    // v3: كود الصنف ما يتكررش (نفس النوع والكود). لو فيه تكرار قديم بيفشل، والتطبيق بيكمّل من غير القيد لحد ما يتنضف.
    // v9: إيصالات من برّه السلسلة (ZIP من جهاز أو مصدر تاني): in_chain = 0، وإيصالات التطبيق ما بتتربطش بيها
    try { await db.prepare(`ALTER TABLE receipts ADD COLUMN in_chain INTEGER NOT NULL DEFAULT 1`).run(); }
    catch (e) { if (!/duplicate column/i.test(String(e))) throw e; }
    try { await db.prepare(`CREATE UNIQUE INDEX IF NOT EXISTS items_code_unique ON items (item_type, item_code) WHERE item_code <> ''`).run(); }
    catch (e) { console.error("items_code_unique not created (duplicate item codes exist):", e); }
    await db.prepare(`INSERT INTO meta (key, value) VALUES ('schema', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(String(SCHEMA_VERSION)).run();
  })().catch(e => { ready = null; throw e; });
  return ready;
}

// ---------- الإعدادات ----------

export async function getSettings(db: D1Database): Promise<AppSettings> {
  const row = await db.prepare(`SELECT json FROM settings WHERE key = 'main'`).first<{ json: string }>();
  return { ...defaultSettings(), ...(row ? (JSON.parse(row.json) as Partial<AppSettings>) : {}) };
}

export function saveSettingsStmt(db: D1Database, s: AppSettings): D1PreparedStatement {
  return db.prepare(`INSERT INTO settings (key, json) VALUES ('main', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(JSON.stringify(s));
}

// ---------- الأصناف ----------

export async function listItems(db: D1Database): Promise<CatalogItem[]> {
  const { results } = await db.prepare(`SELECT json FROM items ORDER BY name COLLATE NOCASE`).all<{ json: string }>();
  return results.map(r => JSON.parse(r.json) as CatalogItem);
}

export async function getItem(db: D1Database, id: string): Promise<CatalogItem | null> {
  const row = await db.prepare(`SELECT json FROM items WHERE id = ?`).bind(id).first<{ json: string }>();
  return row ? (JSON.parse(row.json) as CatalogItem) : null;
}

export function saveItemStmt(db: D1Database, i: CatalogItem): D1PreparedStatement {
  return db.prepare(`INSERT INTO items (id, name, item_type, item_code, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, item_type = excluded.item_type, item_code = excluded.item_code,
      json = excluded.json, updated_at = excluded.updated_at`)
    .bind(i.id, i.name, i.itemType, i.itemCode.trim(), JSON.stringify(i), new Date().toISOString());
}

/** صنف جديد: لو الكود (أو الـid) موجود بالفعل، ما بيتعملش حاجة، فما يتكررش حتى لو عمليتين حصلوا في نفس اللحظة. */
export function insertNewItemStmt(db: D1Database, i: CatalogItem): D1PreparedStatement {
  return db.prepare(`INSERT INTO items (id, name, item_type, item_code, json, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
    .bind(i.id, i.name, i.itemType, i.itemCode.trim(), JSON.stringify({ ...i, itemCode: i.itemCode.trim() }), new Date().toISOString());
}

/** D1 بيقبل لحد 100 statement في الـbatch تقريباً براحته؛ بنقسم الكبير. */
export async function batchAll(db: D1Database, stmts: D1PreparedStatement[], size = 50): Promise<void> {
  for (let i = 0; i < stmts.length; i += size) await db.batch(stmts.slice(i, i + size));
}

// ---------- الإيصالات ----------

interface ReceiptRow {
  seq: number; uuid: string; previous_uuid: string; receipt_number: string; issued_utc: string; total_amount: string;
  line_count: number; summary: string; document_json: string; exported_zip: string; exported_at: string;
  eta_status?: string | null; eta_errors?: string | null;
}

/** حالة الإيصال عند المصلحة لو اتبعت مباشرة (receipt_eta). */
export interface ReceiptEta { etaStatus: string; etaErrors: string[] }

const toRecord = (r: ReceiptRow): ReceiptRecord & { seq: number } & Partial<ReceiptEta> => ({
  seq: r.seq, uuid: r.uuid, previousUuid: r.previous_uuid, receiptNumber: r.receipt_number, dateTimeIssuedUtc: r.issued_utc,
  totalAmount: r.total_amount, lineCount: r.line_count, summary: r.summary, documentJson: r.document_json,
  exportedZip: r.exported_zip, exportedAtUtc: r.exported_at,
  ...(r.eta_status != null ? { etaStatus: r.eta_status, etaErrors: JSON.parse(r.eta_errors || "[]") as string[] } : {}),
});

const LIST_COLS = `r.seq, r.uuid, r.previous_uuid, r.receipt_number, r.issued_utc, r.total_amount, r.line_count, r.summary, '' AS document_json,
  r.exported_zip, r.exported_at, e.status AS eta_status, e.errors AS eta_errors`;

/** الإيصالات من الأحدث للأقدم، من غير المستند نفسه (خفيفة)، ومعاها حالتها عند المصلحة لو اتبعتت مباشرة. */
export async function listReceipts(db: D1Database, limit = 200, beforeSeq?: number): Promise<(ReceiptRecord & { seq: number } & Partial<ReceiptEta>)[]> {
  const from = `FROM receipts r LEFT JOIN receipt_eta e ON e.uuid = r.uuid`;
  const q = beforeSeq
    ? db.prepare(`SELECT ${LIST_COLS} ${from} WHERE r.seq < ? ORDER BY r.seq DESC LIMIT ?`).bind(beforeSeq, limit)
    : db.prepare(`SELECT ${LIST_COLS} ${from} ORDER BY r.seq DESC LIMIT ?`).bind(limit);
  return (await q.all<ReceiptRow>()).results.map(toRecord);
}

export async function getReceipt(db: D1Database, uuid: string): Promise<(ReceiptRecord & { seq: number }) | null> {
  const r = await db.prepare(`SELECT * FROM receipts WHERE uuid = ?`).bind(uuid).first<ReceiptRow>();
  return r ? toRecord(r) : null;
}

/** كل الإيصالات بالترتيب (للتحقق من السلسلة)، أو اللي في ZIP معين، أو اللي لسه ما اتحطتش في ZIP. */
export async function receiptsInOrder(db: D1Database, filter: { zip?: string; pending?: boolean } = {}): Promise<(ReceiptRecord & { seq: number })[]> {
  const q = filter.pending ? db.prepare(`SELECT * FROM receipts WHERE exported_zip = '' ORDER BY seq`)
    : filter.zip !== undefined ? db.prepare(`SELECT * FROM receipts WHERE exported_zip = ? ORDER BY seq`).bind(filter.zip)
      : db.prepare(`SELECT * FROM receipts ORDER BY seq`);
  return (await q.all<ReceiptRow>()).results.map(toRecord);
}

/** آخر إيصال في سلسلة التطبيق (الإيصالات اللي اترفعت من برّه السلسلة مش منها). */
export async function lastReceiptUuid(db: D1Database): Promise<string | null> {
  const r = await db.prepare(`SELECT uuid FROM receipts WHERE in_chain = 1 ORDER BY seq DESC LIMIT 1`).first<{ uuid: string }>();
  return r?.uuid ?? null;
}

export async function receiptNumberUsed(db: D1Database, n: string): Promise<boolean> {
  return (await db.prepare(`SELECT 1 AS x FROM receipts WHERE receipt_number = ?`).bind(n).first()) !== null;
}

export function insertReceiptStmt(db: D1Database, r: ReceiptRecord): D1PreparedStatement {
  return db.prepare(`INSERT INTO receipts (uuid, previous_uuid, receipt_number, issued_utc, total_amount, line_count, summary, document_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(r.uuid, r.previousUuid, r.receiptNumber, r.dateTimeIssuedUtc, r.totalAmount, r.lineCount, r.summary, r.documentJson);
}

export async function receiptStats(db: D1Database): Promise<{ total: number; pending: number; oldestPending: string | null }> {
  const r = await db.prepare(`SELECT COUNT(*) AS total, SUM(exported_zip = '') AS pending,
    MIN(CASE WHEN exported_zip = '' THEN issued_utc END) AS oldest FROM receipts`).first<{ total: number; pending: number | null; oldest: string | null }>();
  return { total: r?.total ?? 0, pending: r?.pending ?? 0, oldestPending: r?.oldest ?? null };
}

export async function listZips(db: D1Database): Promise<{ name: string; receipts: number; exportedAt: string }[]> {
  const { results } = await db.prepare(`SELECT exported_zip AS name, COUNT(*) AS receipts, MAX(exported_at) AS exportedAt
    FROM receipts WHERE exported_zip <> '' AND exported_zip NOT LIKE 'api:%' GROUP BY exported_zip ORDER BY MAX(exported_at) DESC, exported_zip DESC`).all<{ name: string; receipts: number; exportedAt: string }>();
  return results;
}

// ---------- الفواتير المستلمة ----------


export async function listReceived(db: D1Database): Promise<ReceivedInvoice[]> {
  const { results } = await db.prepare(`SELECT json FROM received ORDER BY issued DESC`).all<{ json: string }>();
  return results.map(r => JSON.parse(r.json) as ReceivedInvoice);
}

export function saveReceivedStmt(db: D1Database, i: ReceivedInvoice): D1PreparedStatement {
  return db.prepare(`INSERT INTO received (uuid, status, issued, has_lines, json, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(uuid) DO UPDATE SET status = excluded.status, issued = excluded.issued, has_lines = excluded.has_lines,
      json = excluded.json, updated_at = excluded.updated_at`)
    .bind(i.uuid, i.status, i.dateTimeIssued, i.hasLines ? 1 : 0, JSON.stringify(i), new Date().toISOString());
}

/** فواتير Valid لسه سطورها ما اتجابتش. */
export async function receivedNeedingLines(db: D1Database, limit: number): Promise<ReceivedInvoice[]> {
  const { results } = await db.prepare(`SELECT json FROM received WHERE has_lines = 0 AND lower(status) = 'valid' ORDER BY issued LIMIT ?`)
    .bind(limit).all<{ json: string }>();
  return results.map(r => JSON.parse(r.json) as ReceivedInvoice);
}

export async function countReceivedNeedingLines(db: D1Database): Promise<number> {
  const r = await db.prepare(`SELECT COUNT(*) AS n FROM received WHERE has_lines = 0 AND lower(status) = 'valid'`).first<{ n: number }>();
  return r?.n ?? 0;
}

export async function getReceivedByIds(db: D1Database, uuids: string[]): Promise<Map<string, ReceivedInvoice>> {
  const map = new Map<string, ReceivedInvoice>();
  for (let i = 0; i < uuids.length; i += 50) {
    const part = uuids.slice(i, i + 50);
    const { results } = await db.prepare(`SELECT json FROM received WHERE uuid IN (${part.map(() => "?").join(",")})`).bind(...part).all<{ json: string }>();
    for (const r of results) { const v = JSON.parse(r.json) as ReceivedInvoice; map.set(v.uuid, v); }
  }
  return map;
}
