// الـWorker: الـAPI بتاع التطبيق. الصفحات (React) بتتخدم من نفس الـWorker كـstatic assets.
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { combineItems, defaultSettings, fixForeignCodes, isOwnCode, itemProblems, newItem, newItemId, settingsProblems, toLine, type AppSettings, type CatalogItem } from "../src/core/catalog";
import { checkHeld, heldNote, needsAction, type HeldReceipt, type HeldStatus } from "../src/core/held";
import { calculate } from "../src/core/eta";
import type { ReceiptRecord } from "../src/core/model";
import { checkChain, importReceipt, issueReceipt, nextPreviousUuid } from "../src/core/book";
import { buildZips, defaultLimits, splitIntoFiles } from "../src/core/packager";
import { errorLines, parseSubmissionDetails, parseSubmitResponse, tooLate, type EtaReceiptStatus } from "../src/core/submission";
import { posConfigured, posCredentials, posSend, PosNotConfigured, type PosEnv } from "./eta-receipts";
import { parseNumber, ZERO } from "../src/core/money";
import { PaymentMethods } from "../src/core/model";
import { computeStock } from "../src/core/portal";
import { AccessDenied, requireAccess } from "./access";
import { apiUrl, EtaAuthFailed, EtaNotConfigured, etaConfigured, etaGet, etaPost, etaToken } from "./eta-api";
import { applyApprovals, egsNumber, egsRequestBody, egsRequestProblems, etaError, nextEgsNumber, parseCodeRequests, parseGpc, usedEgsCodes, usedParents, type CodeRequest, type EgsRequestInput } from "../src/core/codes";
import { ImportRefused, importItems, importReceived, importReceipts, importState } from "./importer";
import { cancelJob, getJob, startJob, stepJob } from "./sync";
import { findItem, isGoods, isValidDoc, mergeCodes, quantitySign, unlinkSupplierCode } from "../src/core/portal";
import {
  listReceived, batchAll, ensureSchema, getItem, getReceipt, getSettings, insertReceiptStmt, lastReceiptUuid, listItems, listReceipts, listZips,
  receiptNumberUsed, receiptStats, receiptsInOrder, saveItemStmt, saveSettingsStmt, insertNewItemStmt,
} from "./db";

type App = { Bindings: Env };
const app = new Hono<App>().basePath("/api");

const bad = (message: string, status: 400 | 404 | 409 = 400) => new HTTPException(status, { message });

// كل الـAPI ورا Cloudflare Access (والتحقق قبل أي حاجة تانية، حتى قبل ما نلمس قاعدة البيانات)
app.use(async (c, next) => {
  try { await requireAccess(c.req.raw, c.env); }
  catch (e) {
    if (e instanceof AccessDenied) return c.json({ error: e.message }, e.status);
    throw e;
  }
  await ensureSchema(c.env.DB);
  await next();
});

app.onError((err, c) => {
  if (err instanceof HTTPException) return c.json({ error: err.message }, err.status);
  if (err instanceof ImportRefused) return c.json({ error: err.message }, 409);
  if (err instanceof EtaNotConfigured || err instanceof EtaAuthFailed || err instanceof PosNotConfigured) return c.json({ error: err.message }, 502);
  console.error(err);
  return c.json({ error: err instanceof Error ? err.message : String(err) }, 500);
});

app.get("/health", c => c.json({ ok: true, time: new Date().toISOString() }));

// ===================== الإعدادات =====================

const SETTING_KEYS = Object.keys(defaultSettings()) as (keyof AppSettings)[];

/** بياخد الحقول المعروفة بس وبالنوع الصح. */
function cleanSettings(body: unknown, base: AppSettings): AppSettings {
  if (typeof body !== "object" || body === null) throw bad("الإعدادات لازم تبقى object");
  const out: AppSettings = { ...base };
  const src = body as Record<string, unknown>;
  for (const k of SETTING_KEYS) {
    if (!(k in src)) continue;
    const v = src[k];
    const def = defaultSettings()[k];
    if (typeof def === "string") (out as unknown as Record<string, unknown>)[k] = String(v ?? "");
    else if (typeof def === "number") {
      const n = Number(v);
      if (!Number.isInteger(n)) throw bad(`${k} لازم يبقى رقم صحيح`);
      (out as unknown as Record<string, unknown>)[k] = n;
    } else if (typeof def === "boolean") (out as unknown as Record<string, unknown>)[k] = Boolean(v);
  }
  return out;
}

app.get("/settings", async c => {
  const s = await getSettings(c.env.DB);
  return c.json({ settings: s, problems: settingsProblems(s), nextPreviousUuid: nextPreviousUuid(s, await lastReceiptUuid(c.env.DB)) });
});

app.put("/settings", async c => {
  const s = cleanSettings(await c.req.json(), await getSettings(c.env.DB));
  await saveSettingsStmt(c.env.DB, s).run();
  return c.json({ settings: s, problems: settingsProblems(s), nextPreviousUuid: nextPreviousUuid(s, await lastReceiptUuid(c.env.DB)) });
});

/** الزق JSON إيصال من البوابة: بيملا بيانات البائع والسيريال وآخر UUID، واختياري يضيف الأصناف. */
app.post("/settings/import", async c => {
  const body = await c.req.json<{ text?: string; importItems?: boolean }>();
  if (!body.text?.trim()) throw bad("الزق JSON الإيصال الأول");
  let res;
  try { res = await importReceipt(await getSettings(c.env.DB), body.text); }
  catch (e) { throw bad("ما قدرتش أقرا الإيصال: " + (e as Error).message); }
  const stmts = [saveSettingsStmt(c.env.DB, res.settings)];
  let added = 0;
  if (body.importItems) {
    const existing = await listItems(c.env.DB);
    for (const it of res.items) {
      if (existing.some(x => x.itemType === it.itemType && x.itemCode.trim() === it.itemCode.trim())) continue;
      stmts.push(insertNewItemStmt(c.env.DB, it));
      existing.push(it);
      added++;
    }
  }
  await batchAll(c.env.DB, stmts);
  return c.json({
    settings: res.settings, problems: settingsProblems(res.settings), itemsAdded: added, itemsInReceipt: res.items.length,
    uuid: res.uuid, receiptNumber: res.receiptNumber, status: res.status, uuidVerified: res.uuidVerified,
  });
});

// ===================== الأصناف =====================

