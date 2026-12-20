// العنوان اللي المصلحة بتبعت عليه الإشعارات (src/core/callback.ts فيه الشكل والقواعد).
// ده الجزء الوحيد في الـAPI اللي مش ورا Cloudflare Access، لأن اللي بينادي هو المصلحة نفسها.
// الحماية هنا بالمفتاح (Worker secret اسمه ETA_CALLBACK_KEY) اللي بيتكتب كمان في بوابة المصلحة.
// المتابعة كل 10 دقايق فاضلة زي ما هي، فلو إشعار ما وصلش الحالة بتتحدث برضه.
import { Hono } from "hono";
import { apiKeyOf, documentStatusOf, parseNotification, pingReply, receiptStatusOf, receiptStatusWins, sameKey, type Notification } from "../src/core/callback";
import { fillFromDocument, type ReceivedInvoice } from "../src/core/portal";
import { etaConfigured, etaGet } from "./eta-api";
import { batchAll, ensureSchema, getReceivedByIds, getSettings, saveReceivedStmt } from "./db";
import { mergeCatalog } from "./sync";

export type CallbackEnv = Env & { ETA_CALLBACK_KEY?: string };
type Deps = { checkSubmissions: (env: Env, submissions: string[]) => Promise<unknown> };

/** المفتاح متظبط؟ (من غير ما نكشفه) */
export const callbackKeySet = (env: Env) => !!(env as CallbackEnv).ETA_CALLBACK_KEY?.trim();

const IN = (n: number) => Array.from({ length: n }, () => "?").join(",");

export function callbackRoutes(deps: Deps) {
  const r = new Hono<{ Bindings: Env }>();

  // كل نداء لازم يكون بالمفتاح. من غير مفتاح متظبط على الـWorker: الكل مقفول (503، والمصلحة بتعيد بعدين).
  r.use(async (c, next) => {
    const expected = (c.env as CallbackEnv).ETA_CALLBACK_KEY?.trim() ?? "";
    if (!expected) return c.json({ error: "callback key is not configured" }, 503);
    const given = apiKeyOf(c.req.header("authorization"));
    if (given === null || !(await sameKey(given, expected))) return c.json({ error: "unauthorized" }, 401);
    await ensureSchema(c.env.DB);
    await next();
  });

  r.put("/ping", async c => {
    const body = await c.req.json().catch(() => null);
    const reply = pingReply(body, (await getSettings(c.env.DB)).rin);
    if (!reply) return c.json({ error: "rin does not match this ERP" }, 400);
    return c.json(reply);
  });

  const receive = (kind: "receipts" | "documents" | "documentpackages") => async (c: import("hono").Context<{ Bindings: Env }>) => {
    let n: Notification;
    try { n = parseNotification(await c.req.json()); }
    catch (e) { return c.json({ error: (e as Error).message }, 400); }
    const db = c.env.DB;
    // نفس الإشعار ممكن ييجي أكتر من مرة: اللي اتعالج قبل كده بنرد عليه 200 وبس
    const seen = await db.prepare(`SELECT 1 FROM eta_deliveries WHERE delivery_id = ?`).bind(n.deliveryId).first();
    if (seen) return c.json({ ok: true, duplicate: true });
    let result: Record<string, number> = {};
    if (kind === "receipts") result = await onReceipts(c.env, n, deps, f => c.executionCtx.waitUntil(f));
    else if (kind === "documents") result = await onDocuments(c.env, n, f => c.executionCtx.waitUntil(f));
    await db.prepare(`INSERT INTO eta_deliveries (delivery_id, kind, count, received_at, result) VALUES (?, ?, ?, ?, ?) ON CONFLICT(delivery_id) DO NOTHING`)
      .bind(n.deliveryId, kind, n.messages.length, new Date().toISOString(), JSON.stringify(result)).run();
    return c.json({ ok: true });
  };
  r.put("/notifications/receipts", receive("receipts"));
  r.put("/notifications/documents", receive("documents"));
  r.put("/notifications/documentpackages", receive("documentpackages"));
  return r;
}

