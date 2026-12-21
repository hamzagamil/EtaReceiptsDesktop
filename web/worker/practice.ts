// الإيصالات التجريبية (src/core/practice.ts): تخزينها في جدول practice_receipts لوحده، وتوليدها يومياً.
// ⚠️ الجدول ده ما بيتقريش من الإرسال للمصلحة ولا الـZIP ولا السلسلة ولا المخزون، ومفيش API بيحوّل تجريبي لإيصال.
import { cairoNow, cleanPracticeConfig, defaultPracticeConfig, generatePractice, type PracticeConfig, type PracticeReceipt } from "../src/core/practice";
import { computeStock } from "../src/core/portal";
import { batchAll, getSettings, listItems, listReceived, receiptsInOrder } from "./db";

export async function getPracticeConfig(db: D1Database): Promise<PracticeConfig> {
  const r = await db.prepare(`SELECT json FROM sync WHERE key = 'practice_config'`).first<{ json: string }>();
  return r ? cleanPracticeConfig(JSON.parse(r.json)) : { ...defaultPracticeConfig };
}

export async function savePracticeConfig(db: D1Database, v: Partial<PracticeConfig>): Promise<PracticeConfig> {
  const cfg = cleanPracticeConfig(v);
  await db.prepare(`INSERT INTO sync (key, json) VALUES ('practice_config', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(JSON.stringify(cfg)).run();
  return cfg;
}

/** الأيام اللي فيها تجريبي، وعدد وإجمالي كل يوم. */
export async function practiceDays(db: D1Database) {
  const { results } = await db.prepare(`SELECT day, COUNT(*) AS count, SUM(CAST(json_extract(json, '$.totalAmount') AS REAL)) AS total
    FROM practice_receipts GROUP BY day ORDER BY day DESC LIMIT 60`).all<{ day: string; count: number; total: number }>();
  return results;
}

export async function practiceOfDay(db: D1Database, day: string): Promise<PracticeReceipt[]> {
  const { results } = await db.prepare(`SELECT json FROM practice_receipts WHERE day = ? ORDER BY created_at, id`).bind(day).all<{ json: string }>();
  return results.map(r => JSON.parse(r.json) as PracticeReceipt);
}

/** بيولّد مجموعة تجريبية من الأصناف اللي ليها رصيد (نفس حساب المخزون بتاع التطبيق) وسعر بيع. */
export async function generatePracticeNow(db: D1Database, cfg: PracticeConfig, now = new Date()): Promise<PracticeReceipt[]> {
  const [items, received, receipts, settings] = await Promise.all([listItems(db), listReceived(db), receiptsInOrder(db), getSettings(db)]);
  const stock = computeStock(items, received, receipts, settings.stockStartDate)
    .filter(s => s.item && s.remaining.gt(0)).map(s => ({ item: s.item!, remaining: s.remaining }));
  const day = cairoNow(now).day;
  const made = generatePractice(stock, cfg, day, now);
  await batchAll(db, made.map(p => db.prepare(`INSERT INTO practice_receipts (id, day, created_at, json) VALUES (?, ?, ?, ?)`)
    .bind(p.id, p.day, p.createdAt, JSON.stringify(p))));
  return made;
}

/**
 * من التايمر (كل 10 دقايق): لو التوليد اليومي شغال، والساعة 6 الصبح أو بعدها بتوقيت القاهرة،
 * ومجموعة النهارده لسه ما اتعملتش، بيعملها. "حجز" اليوم في sync بيمنع إنها تتعمل مرتين.
 */
export async function dailyPractice(db: D1Database, now = new Date()): Promise<{ day: string; made: number } | null> {
  const cfg = await getPracticeConfig(db);
  const { day, hour } = cairoNow(now);
  if (!cfg.enabled || hour < 6) return null;
  const claim = await db.prepare(`INSERT INTO sync (key, json) VALUES (?, ?) ON CONFLICT(key) DO NOTHING`)
    .bind(`practice_day_${day}`, JSON.stringify({ at: now.toISOString() })).run();
  if (!claim.meta.changes) return null;
  return { day, made: (await generatePracticeNow(db, cfg, now)).length };
}