app.get("/items", async c => {
  const db = c.env.DB;
  const [items, receipts, received] = await Promise.all([listItems(db), receiptsInOrder(db), listReceived(db)]);
  const stock = computeStock(items, received, receipts);
  const sold = Object.fromEntries(stock.filter(s => s.item).map(s => [s.item!.id, s.sold.toFixed()]));
  const remaining = Object.fromEntries(stock.filter(s => s.item && !s.received.isZero()).map(s => [s.item!.id, s.remaining.toFixed()]));
  return c.json({ items, sold, remaining });
});

function cleanItem(body: unknown, id: string): CatalogItem {
  if (typeof body !== "object" || body === null) throw bad("الصنف لازم يبقى object");
  const b = body as Partial<CatalogItem>;
  const price = parseNumber(String(b.unitPrice ?? "0"));
  if (!price || price.lt(0)) throw bad("السعر مش رقم صحيح");
  const taxes = Array.isArray(b.taxes) ? b.taxes.map(t => {
    const r = parseNumber(String(t.rate));
    if (!r) throw bad("نسبة الضريبة مش رقم");
    return { taxType: String(t.taxType).trim(), subType: String(t.subType).trim(), rate: r.toFixed() };
  }) : [];
  return newItem({
    id, name: String(b.name ?? "").trim(), itemType: String(b.itemType ?? "EGS"), itemCode: String(b.itemCode ?? "").trim(),
    internalCode: String(b.internalCode ?? "").trim(), unitType: String(b.unitType ?? "EA").trim(), unitPrice: price.toFixed(), taxes,
    voiceAliases: String(b.voiceAliases ?? "").trim(), supplierCodes: String(b.supplierCodes ?? ""), lastCost: String(b.lastCost ?? "0"),
    lastCostDate: String(b.lastCostDate ?? ""),
  });
}

async function saveItem(db: D1Database, item: CatalogItem, rin: string) {
  const problems = itemProblems(item, rin);
  if (problems.length > 0) throw bad(problems.join("، "));
  const dup = await db.prepare(`SELECT id FROM items WHERE item_type = ? AND item_code = ? AND id <> ?`).bind(item.itemType, item.itemCode, item.id).first();
  if (dup) throw bad("فيه صنف تاني بنفس الكود.", 409);
  try { await saveItemStmt(db, item).run(); }
  catch (e) { if (/UNIQUE/i.test(String(e))) throw bad("فيه صنف تاني بنفس الكود.", 409); throw e; }
  return item;
}

app.post("/items", async c => {
  const s = await getSettings(c.env.DB);
  return c.json(await saveItem(c.env.DB, cleanItem(await c.req.json(), newItem().id), s.rin), 201);
});

app.put("/items/:id", async c => {
  const db = c.env.DB;
  const old = await getItem(db, c.req.param("id"));
  if (!old) throw bad("الصنف مش موجود", 404);
  const body = { ...old, ...(await c.req.json<Partial<CatalogItem>>()) };
  // أكواد الموردين وآخر سعر شراء بييجوا من المشتريات، مش من الفورم
  const item = { ...cleanItem(body, old.id), supplierCodes: old.supplierCodes, lastCost: old.lastCost, lastCostDate: old.lastCostDate };
  return c.json(await saveItem(db, item, (await getSettings(db)).rin));
});

/** تحديث أسعار البيع لكذا صنف مرة واحدة (من صفحة أسعار الفواتير، بعد ما تراجعها). */
app.post("/items/prices", async c => {
  const db = c.env.DB;
  const b = await c.req.json<{ updates?: { itemId: string; unitPrice: string }[] }>();
  if (!Array.isArray(b.updates) || b.updates.length === 0) throw bad("مفيش أسعار");
  if (b.updates.length > 500) throw bad("لحد 500 صنف في المرة");
  const stmts: D1PreparedStatement[] = [];
  for (const u of b.updates) {
    const price = parseNumber(String(u.unitPrice));
    if (!price || price.lte(0)) throw bad(`سعر مش صحيح: ${u.unitPrice}`);
    const it = await getItem(db, String(u.itemId));
    if (!it) throw bad(`الصنف ${u.itemId} مش موجود`, 404);
    stmts.push(saveItemStmt(db, { ...it, unitPrice: price.toFixed() }));
  }
  await batchAll(db, stmts);
  return c.json({ updated: stmts.length });
});

/** الأصناف اللي كودها كود EGS بتاع مورد: تتربط بكود البائع (نفس الكود ببادئته أو الباركود)، أو يتشال الكود عشان يختار. */
app.post("/items/fix-codes", async c => {
  const db = c.env.DB;
  const [items, settings] = await Promise.all([listItems(db), getSettings(db)]);
  if (!settings.rin.trim()) throw bad("اكتب رقم التسجيل الضريبي في الإعدادات الأول");
  const fix = fixForeignCodes(items, settings.rin);
  const ids = new Set([...fix.changed, ...fix.merged.map(m => m.into)].map(i => i.id));
  const removed = [...new Set(fix.merged.map(m => m.from.id))];
  // المسح الأول عشان قيد الكود الـUNIQUE
  await batchAll(db, [...removed.map(id => db.prepare(`DELETE FROM items WHERE id = ?`).bind(id)), ...items.filter(i => ids.has(i.id)).map(i => saveItemStmt(db, i))]);
  return c.json({
    merged: fix.merged.map(m => ({ from: m.from.name, into: m.into.name, code: m.into.itemCode })),
    changed: fix.changed.filter(i => i.itemCode).map(i => ({ name: i.name, code: i.itemCode, type: i.itemType })),
    needCode: fix.needCode.map(i => ({ id: i.id, name: i.name })),
  });
});

/** بيدمج صنف (مثلاً جه بكود مورد) في صنف بكود البائع المعتمد: كل بياناته وأكواد الموردين بتتنقل، والأول بيتمسح. */
app.post("/items/:id/merge-into/:target", async c => {
  const db = c.env.DB;
  const [from, into, settings] = await Promise.all([getItem(db, c.req.param("id")), getItem(db, c.req.param("target")), getSettings(db)]);
  if (!from || !into) throw bad("الصنف مش موجود", 404);
  if (from.id === into.id) throw bad("ده نفس الصنف");
  if (!isOwnCode(into.itemType, into.itemCode, settings.rin)) throw bad(`"${into.name}" مش ليه كود معتمد باسمك`);
  const fromKey = from.itemCode.trim() ? `${from.itemType.trim().toUpperCase()}:${from.itemCode.trim()}` : "";
  const merged = combineItems(into, [{ ...from, supplierCodes: [from.supplierCodes, fromKey].filter(Boolean).join(",") }], true);
  await batchAll(db, [db.prepare(`DELETE FROM items WHERE id = ?`).bind(from.id), saveItemStmt(db, merged)]);
  return c.json(merged);
});

