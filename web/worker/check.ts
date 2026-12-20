// متابعة حالة الإيصالات اللي اتبعتت للمصلحة (من الشغل الدوري، والزرار، وإشعارات المصلحة).
import { parseSubmissionDetails } from "../src/core/submission";
import { posConfigured, posSend, type PosEnv } from "./eta-receipts";
import { batchAll, ensureSchema, getSettings } from "./db";

/** بيتابع الإيصالات اللي حالتها «اتبعتت» لحد ما المصلحة تقول Valid أو Invalid. */
export async function checkSubmissions(env: Env, only?: string[]): Promise<{ checked: number; valid: number; invalid: number; waiting: number }> {
  const db = env.DB;
  await ensureSchema(db);
  // only: submissions معينة (إشعار المصلحة قال إن فيها Invalid، فبنجيب الأسباب)
  const results = only ? only.map(submission_uuid => ({ submission_uuid }))
    : (await db.prepare(`SELECT DISTINCT submission_uuid FROM receipt_eta WHERE status = 'submitted' AND submission_uuid <> ''`).all<{ submission_uuid: string }>()).results;
  const out = { checked: 0, valid: 0, invalid: 0, waiting: 0 };
  if (!results.length || !posConfigured(env as PosEnv)) return out;
  const serial = (await getSettings(db)).deviceSerialNumber;
  const at = new Date().toISOString();
  for (const { submission_uuid: sub } of results) {
    for (let page = 1; page <= 20; page++) {
      const r = await posSend(env as PosEnv, serial, "GET", `/api/v1/receiptsubmissions/${encodeURIComponent(sub)}/details?PageNo=${page}&PageSize=100`);
      if (r.status !== 200) break;   // لسه ما اتسجلتش (404) أو غلط مؤقت: المرة الجاية
      const d = parseSubmissionDetails(r.body);
      const stmts = d.receipts.map(x => {
        out.checked++;
        if (x.status === "valid") out.valid++; else if (x.status === "invalid") out.invalid++; else out.waiting++;
        return db.prepare(`UPDATE receipt_eta SET status = ?, long_id = CASE WHEN ? <> '' THEN ? ELSE long_id END, errors = ?, checked_at = ? WHERE uuid = ? AND status <> 'cancelled'`)
          .bind(x.status, x.longId, x.longId, JSON.stringify(x.status === "invalid" ? (x.errors.length ? x.errors : d.errors) : []), at, x.uuid);
      });
      await batchAll(db, stmts);
      if (page >= d.totalPages) break;
    }
  }
  return out;
}

