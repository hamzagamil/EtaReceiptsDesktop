import { cairoNow, cleanPracticeConfig, defaultPracticeConfig, generatePractice, type PracticeConfig, type PracticeReceipt } from "../src/core/practice";
import { computeStock } from "../src/core/portal";
import { getSettings, listItems, listReceived, receiptsInOrder } from "./db";

export async function getPracticeConfig(db: D1Database): Promise<PracticeConfig> {
  const r = await db.prepare(`SELECT json FROM sync WHERE key = 'practice_config'`).first<{ json: string }>();
  return r ? cleanPracticeConfig(JSON.parse(r.json)) : { ...defaultPracticeConfig };
}

export async function savePracticeConfig(db: D1Database, v: Partial<PracticeConfig>): Promise<PracticeConfig> {
  const cfg = cleanPracticeConfig(v);
  await db.prepare(`INSERT INTO sync (key, json) VALUES ('practice_config', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(JSON.stringify(cfg)).run();
  return cfg;
}

export async function practiceDays(db: D1Database) {
  const { results } = await db.prepare(`SELECT day, COUNT(*) AS count, SUM(CAST(json_extract(json, '$.totalAmount') AS REAL)) AS total
    FROM practice_receipts GROUP BY day ORDER BY day DESC LIMIT 60`).all<{ day: string; count: number; total: number }>();
  return results;
}

export async function practiceOfDay(db: D1Database, day: string): Promise<PracticeReceipt[]> {
  const { results } = await db.prepare(`SELECT p.json, r.uuid, r.receipt_number, r.document_json
    FROM practice_receipts p
    LEFT JOIN held_receipts h ON h.id = json_extract(p.json, '$.heldId')
    LEFT JOIN receipts r ON r.uuid = COALESCE(json_extract(p.json, '$.issued.uuid'), json_extract(h.json, '$.receiptUuid'))
    WHERE p.day = ? ORDER BY r.seq IS NULL, r.seq, p.created_at, p.id`).bind(day).all<{ json: string; uuid: string | null; receipt_number: string; document_json: string }>();
  return results.map(r => {
    const p = JSON.parse(r.json) as PracticeReceipt;
    if (r.uuid) p.issued = { uuid: r.uuid, number: r.receipt_number, json: r.document_json };
    return p;
  });
}


export async function generatePracticeNow(db: D1Database, cfg: PracticeConfig, issue: (receipt: PracticeReceipt) => Promise<void>, now = new Date()): Promise<PracticeReceipt[]> {
  const [items, received, receipts, settings] = await Promise.all([listItems(db), listReceived(db), receiptsInOrder(db), getSettings(db)]);
  const stock = computeStock(items, received, receipts, settings.stockStartDate)
    .filter(s => s.item && s.remaining.gt(0)).map(s => ({ item: s.item!, remaining: s.remaining }));
  const day = cairoNow(now).day;
  const made = generatePractice(stock, cfg, day, now);
  for (const receipt of made) await issue(receipt);
  return made;
}

/**
 * من التايمر (كل 10 دقايق): لو التوليد اليومي شغال، والساعة 6 الصبح أو بعدها بتوقيت القاهرة،
 * ومجموعة النهارده لسه ما اتعملتش، بيعملها. "حجز" اليوم في sync بيمنع إنها تتعمل مرتين.
 */
export async function dailyPractice(db: D1Database, issue: (receipt: PracticeReceipt) => Promise<void>, now = new Date()): Promise<{ day: string; made: number } | null> {
  const cfg = await getPracticeConfig(db);
  const { day, hour } = cairoNow(now);
  if (!cfg.enabled || hour < 6) return null;
  const claim = await db.prepare(`INSERT INTO sync (key, json) VALUES (?, ?) ON CONFLICT(key) DO NOTHING`)
    .bind(`practice_day_${day}`, JSON.stringify({ at: now.toISOString() })).run();
  if (!claim.meta.changes) return null;
  return { day, made: (await generatePracticeNow(db, cfg, issue, now)).length };
}

/** يتحفظ مع الإصدار أو انتظار الأكواد في نفس الـbatch. */
export const practiceStmt = (db: D1Database, p: PracticeReceipt) => db.prepare(
  `INSERT INTO practice_receipts (id, day, created_at, json) VALUES (?, ?, ?, ?)`
).bind(p.id, p.day, p.createdAt, JSON.stringify(p));