// فك ربط كود مورد: الكود بيتشال من الصنف وصنف المورد بيرجع لوحده من غير كود
app.post("/items/:id/unlink", async c => {
  const db = c.env.DB;
  const { code } = await c.req.json<{ code?: string }>();
  const [item, received, items] = await Promise.all([getItem(db, c.req.param("id")), listReceived(db), listItems(db)]);
  if (!item) throw bad("الصنف مش موجود", 404);
  const r = unlinkSupplierCode(item, String(code ?? ""), received, items);
  if (!r) throw bad("الكود ده مش مربوط بالصنف ده");
  await batchAll(db, [saveItemStmt(db, r.item), saveItemStmt(db, r.restored)]);
  return c.json(r);
});

app.delete("/items/:id", async c => {
  const r = await c.env.DB.prepare(`DELETE FROM items WHERE id = ?`).bind(c.req.param("id")).run();
  if (!r.meta.changes) throw bad("الصنف مش موجود", 404);
  return c.json({ ok: true });
});

// ===================== الإيصالات =====================

interface IssueBody {
  lines: { itemId: string; quantity: string; unitPrice?: string | null; discount?: string | null }[];
  buyer?: { name?: string; mobileNumber?: string };
  paymentMethod?: string;
  /** يحفظ السعر اللي اتكتب في الصنف للمرة الجاية. */
  savePrices?: boolean;
}

/** بيصدر إيصال (السلسلة، الرقم، التخزين) من سطور جاهزة. بيرمي bad() لأي غلط. */
async function issueNow(db: D1Database, body: IssueBody): Promise<ReceiptRecord> {
  if (!Array.isArray(body.lines) || body.lines.length === 0) throw bad("الإيصال فاضي");
  const payment = body.paymentMethod === PaymentMethods.Visa ? PaymentMethods.Visa : PaymentMethods.Cash;
  const [settings, last] = await Promise.all([getSettings(db), lastReceiptUuid(db)]);

  const priceUpdates: CatalogItem[] = [];
  const lines = await Promise.all(body.lines.map(async (l, n) => {
    const { item, q, price, discount, unitPrice } = await readLine(db, l, n);
    if (body.savePrices && price && !price.eq(item.unitPrice)) priceUpdates.push({ ...item, unitPrice: price.toFixed() });
    try { return toLine(item, q, discount ?? 0, settings.rin, unitPrice); }
    catch (e) { throw bad((e as Error).message); }
  }));

  let issued;
  try {
    issued = await issueReceipt(settings, last, () => false, lines,
      { type: "P", name: body.buyer?.name?.trim() || null, mobileNumber: body.buyer?.mobileNumber?.trim() || null }, payment);
  } catch (e) { throw bad((e as Error).message); }
  if (await receiptNumberUsed(db, issued.record.receiptNumber))
    throw bad(`رقم الإيصال ${issued.record.receiptNumber} اتستخدم قبل كده. غيّر رقم الإيصال الجاي في الإعدادات.`, 409);

  // الإيصال ورقم الإيصال الجاي في batch واحد (atomic). لو إيصال تاني اتصدر في نفس اللحظة، الرقم الـUNIQUE بيرفض التاني.
  try {
    await db.batch([insertReceiptStmt(db, issued.record), saveSettingsStmt(db, issued.settings), ...priceUpdates.map(i => saveItemStmt(db, i))]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e))) throw bad("فيه إيصال تاني اتصدر في نفس اللحظة. جرّب تاني.", 409);
    throw e;
  }
  return issued.record;
}

/** سطر من الطلب: الصنف والكمية والسعر والخصم بعد التحقق. */
async function readLine(db: D1Database, l: IssueBody["lines"][number], n: number) {
  const item = await getItem(db, String(l.itemId));
  if (!item) throw bad(`السطر ${n + 1}: الصنف مش موجود`);
  const q = parseNumber(String(l.quantity));
  if (!q || q.lte(0)) throw bad(`السطر ${n + 1}: الكمية مش صحيحة`);
  const price = l.unitPrice == null || l.unitPrice === "" ? null : parseNumber(String(l.unitPrice));
  if (l.unitPrice && (!price || price.lt(0))) throw bad(`السطر ${n + 1}: السعر مش صحيح`);
  const discount = l.discount ? parseNumber(String(l.discount)) : null;
  if (l.discount && (!discount || discount.lt(0))) throw bad(`السطر ${n + 1}: الخصم مش صحيح`);
  const unitPrice = price ?? parseNumber(item.unitPrice)!;
  if (unitPrice.lte(0)) throw bad(`السطر ${n + 1}: "${item.name}" من غير سعر`);
  return { item, q, price, discount, unitPrice };
}

app.post("/receipts", async c => c.json(await issueNow(c.env.DB, await c.req.json<IssueBody>()), 201));

// ===================== إيصالات مستنية أكواد =====================
// البيعة بتتسجل، والإيصال بيتصدر لوحده أول ما كل أصنافه ياخدوا أكواد معتمدة (src/core/held.ts).

const heldStmt = (db: D1Database, h: HeldReceipt) =>
  db.prepare(`INSERT INTO held_receipts (id, created_at, status, json) VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET status = excluded.status, json = excluded.json`).bind(h.id, h.createdAt, h.status, JSON.stringify(h));

async function listHeld(db: D1Database, statuses: HeldStatus[]): Promise<HeldReceipt[]> {
  const { results } = await db.prepare(`SELECT json FROM held_receipts WHERE status IN (${statuses.map(() => "?").join(",")}) ORDER BY created_at`)
    .bind(...statuses).all<{ json: string }>();
  return results.map(r => JSON.parse(r.json) as HeldReceipt);
}

