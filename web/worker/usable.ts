// الأكواد المسموح لك تبيع بيها وهي مش ببادئة رقم تسجيلك: GS1، أو EGS بتاع مورد اتوافق على استخدامه.
// المصادر: طلبات الاستخدام اللي اتوافق عليها، والأكواد اللي المصلحة قالت إنها مسجلة لك (portal: gs1_usable)،
// والأكواد اللي اتباعت في إيصالات اتقبلت (ZIP أو Valid).
import { approvedCodes } from "../src/core/autocodes";
import type { CodeRequest } from "../src/core/codes";

export async function usableCodes(db: D1Database, requests?: readonly CodeRequest[]): Promise<Set<string>> {
  if (!requests) {
    const row = await db.prepare(`SELECT json FROM portal WHERE key = 'egs_requests'`).first<{ json: string }>();
    requests = row ? ((JSON.parse(row.json) as { requests?: CodeRequest[] }).requests ?? []) : [];
  }
  const ok = approvedCodes(requests);
  const known = await db.prepare(`SELECT json FROM portal WHERE key = 'gs1_usable'`).first<{ json: string }>();
  for (const c of known ? (JSON.parse(known.json) as string[]) : []) ok.add(c);
  // أكواد السطور بتتقري جوه D1 (json_each)، مش بفك كل مستند في الـWorker (وقت الـCPU محدود)
  const { results } = await db.prepare(`SELECT DISTINCT TRIM(json_extract(l.value, '$.itemCode')) AS code
    FROM receipts r LEFT JOIN receipt_eta e ON e.uuid = r.uuid, json_each(r.document_json, '$.itemData') l
    WHERE json_valid(r.document_json)
      AND ((r.exported_zip <> '' AND r.exported_zip NOT LIKE 'api:%' AND (e.status IS NULL OR e.status NOT IN ('invalid', 'rejected'))) OR e.status = 'valid')
      AND UPPER(json_extract(l.value, '$.itemType')) IN ('GS1', 'EGS')`).all<{ code: string | null }>();
  for (const r of results) if (r.code) ok.add(r.code);
  return ok;
}

/** بيضيف أكواد المصلحة قالت إنها مسجلة لك بالفعل (المفتاح اسمه gs1_usable من قبل كده، وفيه EGS كمان). */
export async function addUsable(db: D1Database, codes: string[]) {
  if (!codes.length) return;
  const row = await db.prepare(`SELECT json FROM portal WHERE key = 'gs1_usable'`).first<{ json: string }>();
  const set = new Set(row ? (JSON.parse(row.json) as string[]) : []);
  codes.forEach(c => set.add(c));
  await db.prepare(`INSERT INTO portal (key, json) VALUES ('gs1_usable', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(JSON.stringify([...set])).run();
}