/** إيصالاتنا بس (اللي في جدول receipts). Invalid بيجيب أسباب الرفض من المصلحة في الخلفية. */
async function onReceipts(env: Env, n: Notification, deps: Deps, later: (p: Promise<unknown>) => void): Promise<Record<string, number>> {
  const db = env.DB;
  const msgs = n.messages.filter(m => m.uuid && receiptStatusOf(m));
  const out = { updated: 0, ignored: n.messages.length - msgs.length, unknown: 0 };
  const known = new Map<string, string>();
  for (let i = 0; i < msgs.length; i += 50) {
    const part = [...new Set(msgs.slice(i, i + 50).map(m => m.uuid))];
    const { results } = await db.prepare(`SELECT r.uuid, COALESCE(e.status, '') AS status FROM receipts r LEFT JOIN receipt_eta e ON e.uuid = r.uuid WHERE r.uuid IN (${IN(part.length)})`)
      .bind(...part).all<{ uuid: string; status: string }>();
    for (const x of results) known.set(x.uuid, x.status);
  }
  const at = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];
  const invalidSubs = new Set<string>();
  for (const m of msgs) {
    const current = known.get(m.uuid);
    if (current === undefined) { out.unknown++; continue; }
    const next = receiptStatusOf(m)!;
    if (!receiptStatusWins(current, next)) { out.ignored++; continue; }
    known.set(m.uuid, next);
    // Invalid: الأسباب بتيجي من تفاصيل الـsubmission (checkSubmissions)؛ لحد ما توصل بنسيب أي أسباب قديمة
    const errors = next === "invalid" ? null : "[]";
    stmts.push(db.prepare(`INSERT INTO receipt_eta (uuid, status, submission_uuid, long_id, errors, submitted_at, checked_at)
        VALUES (?1, ?2, ?3, ?4, COALESCE(?5, '[]'), ?6, ?6)
      ON CONFLICT(uuid) DO UPDATE SET status = ?2,
        submission_uuid = CASE WHEN ?3 <> '' THEN ?3 ELSE receipt_eta.submission_uuid END,
        long_id = CASE WHEN ?4 <> '' THEN ?4 ELSE receipt_eta.long_id END,
        errors = COALESCE(?5, receipt_eta.errors), checked_at = ?6`)
      .bind(m.uuid, next, m.submissionUuid, m.longId, errors, at));
    if (next === "invalid" && m.submissionUuid) invalidSubs.add(m.submissionUuid);
    out.updated++;
  }
  await batchAll(db, stmts);
  if (invalidSubs.size) later(deps.checkSubmissions(env, [...invalidSubs]).catch(e => console.error("callback check", e)));
  return out;
}

/**
 * الفواتير المستلمة: اللي عندنا حالتها بتتحدث. الجديدة الـValid بتتسجل وبتتجاب سطورها (في الخلفية، والباقي في الشغل الدوري)
 * عشان تدخل المخزون من غير جلب يدوي.
 */
async function onDocuments(env: Env, n: Notification, later: (p: Promise<unknown>) => void): Promise<Record<string, number>> {
  const db = env.DB;
  const msgs = n.messages.filter(m => m.uuid);
  const out = { updated: 0, queued: 0, ignored: n.messages.length - msgs.length };
  const stored = await getReceivedByIds(db, [...new Set(msgs.map(m => m.uuid))]);
  const changed = new Map<string, ReceivedInvoice>();
  const queue = new Set<string>();
  for (const m of msgs) {
    const status = documentStatusOf(m);
    const inv = stored.get(m.uuid);
    if (!status) { out.ignored++; continue; }
    if (inv) {
      if (inv.status.toLowerCase() !== "cancelled" && inv.status !== status) { inv.status = status; changed.set(inv.uuid, inv); out.updated++; }
      if (status === "Valid" && !inv.hasLines) queue.add(inv.uuid);
    } else if (status === "Valid") queue.add(m.uuid);
    else out.ignored++;
  }
  const at = new Date().toISOString();
  await batchAll(db, [
    ...[...changed.values()].map(i => saveReceivedStmt(db, i)),
    ...[...queue].map(u => db.prepare(`INSERT INTO eta_new_docs (uuid, added_at, tries, last_error) VALUES (?, ?, 0, '') ON CONFLICT(uuid) DO NOTHING`).bind(u, at)),
  ]);
  out.queued = queue.size;
  if (queue.size && etaConfigured(env)) later(fetchNewDocs(env).catch(e => console.error("callback docs", e)));
  return out;
}