app.post("/receipts/hold", async c => {
  const db = c.env.DB;
  const body = await c.req.json<IssueBody>();
  if (!Array.isArray(body.lines) || body.lines.length === 0) throw bad("الإيصال فاضي");
  const [settings, state] = await Promise.all([getSettings(db), codeState(db)]);
  const read = await Promise.all(body.lines.map((l, n) => readLine(db, l, n)));
  const priceUpdates = body.savePrices ? read.filter(r => r.price && !r.price.eq(r.item.unitPrice)).map(r => ({ ...r.item, unitPrice: r.price!.toFixed() })) : [];
  const held: HeldReceipt = {
    id: newItemId() + newItemId(), createdAt: new Date().toISOString(),
    lines: read.map(r => ({ itemId: r.item.id, quantity: r.q.toFixed(), unitPrice: r.unitPrice.toFixed(), discount: r.discount ? r.discount.toFixed() : null })),
    names: read.map(r => r.item.name),
    buyer: { name: body.buyer?.name?.trim() || null, mobileNumber: body.buyer?.mobileNumber?.trim() || null },
    paymentMethod: body.paymentMethod === PaymentMethods.Visa ? PaymentMethods.Visa : PaymentMethods.Cash,
    totalAmount: "0", status: "waiting", note: "", checkedAt: "", receiptUuid: "", receiptNumber: "", issuedAt: "",
  };
  const items = await listItems(db);
  const check = checkHeld(held, items, settings.rin, state.pending, state.rejected);
  if (check.ready) throw bad("كل الأصناف ليها أكواد معتمدة: اصدر الإيصال على طول");
  if (needsAction(check))
    throw bad(check.noRequest.length && !check.rejected.length && !check.missing.length
      ? `اطلب كود EGS الأول لـ${check.noRequest.map(r => `«${r.name}»`).join("، ")} (أو اربطه بصنف بكودك المعتمد)، وبعدين احفظ الإيصال`
      : heldNote(check));
  try {
    held.totalAmount = calculate(read.map(r => ({
      description: r.item.name, internalCode: r.item.internalCode || r.item.id, itemType: r.item.itemType, itemCode: r.item.itemCode, unitType: r.item.unitType,
      quantity: r.q, unitPrice: r.unitPrice, discountAmount: r.discount ?? ZERO, taxes: r.item.taxes,
    }))).totalAmount.toFixed();
  } catch (e) { throw bad((e as Error).message); }
  held.note = heldNote(check);
  await batchAll(db, [heldStmt(db, held), ...priceUpdates.map(i => saveItemStmt(db, i))]);
  return c.json(held, 201);
});

/**
 * بيشوف الإيصالات المستنية: لو فيه أي واحد، بيسأل المصلحة عن حالة طلبات الأكواد (وبيربط الأكواد المعتمدة بالأصناف)،
 * وكل إيصال أصنافه كلها خدت أكواد بيتصدر (بالترتيب، بوقت دلوقتي). كود اترفض أو صنف من غير طلب = محتاج البائع.
 */
async function processHeld(env: Env): Promise<{ checked: number; issued: string[]; needAction: number; sent?: number; error?: string }> {
  const db = env.DB;
  await ensureSchema(db);
  const waiting = await listHeld(db, ["waiting"]);
  if (waiting.length === 0) return { checked: 0, issued: [], needAction: 0 };
  let state: CodeState;
  try { state = await refreshCodeRequests(env); }
  catch (e) { return { checked: 0, issued: [], needAction: 0, error: `ما قدرتش أسأل المصلحة عن الأكواد: ${(e as Error).message}` }; }
  const [items, settings] = await Promise.all([listItems(db), getSettings(db)]);
  const out = { checked: waiting.length, issued: [] as string[], needAction: 0, sent: 0 };
  const issuedUuids: string[] = [];
  const now = () => new Date().toISOString();
  for (const h of waiting) {
    const check = checkHeld(h, items, settings.rin, state.pending, state.rejected);
    if (!check.ready) {
      const st: HeldStatus = needsAction(check) ? "needs_action" : "waiting";
      if (st === "needs_action") out.needAction++;
      await heldStmt(db, { ...h, status: st, note: heldNote(check), checkedAt: now() }).run();
      continue;
    }
    // بنحجز الإيصال الأول عشان الفحص اليدوي والتلقائي ما يصدروهوش مرتين
    const claim = await db.prepare(`UPDATE held_receipts SET status = 'issuing' WHERE id = ? AND status = 'waiting'`).bind(h.id).run();
    if (!claim.meta.changes) continue;
    try {
      const r = await issueNow(db, { lines: h.lines, buyer: { name: h.buyer.name ?? "", mobileNumber: h.buyer.mobileNumber ?? "" }, paymentMethod: h.paymentMethod });
      await heldStmt(db, { ...h, status: "issued", note: "", checkedAt: now(), receiptUuid: r.uuid, receiptNumber: r.receiptNumber, issuedAt: r.dateTimeIssuedUtc }).run();
      out.issued.push(r.receiptNumber);
      issuedUuids.push(r.uuid);
    } catch (e) {
      out.needAction++;
      await heldStmt(db, { ...h, status: "needs_action", note: `ما اتصدرش: ${(e as Error).message}`, checkedAt: now() }).run();
    }
  }
  // لو الإرسال المباشر متظبط: الإيصالات اللي اتصدرت دلوقتي بتتبعت للمصلحة على طول (عشان مهلة الـ24 ساعة)
  if (issuedUuids.length && posConfigured(env as PosEnv)) {
    try { out.sent = (await submitToEta(env, issuedUuids)).accepted; }
    catch (e) { console.error("auto submit after held issue failed", e); }
  }
  return out;
}

app.get("/receipts/held", async c => {
  const db = c.env.DB;
  const open = await listHeld(db, ["waiting", "issuing", "needs_action"]);
  const { results } = await db.prepare(`SELECT json FROM held_receipts WHERE status = 'issued' ORDER BY created_at DESC LIMIT 20`).all<{ json: string }>();
  return c.json({ open, issued: results.map(r => JSON.parse(r.json) as HeldReceipt) });
});

app.post("/receipts/held/check", async c => {
  const r = await processHeld(c.env);
  if (r.error) throw bad(r.error);
  return c.json(r);
});

/** بعد ما البائع يصلّح (كود جديد، ربط بصنف): الإيصال يرجع يستنى ويتفحص على طول. */
app.post("/receipts/held/:id/retry", async c => {
  const db = c.env.DB;
  const r = await db.prepare(`UPDATE held_receipts SET status = 'waiting', json = json_set(json, '$.status', 'waiting') WHERE id = ? AND status = 'needs_action'`)
    .bind(c.req.param("id")).run();
  if (!r.meta.changes) throw bad("الإيصال ده مش واقف", 409);
  const p = await processHeld(c.env);
  if (p.error) throw bad(p.error);
  return c.json(p);
});

app.post("/receipts/held/:id/cancel", async c => {
  const r = await c.env.DB.prepare(`UPDATE held_receipts SET status = 'cancelled', json = json_set(json, '$.status', 'cancelled') WHERE id = ? AND status IN ('waiting', 'needs_action')`)
    .bind(c.req.param("id")).run();
  if (!r.meta.changes) throw bad("الإيصال ده اتصدر أو اتلغى قبل كده", 409);
  return c.json({ ok: true });
});

app.get("/receipts", async c => {
  const before = Number(c.req.query("before")) || undefined;
  const [rows, stats] = await Promise.all([listReceipts(c.env.DB, 200, before), receiptStats(c.env.DB)]);
  return c.json({ receipts: rows, stats });
});

app.get("/receipts/check-chain", async c => {
  const all = await receiptsInOrder(c.env.DB);
  return c.json({ count: all.length, problems: await checkChain(all) });
});

app.get("/receipts/:uuid", async c => {
  const r = await getReceipt(c.env.DB, c.req.param("uuid"));
  if (!r) throw bad("الإيصال مش موجود", 404);
  return c.json(r);
});

// ===================== ZIP =====================

/** ختم اسم الملف بتوقيت القاهرة: 20261220-183000 */
function cairoStamp(d = new Date()): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(d).map(x => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}`;
}

app.get("/zips", async c => c.json({ zips: await listZips(c.env.DB), stats: await receiptStats(c.env.DB) }));

/** بيحط كل الإيصالات اللي لسه ما اتحطتش في ZIP في ملف ZIP أو أكتر (حسب حدود صفحة الرفع). */
app.post("/zips", async c => {
  const db = c.env.DB;
  const pending = await receiptsInOrder(db, { pending: true });
  if (pending.length === 0) return c.json({ zips: [] });
  const now = new Date();
  const zips = buildZips(pending, cairoStamp(now));
  const at = now.toISOString().replace(/\.\d{3}Z$/, "Z");
  const stmts = zips.flatMap(z => z.files.flatMap(f => f.receipts.map(r =>
    db.prepare(`UPDATE receipts SET exported_zip = ?, exported_at = ? WHERE uuid = ? AND exported_zip = ''`).bind(z.name, at, r.uuid))));
  await batchAll(db, stmts);
  return c.json({ zips: zips.map(z => ({ name: z.name, receipts: z.receiptCount, files: z.files.length })) });
});

/** بيعيد بناء الـZIP من الإيصالات اللي اتسجلت فيه (نفس المحتوى كل مرة). */
app.get("/zips/:name", async c => {
  const name = c.req.param("name");
  const receipts = await receiptsInOrder(c.env.DB, { zip: name });
  if (receipts.length === 0) throw bad("الملف ده مش موجود", 404);
  const [zip] = buildZips(receipts, "x");
  return new Response(zip.bytes, {
    headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name.replace(/[^\w.-]/g, "_")}"` },
  });
});

/** لو الرفع فشل: إيصالات الملف ده ترجع لقايمة الانتظار. */
app.post("/zips/:name/return", async c => {
  const r = await c.env.DB.prepare(`UPDATE receipts SET exported_zip = '', exported_at = '' WHERE exported_zip = ?`).bind(c.req.param("name")).run();
  return c.json({ returned: r.meta.changes });
});

// ===================== الرفع المباشر للمصلحة (نقطة بيع) =====================
// بديل الـZIP: الإيصالات بتتبعت بالـAPI بالترتيب، وبنتابع حالة كل إيصال (Valid / Invalid) لحد ما يخلص.
// إيصال اتبعت مباشرة بيتعلّم exported_zip = 'api:<submission>' عشان ما يدخلش ZIP بعد كده.

/** دفعات أصغر من ملفات الـZIP: المصلحة ما بتقولش الحد بالظبط، فبنبعت 100 إيصال أو 1 ميجا في المرة. */
const API_LIMITS = { ...defaultLimits, maxReceiptsPerFile: 100, maxFileBytes: 1024 * 1024 };

interface EtaRow { uuid: string; status: EtaReceiptStatus; submission_uuid: string; long_id: string; errors: string; submitted_at: string; checked_at: string }
const etaRowStmt = (db: D1Database, r: Omit<EtaRow, "errors"> & { errors: string[] }) =>
  db.prepare(`INSERT INTO receipt_eta (uuid, status, submission_uuid, long_id, errors, submitted_at, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(uuid) DO UPDATE SET status = excluded.status, submission_uuid = excluded.submission_uuid, long_id = excluded.long_id,
      errors = excluded.errors, submitted_at = excluded.submitted_at, checked_at = excluded.checked_at`)
    .bind(r.uuid, r.status, r.submission_uuid, r.long_id, JSON.stringify(r.errors), r.submitted_at, r.checked_at);

/**
 * الإيصالات اللي تتبعت بالترتيب: لسه ما دخلتش ZIP ولا اتبعتت.
 * uuids = إيصالات معينة البائع اختارها تتبعت تاني (المرفوضة أو Invalid)، حتى لو كانت اتبعتت قبل كده بالـAPI.
 */
async function toSubmit(db: D1Database, uuids?: string[]): Promise<(ReceiptRecord & { seq: number })[]> {
  const all = await receiptsInOrder(db);
  const { results } = await db.prepare(`SELECT uuid, status FROM receipt_eta`).all<{ uuid: string; status: string }>();
  const st = new Map(results.map(r => [r.uuid, r.status]));
  return all.filter(r => {
    const s = st.get(r.uuid) ?? "";
    if (uuids) return uuids.includes(r.uuid) && (r.exportedZip === "" || r.exportedZip.startsWith("api:")) && ["", "rejected", "invalid"].includes(s);
    // اللي اترفض قبل كده ما بيتبعتش تاني لوحده (هيترفض بنفس السبب): «ابعته تاني» على الإيصال، أو ZIP
    return r.exportedZip === "" && s === "";
  });
}

app.get("/eta/submit/status", async c => {
  const db = c.env.DB;
  const [pending, counts] = await Promise.all([
    toSubmit(db),
    db.prepare(`SELECT status, COUNT(*) AS n FROM receipt_eta GROUP BY status`).all<{ status: string; n: number }>(),
  ]);
  return c.json({
    configured: posConfigured(c.env as PosEnv),
    using: posCredentials(c.env as PosEnv)?.source ?? null,
    serial: (await getSettings(db)).deviceSerialNumber,
    pending: pending.length,
    late: pending.filter(r => tooLate(r.dateTimeIssuedUtc)).length,
    counts: Object.fromEntries(counts.results.map(r => [r.status, r.n])),
  });
});