/**
 * بيجيب الفواتير اللي الإشعارات قالت عليها (لحد limit في المرة): المستند كله بسطوره، وبيدخّل أصنافها.
 * فواتيرك إنت (بنفس رقم التسجيل) بتتشال. اللي بيفشل بيتجرب تاني لحد 5 مرات.
 */
export async function fetchNewDocs(env: Env, limit = 5): Promise<{ fetched: number; failed: number; left: number }> {
  const db = env.DB;
  await ensureSchema(db);
  const out = { fetched: 0, failed: 0, left: 0 };
  if (!etaConfigured(env)) return out;
  const { results } = await db.prepare(`SELECT uuid FROM eta_new_docs WHERE tries < 5 ORDER BY added_at LIMIT ?`).bind(limit).all<{ uuid: string }>();
  if (!results.length) return out;
  const settings = await getSettings(db);
  const stored = await getReceivedByIds(db, results.map(r => r.uuid));
  const saves: D1PreparedStatement[] = [];
  for (const { uuid } of results) {
    const old = stored.get(uuid);
    if (old?.hasLines) { saves.push(db.prepare(`DELETE FROM eta_new_docs WHERE uuid = ?`).bind(uuid)); continue; }
    const inv: ReceivedInvoice = old ?? {
      uuid, internalId: "", documentType: "i", issuerId: "", issuerName: "", dateTimeIssued: "", dateTimeReceived: "",
      total: "0", status: "Valid", lines: [], hasLines: false, fetchedAtUtc: "",
    };
    let ok = false, last = "";
    for (const path of ["raw", "details"]) {
      const r = await etaGet(env, `/api/v1.0/documents/${encodeURIComponent(uuid)}/${path}`);
      if (r.status !== 200) { last = `${path}: ${r.status}`; continue; }
      try { fillFromDocument(inv, r.body); ok = true; break; } catch (e) { last = `${path}: ${(e as Error).message}`; }
    }
    if (!ok) {
      out.failed++;
      saves.push(db.prepare(`UPDATE eta_new_docs SET tries = tries + 1, last_error = ? WHERE uuid = ?`).bind(last.slice(0, 300), uuid));
      continue;
    }
    saves.push(db.prepare(`DELETE FROM eta_new_docs WHERE uuid = ?`).bind(uuid));
    if (settings.rin && inv.issuerId === settings.rin) continue;   // فاتورة إنت اللي مطلعها، مش مشتريات
    inv.fetchedAtUtc = new Date().toISOString();
    saves.push(saveReceivedStmt(db, inv));
    out.fetched++;
  }
  await batchAll(db, saves);
  if (out.fetched) await mergeCatalog(db, settings, false);
  out.left = (await db.prepare(`SELECT COUNT(*) AS n FROM eta_new_docs WHERE tries < 5`).first<{ n: number }>())?.n ?? 0;
  return out;
}

/** آخر الإشعارات اللي وصلت، والمستني يتجاب (لصفحة الإعدادات). */
export async function callbackInfo(env: Env) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT delivery_id, kind, count, received_at, result FROM eta_deliveries ORDER BY received_at DESC LIMIT 5`)
    .all<{ delivery_id: string; kind: string; count: number; received_at: string; result: string }>();
  const pending = (await db.prepare(`SELECT COUNT(*) AS n FROM eta_new_docs WHERE tries < 5`).first<{ n: number }>())?.n ?? 0;
  return {
    keySet: callbackKeySet(env),
    pendingDocs: pending,
    last: results.map(r => ({ kind: r.kind, count: r.count, receivedAt: r.received_at, result: JSON.parse(r.result || "{}") as Record<string, number> })),
  };
}