/** بيبعت الإيصالات بالترتيب على دفعات. أول دفعة تفشل بالكامل بتوقف الباقي (عشان سلسلة previousUUID). */
async function submitToEta(env: Env, uuids?: string[]): Promise<{ sent: number; accepted: number; rejected: number; stopped: string | null }> {
  const db = env.DB;
  const settings = await getSettings(db);
  const receipts = await toSubmit(db, uuids);
  const out = { sent: 0, accepted: 0, rejected: 0, stopped: null as string | null };
  const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  for (const file of splitIntoFiles(receipts, API_LIMITS)) {
    const r = await posSend(env as PosEnv, settings.deviceSerialNumber, "POST", "/api/v1/receiptsubmissions", file.json);
    out.sent += file.receipts.length;
    if (r.status === 202 || r.status === 200) {
      const res = parseSubmitResponse(r.body);
      const at = now();
      const stmts: D1PreparedStatement[] = [];
      for (const a of res.accepted) {
        stmts.push(etaRowStmt(db, { uuid: a.uuid, status: "submitted", submission_uuid: res.submissionUuid, long_id: a.longId, errors: [], submitted_at: at, checked_at: "" }));
        stmts.push(db.prepare(`UPDATE receipts SET exported_zip = ?, exported_at = ? WHERE uuid = ?`).bind(`api:${res.submissionUuid}`, at, a.uuid));
      }
      for (const x of res.rejected)
        stmts.push(etaRowStmt(db, { uuid: x.uuid, status: "rejected", submission_uuid: res.submissionUuid, long_id: "", errors: x.errors.length ? x.errors : ["المصلحة رفضته من غير سبب"], submitted_at: at, checked_at: at }));
      await batchAll(db, stmts);
      out.accepted += res.accepted.length; out.rejected += res.rejected.length;
      continue;
    }
    if (r.status === 422) {
      out.stopped = `نفس الإيصالات اتبعتت من أقل من 10 دقايق${r.retryAfter ? `، استنى ${r.retryAfter} ثانية` : ""} ودوس «حدّث الحالة»`;
      break;
    }
    let lines: string[] = [];
    try { lines = errorLines(JSON.parse(r.body)?.error ?? JSON.parse(r.body)); } catch { lines = [r.body.slice(0, 300)]; }
    const why = r.status === 403 ? "المصلحة رفضت إن نقطة البيع دي تبعت إيصالات الرقم الضريبي ده (IncorrectSubmitter)" : `${r.status}: ${lines.join("، ") || "من غير تفاصيل"}`;
    const at = now();
    await batchAll(db, file.receipts.map(x => etaRowStmt(db, { uuid: x.uuid, status: "rejected", submission_uuid: "", long_id: "", errors: [why], submitted_at: at, checked_at: at })));
    out.rejected += file.receipts.length;
    out.stopped = why;
    break;
  }
  return out;
}

/** بيتابع الإيصالات اللي حالتها «اتبعتت» لحد ما المصلحة تقول Valid أو Invalid. */
async function checkSubmissions(env: Env): Promise<{ checked: number; valid: number; invalid: number; waiting: number }> {
  const db = env.DB;
  await ensureSchema(db);
  const { results } = await db.prepare(`SELECT DISTINCT submission_uuid FROM receipt_eta WHERE status = 'submitted' AND submission_uuid <> ''`).all<{ submission_uuid: string }>();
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
        return db.prepare(`UPDATE receipt_eta SET status = ?, long_id = CASE WHEN ? <> '' THEN ? ELSE long_id END, errors = ?, checked_at = ? WHERE uuid = ?`)
          .bind(x.status, x.longId, x.longId, JSON.stringify(x.status === "invalid" ? (x.errors.length ? x.errors : d.errors) : []), at, x.uuid);
      });
      await batchAll(db, stmts);
      if (page >= d.totalPages) break;
    }
  }
  return out;
}

app.post("/eta/submit", async c => {
  if (!posConfigured(c.env as PosEnv)) throw bad(new PosNotConfigured().message);
  const db = c.env.DB;
  const b = await c.req.json<{ uuids?: string[] }>().catch(() => ({} as { uuids?: string[] }));
  // إرسال واحد بس في نفس الوقت (دوستين أو تابين ما يبعتوش نفس الإيصالات مرتين). القفل بيخلص لوحده بعد دقيقتين.
  const now = Date.now();
  const lock = await db.prepare(`INSERT INTO portal (key, json) VALUES ('eta_submit_lock', ?1) ON CONFLICT(key) DO UPDATE SET json = ?1
    WHERE CAST(json_extract(portal.json, '$.at') AS INTEGER) < ?2 RETURNING key`).bind(JSON.stringify({ at: now }), now - 120_000).all();
  if (!lock.results.length) throw bad("فيه إرسال شغال دلوقتي. استنى شوية ودوس «حدّث الحالة».", 409);
  try {
    return c.json(await submitToEta(c.env, Array.isArray(b.uuids) ? b.uuids.map(String) : undefined));
  } finally {
    await db.prepare(`UPDATE portal SET json = '{"at":0}' WHERE key = 'eta_submit_lock'`).run();
  }
});

app.post("/eta/submit/check", async c => {
  if (!posConfigured(c.env as PosEnv)) throw bad(new PosNotConfigured().message);
  return c.json(await checkSubmissions(c.env));
});

// ===================== الـAPI الرسمي بتاع المصلحة (حساب ERP) =====================

/** متظبط ولا لأ، والجلب الحالي. ما بيكلمش المصلحة. */
app.get("/eta/status", async c => c.json({ configured: etaConfigured(c.env), apiBase: apiUrl(c.env), job: await getJob(c.env.DB) }));

/** بيجرب الاتصال: توكن جديد من id.eta.gov.eg، وطلب بسيط (أنواع المستندات). */
app.post("/eta/test", async c => {
  const started = Date.now();
  await etaToken(c.env, true);
  const r = await etaGet(c.env, "/api/v1.0/documenttypes");
  return c.json({
    ok: r.status === 200, status: r.status, ms: Date.now() - started,
    message: r.status === 200 ? "الاتصال شغال: المصلحة قبلت حساب الـERP وردت على الـAPI."
      : `التوكن اتاخد، بس الـAPI رد بـ${r.status}: ${r.body.slice(0, 200)}`,
  });
});

// ===================== طلبات أكواد EGS =====================
// الطلب بيتبعت بس لما البائع يدوس «ابعت» بعد ما يراجعه. بعد الموافقة الصنف بياخد الكود لوحده مع التحديث.

interface CodeState { requests: CodeRequest[]; pending: Record<string, string>; rejected: Record<string, string>; refreshedAt: string }

async function codeState(db: D1Database): Promise<CodeState> {
  const row = await db.prepare(`SELECT json FROM portal WHERE key = 'egs_requests'`).first<{ json: string }>();
  return { requests: [], pending: {}, rejected: {}, refreshedAt: "", ...(row ? JSON.parse(row.json) as Partial<CodeState> : {}) };
}
const saveCodeState = (db: D1Database, s: CodeState) =>
  db.prepare(`INSERT INTO portal (key, json) VALUES ('egs_requests', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(JSON.stringify(s));

/** طلباتي من المصلحة (لحد 5 صفحات × 100، الأحدث الأول)، وربط الأصناف اللي طلباتها اتوافق عليها. */
async function refreshCodeRequests(env: Env): Promise<CodeState & { linked: string[]; added: number }> {
  const db = env.DB;
  const state = await codeState(db);
  const all: CodeRequest[] = [];
  for (let pn = 1; pn <= 5; pn++) {
    const r = await etaGet(env, `/api/v1.0/codetypes/requests/my?Ps=100&Pn=${pn}&OrderDirections=Descending`);
    if (r.status !== 200) throw bad(`المصلحة ردت بـ${r.status} على طلب «طلباتي»: ${r.body.slice(0, 200)}`);
    const page = parseCodeRequests(r.body);
    all.push(...page);
    if (page.length < 100) break;
  }
  const items = await listItems(db);
  const { changed, done, rejected } = applyApprovals(items, state.pending, all);
  // الأكواد المعتمدة اللي مش على أي صنف (مثلاً اتطلبت من البوابة) بتتضاف أصناف جديدة، زي مزامنة الأكواد في الديسكتوب
  const added = mergeCodes(items, all.filter(r => r.status.toLowerCase() === "approved")
    .map(r => ({ codeType: "EGS", itemCode: r.itemCode, name: r.codeName, status: r.status, active: r.active })));
  const pending = Object.fromEntries(Object.entries(state.pending).filter(([id]) => !(id in done) && !(id in rejected)));
  const next: CodeState = { requests: all, pending, rejected: { ...state.rejected, ...rejected }, refreshedAt: new Date().toISOString() };
  await batchAll(db, [...changed.map(i => saveItemStmt(db, i)), ...added.map(i => insertNewItemStmt(db, i)), saveCodeState(db, next)]);
  return { ...next, linked: changed.map(i => i.name), added: added.length };
}

/**
 * الرقم الداخلي لأكواد EGS: بيزيد بس وعمره ما يتكرر. آخر رقم اتحجز محفوظ في portal (egs_seq)،
 * والرقم الجاي أكبر منه ومن كل رقم في الأصناف والطلبات (حتى المرفوضة).
 */
async function egsNext(db: D1Database, rin: string, state: CodeState): Promise<number> {
  const [codes, seq] = await Promise.all([
    db.prepare(`SELECT item_code FROM items WHERE item_type = 'EGS'`).all<{ item_code: string }>(),
    db.prepare(`SELECT json FROM portal WHERE key = 'egs_seq'`).first<{ json: string }>(),
  ]);
  const last = seq ? Number((JSON.parse(seq.json) as { last?: number }).last ?? 0) : 0;
  const used = usedEgsCodes(codes.results.map(r => ({ itemType: "EGS", itemCode: r.item_code })), state.requests, [...Object.values(state.pending), ...Object.values(state.rejected)]);
  return nextEgsNumber(rin, used, last);
}

/** بيحجز الرقم n لو لسه أكبر من آخر رقم اتحجز (عملية واحدة في D1، فطلبين في نفس الوقت ما ياخدوش نفس الرقم). */
async function reserveEgsNumber(db: D1Database, n: number): Promise<boolean> {
  const [, upd] = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO portal (key, json) VALUES ('egs_seq', '{"last":0}')`),
    db.prepare(`UPDATE portal SET json = json_object('last', ?1) WHERE key = 'egs_seq' AND CAST(json_extract(json, '$.last') AS INTEGER) < ?1 RETURNING key`).bind(n),
  ]);
  return (upd.results?.length ?? 0) > 0;
}

app.get("/codes/requests", async c => {
  const s = c.req.query("refresh") ? await refreshCodeRequests(c.env) : { ...(await codeState(c.env.DB)), linked: [] as string[], added: 0 };
  const rin = (await getSettings(c.env.DB)).rin;
  return c.json({ ...s, parents: usedParents(s.requests), nextNumber: rin ? await egsNext(c.env.DB, rin, s) : null });
});

/** أكواد GPC (مستوى 4) بالاسم أو الرقم، من Search Published Codes. التوثيق مش بيقول نوع الكتالوج بالظبط، فبنجرب GPC وبعدين GS1. */
app.get("/codes/gpc", async c => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 2) throw bad("اكتب حرفين على الأقل");
  const param = /^\d+$/.test(q) ? `CodeLookupValue=${encodeURIComponent(q)}` : `CodeName=${encodeURIComponent(q)}`;
  const tried: string[] = [];
  for (const path of [`/api/v1.0/codetypes/GPC/codes?${param}&OnlyActive=true&Ps=30&Pn=1`, `/api/v1.0/codetypes/GS1/codes?${param}&CodeTypeLevelNumber=4&OnlyActive=true&Ps=30&Pn=1`]) {
    const r = await etaGet(c.env, path);
    tried.push(`${path.split("?")[0]}: ${r.status}`);
    if (r.status !== 200) continue;
    const found = parseGpc(r.body).filter(g => !g.level || /4|brick/i.test(g.level));
    if (found.length) return c.json({ results: found, tried });
  }
  return c.json({ results: [], tried });
});

app.post("/codes/requests", async c => {
  const db = c.env.DB;
  const b = await c.req.json<{ itemId?: string; request?: EgsRequestInput }>();
  const [settings, item] = await Promise.all([getSettings(db), getItem(db, String(b.itemId ?? ""))]);
  if (!item) throw bad("الصنف مش موجود", 404);
  const r = b.request;
  if (!r) throw bad("الطلب فاضي");
  const problems = egsRequestProblems(r, settings.rin);
  if (problems.length) throw bad(problems.join("، "));
  const dup = await db.prepare(`SELECT name FROM items WHERE item_type = 'EGS' AND item_code = ? AND id <> ?`).bind(r.itemCode.trim(), item.id).first<{ name: string }>();
  if (dup) throw bad(`الكود ${r.itemCode} موجود بالفعل على صنف «${dup.name}»`, 409);
  // الرقم الداخلي لازم يكون جديد: أكبر من كل رقم اتستخدم أو اتحجز، ونحجزه قبل ما نبعت
  const n = egsNumber(settings.rin, r.itemCode)!;
  const stateBefore = await codeState(db);
  const next = await egsNext(db, settings.rin, stateBefore);
  if (n < next || !(await reserveEgsNumber(db, n))) {
    const again = await egsNext(db, settings.rin, stateBefore);
    throw bad(`الرقم ${n} اتاخد أو أقل من آخر رقم اتستخدم. الرقم الجديد ${again}: راجع الطلب وابعته تاني.`, 409);
  }
  const body = egsRequestBody(r);
  const res = await etaPost(c.env, "/api/v1.0/codetypes/requests/codes", body);
  const err = etaError(res.body);
  if (res.status >= 300 || err) throw bad(`المصلحة رفضت الطلب: ${err ?? `${res.status} ${res.body.slice(0, 300)}`}`);
  const state = await codeState(db);
  state.pending[item.id] = r.itemCode.trim();
  delete state.rejected[item.id];
  state.requests = [{ requestId: "", itemCode: r.itemCode.trim(), codeName: r.codeName.trim(), status: "Submitted", requestType: "New",
    parentItemCode: r.parentCode.trim(), parentName: "", created: new Date().toISOString(), active: true }, ...state.requests.filter(x => x.itemCode !== r.itemCode.trim())];
  await saveCodeState(db, state).run();
  return c.json({ ok: true, sent: body, response: res.body.slice(0, 1000) });
});

// ===================== المشتريات (الفواتير المستلمة) =====================

app.get("/received", async c => {
  const db = c.env.DB;
  const [received, items, receipts] = await Promise.all([listReceived(db), listItems(db), receiptsInOrder(db)]);
  const stock = computeStock(items, received, receipts).map(s => ({
    itemId: s.item?.id ?? null, key: s.key, name: s.name, received: s.received.toFixed(), sold: s.sold.toFixed(), remaining: s.remaining.toFixed(),
    problems: s.item ? itemProblems(s.item, "").length > 0 : false,
  }));
  const invoices = received.map(i => ({
    uuid: i.uuid, internalId: i.internalId, issuerName: i.issuerName || i.issuerId, dateTimeIssued: i.dateTimeIssued, total: i.total,
    status: i.status, kind: quantitySign(i), lines: i.hasLines ? i.lines.length : null, valid: isValidDoc(i),
  }));
  return c.json({ invoices, stock, lastSync: (await getSettings(db)).lastReceivedSyncUtc });
});

/** فاتورة مستلمة بسطورها، وكل سطر بالصنف اللي يخصه (سعره الحالي وضرايبه) عشان صفحة تحديث الأسعار. */
app.get("/received/:uuid", async c => {
  const db = c.env.DB;
  const row = await db.prepare(`SELECT json FROM received WHERE uuid = ?`).bind(c.req.param("uuid")).first<{ json: string }>();
  if (!row) throw bad("الفاتورة مش موجودة", 404);
  const inv = JSON.parse(row.json) as import("../src/core/portal").ReceivedInvoice;
  const items = await listItems(db);
  return c.json({
    ...inv,
    lines: inv.lines.map(l => {
      const it = isGoods(l) ? findItem(items, l.itemType, l.itemCode) : undefined;
      return { ...l, goods: isGoods(l), item: it ? { id: it.id, name: it.name, unitPrice: it.unitPrice, taxes: it.taxes } : null };
    }),
  });
});

app.post("/received/sync", async c => {
  const b = await c.req.json<{ from?: string }>();
  try { return c.json(await startJob(c.env, String(b.from ?? ""))); }
  catch (e) { throw bad((e as Error).message); }
});
app.post("/received/sync/step", async c => {
  try { return c.json(await stepJob(c.env)); }
  catch (e) { throw bad((e as Error).message); }
});
app.post("/received/sync/cancel", async c => c.json(await cancelJob(c.env.DB)));

// ===================== استيراد بيانات تطبيق الديسكتوب =====================
// الصفحة بتحوّل الملفات (src/core/desktop.ts) وبتبعت دفعات صغيرة.

const chunk = <T>(v: unknown, max: number, what: string): T[] => {
  if (!Array.isArray(v)) throw bad(`${what} لازم تبقى قايمة`);
  if (v.length > max) throw bad(`ابعت ${what} على دفعات (لحد ${max} في المرة)`);
  return v as T[];
};

app.get("/import/state", async c => c.json(await importState(c.env.DB)));
app.post("/import/items", async c => {
  const b = await c.req.json<{ items?: unknown; overwrite?: boolean }>();
  return c.json(await importItems(c.env.DB, chunk(b.items, 300, "الأصناف"), !!b.overwrite));
});
app.post("/import/receipts", async c => {
  const b = await c.req.json<{ receipts?: unknown }>();
  return c.json(await importReceipts(c.env.DB, chunk(b.receipts, 100, "الإيصالات")));
});
app.post("/import/received", async c => {
  const b = await c.req.json<{ invoices?: unknown }>();
  return c.json(await importReceived(c.env.DB, chunk(b.invoices, 100, "الفواتير المستلمة")));
});

export default {
  fetch: app.fetch,
  // كل نص ساعة: لو فيه إيصالات مستنية أكواد، بنشوف المصلحة وافقت ولا لأ ونصدر اللي جاهز
  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(processHeld(env).then(r => { if (r.error) console.error(r.error); else if (r.checked) console.log("held receipts", r); }));
    // ومتابعة الإيصالات اللي اتبعتت مباشرة لحد ما المصلحة تقول Valid أو Invalid
    ctx.waitUntil(checkSubmissions(env).then(r => { if (r.checked) console.log("eta submissions", r); }).catch(e => console.error("eta submissions", e)));
  },
} satisfies ExportedHandler<Env>;
