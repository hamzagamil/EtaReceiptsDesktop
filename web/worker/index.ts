// الـWorker: الـAPI بتاع التطبيق. الصفحات (React) بتتخدم من نفس الـWorker كـstatic assets.
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { combineItems, defaultSettings, fixForeignCodes, isOwnCode, itemProblems, newItem, newItemId, settingsProblems, toLine, type AppSettings, type CatalogItem } from "../src/core/catalog";
import { checkHeld, heldNote, needsAction, type HeldReceipt, type HeldStatus } from "../src/core/held";
import { codeState as itemCodeState, codeUsageBody, linkUsableSupplierCodes, type AutoCodeLog, type CodeState as ItemCodeState } from "../src/core/autocodes";
import { addUsable, usableCodes } from "./usable";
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
import { apiUrl, EtaAuthFailed, EtaNotConfigured, etaConfigured, etaGet, etaPost, etaSend, etaToken } from "./eta-api";
import { applyApprovals, egsNumber, egsRequestBody, egsRequestProblems, etaError, nextEgsNumber, parseCodeRequests, parseGpc, suggestEgsRequest, usedEgsCodes, usedParents, type CodeRequest, type EgsRequestInput } from "../src/core/codes";
import { ImportRefused, importItems, importReceived, importReceipts, importState } from "./importer";
import { dailyPractice, generatePracticeNow, getPracticeConfig, practiceDays, practiceOfDay, practiceStmt, savePracticeConfig } from "./practice";
import type { PracticeReceipt } from "../src/core/practice";
import { buildPreprod, cleanPreprodProfile, defaultPreprodProfile, preprodFile, preprodProblems, type PreprodProfile } from "../src/core/practiceEta";
import { cancelJob, getJob, startJob, stepJob } from "./sync";
import { callbackInfo, fetchNewDocs } from "./callback";
import { checkSubmissions } from "./check";
import { cairoDate, findItem, isGoods, isValidDoc, lineKey, mergeCodes, quantitySign, unlinkSupplierCode, type ReceivedInvoice } from "../src/core/portal";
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
  if (out.stockStartDate && !/^\d{4}-\d{2}-\d{2}$/.test(out.stockStartDate)) throw bad("يوم بداية المخزون لازم يبقى بالشكل YYYY-MM-DD");
  if (out.defaultGpc.trim() && !/^\d{8}$/.test(out.defaultGpc.trim())) throw bad("كود GPC لازم يبقى 8 أرقام");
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
  const [items, receipts, received, settings] = await Promise.all([listItems(db), receiptsInOrder(db), listReceived(db), getSettings(db)]);
  const stock = computeStock(items, received, receipts, settings.stockStartDate);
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
    lastCostDate: String(b.lastCostDate ?? ""), restricted: b.restricted === true,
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
  const fix = fixForeignCodes(items, settings.rin, await usableCodes(db));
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
async function issueNow(db: D1Database, body: IssueBody, practice?: PracticeReceipt): Promise<ReceiptRecord> {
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

  if (practice) practice.issued = { uuid: issued.record.uuid, number: issued.record.receiptNumber, json: issued.record.documentJson };
  // الإيصال ورقم الإيصال الجاي في batch واحد (atomic). لو إيصال تاني اتصدر في نفس اللحظة، الرقم الـUNIQUE بيرفض التاني.
  try {
    await db.batch([insertReceiptStmt(db, issued.record), saveSettingsStmt(db, issued.settings), ...priceUpdates.map(i => saveItemStmt(db, i)), ...(practice ? [practiceStmt(db, practice)] : [])]);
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

async function createReceipt(env: Env, body: IssueBody, practice?: PracticeReceipt): Promise<ReceiptRecord | { held: HeldReceipt }> {
  const db = env.DB;
  if (!Array.isArray(body.lines) || body.lines.length === 0) throw bad("الإيصال فاضي");
  // كل الأصناف لازم بأكواد مسموحة (EGS بتاعك أو GS1 مسجل استخدامه ليك). غير كده الإيصال بيستنى الأكواد.
  const settings = await getSettings(db);
  const stateOf = await codeStates(db, settings);
  const lineItems = await Promise.all(body.lines.map(l => getItem(db, String(l.itemId))));
  const notOk = lineItems.filter((it): it is CatalogItem => !!it && stateOf(it).state !== "ok");
  if (notOk.length === 0) {
    return issueNow(db, body, practice);
  }
  if (settings.autoRequestCodes) await autoRequestCodes(env, notOk).catch(e => console.error("auto codes", e));
  // ممكن الطلب يرجع إن الكود مسجل ليك بالفعل: نصدر على طول
  const again = await codeStates(db, settings);
  const items2 = await Promise.all(body.lines.map(l => getItem(db, String(l.itemId))));
  if (items2.every(it => !!it && again(it).state === "ok")) {
    return issueNow(db, body, practice);
  }
  return { held: await holdReceipt(env, body, practice) };
}

async function submitGenerated(env: Env): Promise<void> {
  if ((await getSettings(env.DB)).autoSubmit && posConfigured(env as PosEnv))
    await withSubmitLock(env.DB, () => submitToEta(env));
}

async function issueGenerated(env: Env, p: PracticeReceipt): Promise<void> {
  await createReceipt(env, { lines: p.lines, buyer: { name: p.buyerName } }, p);
}

app.post("/receipts", async c => {
  const r = await createReceipt(c.env, await c.req.json<IssueBody>());
  if (!("held" in r)) c.executionCtx.waitUntil(submitGenerated(c.env).catch(e => console.error("auto submit", e)));
  return "held" in r ? c.json(r, 202) : c.json(r, 201);
});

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

/** بيحفظ البيعة كإيصال مستني أكواد (من غير رقم ولا UUID). بيرمي bad() لو مفيش حاجة يستناها. */
async function holdReceipt(env: Env, body: IssueBody, practice?: PracticeReceipt): Promise<HeldReceipt> {
  const db = env.DB;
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
  const stateOf = await codeStates(db, settings, state);
  const check = checkHeld(held, items, settings.rin, state.pending, state.rejected, it => {
    const x = stateOf(it);
    return !settings.autoRequestCodes && (x.state === "request_gs1" || x.state === "request_egs") ? { ...x, state: "none" } : x;
  });
  if (check.ready) throw bad("كل الأصناف ليها أكواد مسموحة: اصدر الإيصال على طول");
  if (needsAction(check))
    throw bad(check.noRequest.length && !check.rejected.length && !check.missing.length
      ? `اطلب كود الأول لـ${check.noRequest.map(r => `«${r.name}»`).join("، ")} (أو اربطه بصنف بكودك المعتمد)، وبعدين احفظ الإيصال`
      : heldNote(check));
  try {
    held.totalAmount = calculate(read.map(r => ({
      description: r.item.name, internalCode: r.item.internalCode || r.item.id, itemType: r.item.itemType, itemCode: r.item.itemCode, unitType: r.item.unitType,
      quantity: r.q, unitPrice: r.unitPrice, discountAmount: r.discount ?? ZERO, taxes: r.item.taxes,
    }))).totalAmount.toFixed();
  } catch (e) { throw bad((e as Error).message); }
  held.note = heldNote(check);
  if (practice) practice.heldId = held.id;
  await batchAll(db, [heldStmt(db, held), ...priceUpdates.map(i => saveItemStmt(db, i)), ...(practice ? [practiceStmt(db, practice)] : [])]);
  return held;
}

app.post("/receipts/hold", async c => c.json(await holdReceipt(c.env, await c.req.json<IssueBody>()), 201));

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
  let [items, settings] = await Promise.all([listItems(db), getSettings(db)]);
  // الأصناف اللي لسه ما اتطلبلهاش كود: نطلب دلوقتي (لو الإعداد شغال)، وبعدين نقرا الحالة من جديد
  const heldItems = items.filter(i => waiting.some(h => h.lines.some(l => l.itemId === i.id)));
  if ((await autoRequestCodes(env, heldItems)).length) { state = await codeState(db); items = await listItems(db); }
  const stateOf = await codeStates(db, settings, state);
  // من غير الطلب الآلي: الصنف اللي محتاج طلب يبقى محتاجك
  // صنف الطلب الآلي بتاعه مستني منك اسم: الإيصال بيقف ويقولك (مش «مستني المصلحة»)
  const logRow = await db.prepare(`SELECT json FROM portal WHERE key = 'code_auto_log'`).first<{ json: string }>();
  const needInput = new Set((logRow ? (JSON.parse(logRow.json) as AutoCodeLog[]) : []).filter(l => l.result === "needs_input" && Date.parse(l.at) > Date.now() - 24 * 3600 * 1000).map(l => l.itemId));
  const stateFor = (it: CatalogItem): ItemCodeState => {
    const x = stateOf(it);
    if ((x.state === "request_gs1" || x.state === "request_egs") && (!settings.autoRequestCodes || needInput.has(it.id))) return { ...x, state: "none" };
    return x;
  };
  const out = { checked: waiting.length, issued: [] as string[], needAction: 0, sent: 0 };
  const issuedUuids: string[] = [];
  const now = () => new Date().toISOString();
  for (const h of waiting) {
    const check = checkHeld(h, items, settings.rin, state.pending, state.rejected, stateFor);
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
  if (issuedUuids.length && settings.autoSubmit && posConfigured(env as PosEnv)) {
    try { out.sent = (await submitToEta(env, { uuids: issuedUuids })).accepted; }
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
  const [all, out] = await Promise.all([receiptsInOrder(c.env.DB), c.env.DB.prepare(`SELECT uuid FROM receipts WHERE in_chain = 0`).all<{ uuid: string }>()]);
  // الإيصالات اللي اترفعت من برّه السلسلة: بنتأكد من الـUUID بتاعها بس
  const outside = new Set(out.results.map(r => r.uuid));
  const chain = all.filter(r => !outside.has(r.uuid));
  const problems = [...await checkChain(chain)];
  for (const r of all.filter(r => outside.has(r.uuid))) problems.push(...await checkChain([r]));
  return c.json({ count: all.length, problems });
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
 * uuids = إيصالات معينة البائع اختارها (المرفوضة أو Invalid أو المستنية موافقته)، حتى لو كانت اتبعتت قبل كده بالـAPI.
 */
async function toSubmit(db: D1Database, uuids?: string[]): Promise<(ReceiptRecord & { seq: number })[]> {
  const all = await receiptsInOrder(db);
  const { results } = await db.prepare(`SELECT uuid, status FROM receipt_eta`).all<{ uuid: string; status: string }>();
  const st = new Map(results.map(r => [r.uuid, r.status]));
  return all.filter(r => {
    const s = st.get(r.uuid) ?? "";
    if (uuids) return uuids.includes(r.uuid) && (r.exportedZip === "" || r.exportedZip.startsWith("api:")) && ["", "rejected", "invalid", "needs_approval"].includes(s);
    // اللي اترفض قبل كده ما بيتبعتش تاني لوحده (هيترفض بنفس السبب): «ابعته تاني» على الإيصال، أو ZIP
    return r.exportedZip === "" && s === "";
  });
}

/** الإيصال فيه صنف عليه قيد صرف؟ (بالكود اللي اتباع بيه) */
function restrictedIn(documentJson: string, restricted: ReadonlySet<string>): string[] {
  try {
    const d = JSON.parse(documentJson) as { itemData?: { itemType?: string; itemCode?: string; description?: string }[] };
    return (d.itemData ?? []).filter(l => restricted.has(`${String(l.itemType).toUpperCase()}:${String(l.itemCode).trim()}`)).map(l => String(l.description ?? l.itemCode));
  } catch { return []; }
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
    autoSubmit: (await getSettings(db)).autoSubmit,
    serial: (await getSettings(db)).deviceSerialNumber,
    pending: pending.length,
    late: pending.filter(r => tooLate(r.dateTimeIssuedUtc)).length,
    counts: Object.fromEntries(counts.results.map(r => [r.status, r.n])),
  });
});

/**
 * بيبعت الإيصالات بالترتيب على دفعات. أول دفعة تفشل بالكامل بتوقف الباقي (عشان سلسلة previousUUID).
 * الإيصال اللي فيه صنف عليه قيد صرف ما بيتبعتش غير لو approved (البائع داس «وافق وابعت»)؛ غير كده بيتعلّم «مستني موافقتك».
 */
async function submitToEta(env: Env, opts: { uuids?: string[]; approved?: boolean } = {}): Promise<{ sent: number; accepted: number; rejected: number; needApproval: number; stopped: string | null }> {
  const db = env.DB;
  const settings = await getSettings(db);
  const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  let receipts = await toSubmit(db, opts.uuids);
  const out = { sent: 0, accepted: 0, rejected: 0, needApproval: 0, stopped: null as string | null };
  if (!opts.approved) {
    const restricted = new Set((await listItems(db)).filter(i => i.restricted).map(i => `${i.itemType.toUpperCase()}:${i.itemCode.trim()}`));
    const hold = restricted.size ? receipts.filter(r => restrictedIn(r.documentJson, restricted).length) : [];
    if (hold.length) {
      const at = now();
      await batchAll(db, hold.map(r => etaRowStmt(db, { uuid: r.uuid, status: "needs_approval", submission_uuid: "", long_id: "", errors: [`فيه صنف عليه قيد صرف: ${restrictedIn(r.documentJson, restricted).join("، ")}`], submitted_at: "", checked_at: at })));
      out.needApproval = hold.length;
      const held = new Set(hold.map(r => r.uuid));
      receipts = receipts.filter(r => !held.has(r.uuid));
    }
  }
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

app.post("/eta/submit", async c => {
  if (!posConfigured(c.env as PosEnv)) throw bad(new PosNotConfigured().message);
  const db = c.env.DB;
  const b = await c.req.json<{ uuids?: string[] }>().catch(() => ({} as { uuids?: string[] }));
  // إيصالات معينة البائع اختارها بنفسه (ابعته تاني / وافق وابعت) = موافقته
  const uuids = Array.isArray(b.uuids) ? b.uuids.map(String) : undefined;
  const r = await withSubmitLock(db, () => submitToEta(c.env, { uuids, approved: !!uuids }));
  if (!r) throw bad("فيه إرسال شغال دلوقتي. استنى شوية ودوس «حدّث الحالة».", 409);
  return c.json(r);
});

/** إرسال واحد بس في نفس الوقت (دوستين، تابين، أو الإرسال الآلي). القفل بيخلص لوحده بعد دقيقتين. null = فيه إرسال شغال. */
async function withSubmitLock<T>(db: D1Database, f: () => Promise<T>): Promise<T | null> {
  const now = Date.now();
  const lock = await db.prepare(`INSERT INTO portal (key, json) VALUES ('eta_submit_lock', ?1) ON CONFLICT(key) DO UPDATE SET json = ?1
    WHERE CAST(json_extract(portal.json, '$.at') AS INTEGER) < ?2 RETURNING key`).bind(JSON.stringify({ at: now }), now - 120_000).all();
  if (!lock.results.length) return null;
  try { return await f(); }
  finally { await db.prepare(`UPDATE portal SET json = '{"at":0}' WHERE key = 'eta_submit_lock'`).run(); }
}

/**
 * الشغل الدوري (كل 10 دقايق): الإيصالات المستنية أكواد، طلبات الأكواد الآلية، الإرسال الآلي، ومتابعة الحالة.
 * كل خطوة بتكلم المصلحة بس لو عندها حاجة تعملها.
 */
async function periodic(env: Env): Promise<Record<string, unknown>> {
  const db = env.DB;
  await ensureSchema(db);
  const settings = await getSettings(db);
  const out: Record<string, unknown> = {};
  const step = async (name: string, f: () => Promise<unknown>) => { try { out[name] = await f(); } catch (e) { out[name] = { error: (e as Error).message }; } };
  await step("held", () => processHeld(env));
  if (settings.autoRequestCodes && etaConfigured(env))
    await step("codes", async () => (await autoRequestCodes(env, await autoCodeCandidates(db, settings))).length);
  if (settings.autoSubmit && posConfigured(env as PosEnv))
    await step("submit", () => withSubmitLock(db, () => submitToEta(env)));
  await step("check", () => checkSubmissions(env));
  // فواتير مستلمة جديدة الإشعارات قالت عليها وما اتجابتش لسه (worker/callback.ts)
  if (etaConfigured(env)) await step("docs", () => fetchNewDocs(env, 10));
  return out;
}

/** الإيصالات اللي فيها صنف عليه قيد صرف ومستنية موافقة البائع. */
app.get("/eta/submit/approvals", async c => {
  const { results } = await c.env.DB.prepare(`SELECT r.uuid, r.receipt_number, r.issued_utc, r.total_amount, r.summary, e.errors FROM receipts r
    JOIN receipt_eta e ON e.uuid = r.uuid WHERE e.status = 'needs_approval' ORDER BY r.seq`).all<{ uuid: string; receipt_number: string; issued_utc: string; total_amount: string; summary: string; errors: string }>();
  return c.json({ receipts: results.map(r => ({ uuid: r.uuid, receiptNumber: r.receipt_number, issuedUtc: r.issued_utc, totalAmount: r.total_amount, summary: r.summary, reasons: JSON.parse(r.errors) as string[] })) });
});

app.post("/eta/submit/check", async c => {
  if (!posConfigured(c.env as PosEnv)) throw bad(new PosNotConfigured().message);
  return c.json(await checkSubmissions(c.env));
});

// ===================== إشعارات المصلحة (callback) =====================
// المصلحة بتنادي Worker تاني صغير (callback/، اسمه eta-callback، مش ورا Access) وهو بيكلم ده من جوه Cloudflare
// بالـRPC (EtaNotifications في worker/callback.ts). مفيش هنا أي عنوان مفتوح من غير Access.

/** المفتاح متظبط على Worker الإشعارات ولا لأ ما نقدرش نعرفه من هنا؛ بنعرض آخر الإشعارات اللي وصلت. */
app.get("/eta/notifications", async c => c.json(await callbackInfo(c.env)));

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
  const [items, settings, ledger] = await Promise.all([listItems(db), getSettings(db),
    db.prepare(`SELECT code, item_id FROM code_usage_sent`).all<{ code: string; item_id: string }>()]);
  // طلبات الاستخدام اللي اتبعتت ومش في المستني (اتمسحت من الحالة): ترجع، عشان الصنف ياخد الكود لما يتوافق عليه
  const byId = new Map(items.map(i => [i.id, i]));
  for (const r of ledger.results) {
    const it = byId.get(r.item_id);
    if (it && !state.pending[it.id] && !state.rejected[it.id] && it.itemCode.trim() !== r.code) state.pending[it.id] = r.code;
  }
  const { changed, done, rejected } = applyApprovals(items, state.pending, all);
  // طلبات استخدام كود EGS بتاع مورد اتوافق عليها (من هنا أو من البوابة): الصنف اللي عليه كود المورد ده بياخده
  const usable = await usableCodes(db, all);
  for (const it of linkUsableSupplierCodes(items, usable, settings.rin, usable)) if (!changed.some(x => x.id === it.id)) changed.push(it);
  // أكوادك المعتمدة (ببادئة رقم تسجيلك) اللي مش على أي صنف (مثلاً اتطلبت من البوابة) بتتضاف أصناف جديدة، زي مزامنة الأكواد في الديسكتوب
  // (طلبات استخدام GS1 أو EGS مورد مش أصناف جديدة: الكود بيبقى مسموح بس)
  const added = mergeCodes(items, all.filter(r => r.status.toLowerCase() === "approved" && isOwnCode("EGS", r.itemCode, settings.rin))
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
  const settings = await getSettings(c.env.DB);
  const rin = settings.rin;
  return c.json({ ...s, parents: usedParents(s.requests), nextNumber: rin ? await egsNext(c.env.DB, rin, s) : null, defaultGpc: settings.defaultGpc });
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

/** بيبعت طلب كود EGS جديد (بعد التحقق وحجز الرقم). بيرمي bad() لأي غلط. */
async function sendEgsRequest(env: Env, settings: AppSettings, item: CatalogItem, r: EgsRequestInput): Promise<{ body: unknown; response: string }> {
  const db = env.DB;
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
  const res = await etaPost(env, "/api/v1.0/codetypes/requests/codes", body);
  const err = etaError(res.body);
  if (res.status >= 300 || err) throw bad(`المصلحة رفضت الطلب: ${err ?? `${res.status} ${res.body.slice(0, 300)}`}`);
  const state = await codeState(db);
  state.pending[item.id] = r.itemCode.trim();
  delete state.rejected[item.id];
  state.requests = [{ requestId: "", itemCode: r.itemCode.trim(), codeName: r.codeName.trim(), status: "Submitted", requestType: "New",
    parentItemCode: r.parentCode.trim(), parentName: "", created: new Date().toISOString(), active: true }, ...state.requests.filter(x => x.itemCode !== r.itemCode.trim())];
  await saveCodeState(db, state).run();
  return { body, response: res.body.slice(0, 1000) };
}

app.post("/codes/requests", async c => {
  const db = c.env.DB;
  const b = await c.req.json<{ itemId?: string; request?: EgsRequestInput }>();
  const [settings, item] = await Promise.all([getSettings(db), getItem(db, String(b.itemId ?? ""))]);
  if (!item) throw bad("الصنف مش موجود", 404);
  if (!b.request) throw bad("الطلب فاضي");
  const r = await sendEgsRequest(c.env, settings, item, b.request);
  return c.json({ ok: true, sent: r.body, response: r.response });
});

// ===================== الأكواد المسموحة والطلبات الآلية =====================
// src/core/autocodes.ts: الصنف بيتباع بكود EGS بتاعك، أو GS1 مسجل استخدامه ليك. غير كده بنطلب لوحدنا (لو الإعداد شغال).

/** دالة حالة كود كل صنف (من غير ما نكلم المصلحة). */
async function codeStates(db: D1Database, settings: AppSettings, state?: CodeState): Promise<(it: CatalogItem) => ItemCodeState> {
  const st = state ?? await codeState(db);
  const [usable, sent] = await Promise.all([usableCodes(db, st.requests), sentUsageCodes(db)]);
  return it => {
    const x = itemCodeState(it, settings.rin, usable, st.pending, st.rejected, st.requests);
    // طلب الاستخدام اتبعت قبل كده (حتى لو حالة الطلبات اتمسح منها): بنستنى، ما نبعتش تاني
    return (x.state === "request_gs1" || x.state === "request_egs") && sent.has(x.code) ? { ...x, state: "waiting" } : x;
  };
}

/** الأكواد اللي اتبعت لها طلب استخدام (جدول code_usage_sent). */
async function sentUsageCodes(db: D1Database): Promise<Set<string>> {
  const { results } = await db.prepare(`SELECT code FROM code_usage_sent`).all<{ code: string }>();
  return new Set(results.map(r => r.code));
}

/** بيحجز الكود قبل ما نبعت طلبه: false لو اتبعت (أو اتحجز) قبل كده. */
async function claimUsageCode(db: D1Database, code: string, itemId: string, type: string): Promise<boolean> {
  const r = await db.prepare(`INSERT INTO code_usage_sent (code, item_id, type, sent_at) VALUES (?, ?, ?, ?) ON CONFLICT(code) DO NOTHING RETURNING code`)
    .bind(code, itemId, type, new Date().toISOString()).all();
  return (r.results?.length ?? 0) > 0;
}

async function autoLog(db: D1Database, entries: AutoCodeLog[]) {
  if (!entries.length) return;
  const row = await db.prepare(`SELECT json FROM portal WHERE key = 'code_auto_log'`).first<{ json: string }>();
  const all = [...entries, ...(row ? (JSON.parse(row.json) as AutoCodeLog[]) : [])].slice(0, 500);
  await db.prepare(`INSERT INTO portal (key, json) VALUES ('code_auto_log', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(JSON.stringify(all)).run();
}

/**
 * بيطلب لوحده استخدام أكواد الأصناف دي من مصدرها (لحد max في المرة): GS1 للباركود، أو كود EGS بتاع المورد.
 * مفيش أكواد EGS جديدة بتتعمل لوحدها (دي من صفحة الأصناف بس).
 * صنف فشل طلبه ما بيتعادش قبل 24 ساعة (عشان ما نضربش المصلحة كل 10 دقايق).
 * force: من زرار البائع (شغال حتى لو الطلب الآلي مقفول في الإعدادات).
 */
async function autoRequestCodes(env: Env, items: CatalogItem[], max = 20, force = false): Promise<AutoCodeLog[]> {
  const db = env.DB;
  const settings = await getSettings(db);
  if ((!settings.autoRequestCodes && !force) || !etaConfigured(env) || !items.length) return [];
  const failedRecently = await recentFailures(db);
  // حالة الطلبات بتتقري مرة وبتتحفظ مرة في الآخر (مش مع كل صنف: وقت الـCPU محدود)
  const state = await codeState(db);
  const stateOf = await codeStates(db, settings, state);
  const logs: AutoCodeLog[] = [];
  const itemSaves: D1PreparedStatement[] = [];
  const usableNow: string[] = [];
  let dirty = false;
  const at = () => new Date().toISOString();
  try {
  for (const it of [...new Map(items.map(i => [i.id, i])).values()]) {
    if (logs.length >= max) break;
    if (failedRecently.has(it.id)) continue;
    const st = stateOf(it);
    if (st.state !== "request_gs1" && st.state !== "request_egs") continue;
    const type = st.type, what = type === "GS1" ? "الباركود" : "كود المورد";
    const log = (result: AutoCodeLog["result"], note: string) => logs.push({ at: at(), itemId: it.id, name: it.name, type, code: st.code, result, note });
    if (!(await claimUsageCode(db, st.code, it.id, type))) {
      // اتبعت من نداء تاني (الدورة والتايمر في نفس الوقت): بس نربط الصنف بالطلب
      if (!state.pending[it.id]) { state.pending[it.id] = st.code; dirty = true; }
      continue;
    }
    try {
      const res = await etaSend(env, "PUT", "/api/v1.0/codetypes/requests/codeusages", codeUsageBody([{ type, code: st.code }]));
      const err = etaError(res.body);
      if (res.status < 300 && !err) {
        state.pending[it.id] = st.code;
        delete state.rejected[it.id];
        state.requests = [{ requestId: "", itemCode: st.code, codeName: it.name, status: "Submitted", requestType: "Reuse", parentItemCode: "", parentName: "", created: at(), active: true },
          ...state.requests.filter(x => x.itemCode !== st.code)];
        dirty = true;
        log("sent", `طلب استخدام ${what}`);
      } else if (/already exist|duplicate|pending/i.test(err ?? res.body) && !/has (a )?usage/i.test(err ?? res.body)) {
        // فيه طلب لنفس الكود لسه مفتوح: بنستناه
        state.pending[it.id] = st.code;
        delete state.rejected[it.id];
        dirty = true;
        log("already", `فيه طلب لنفس ${what} مستني المصلحة`);
      } else if (/has (a )?usage|already/i.test(err ?? res.body)) {
        // المصلحة بتقول إن عندك استخدام على الكود ده فعلاً
        usableNow.push(st.code);
        if (it.itemType !== type || it.itemCode.trim() !== st.code) {
          const old = it.itemCode.trim() ? `${it.itemType.toUpperCase()}:${it.itemCode.trim()}` : "";
          const codes = [...new Set([...it.supplierCodes.split(",").map(x => x.trim()).filter(Boolean), ...(old ? [old] : [])])];
          itemSaves.push(saveItemStmt(db, { ...it, itemType: type, itemCode: st.code, supplierCodes: codes.filter(k => k !== `GS1:${st.code}`).join(",") }));
        }
        log("already", "مسجل استخدامه ليك بالفعل");
      } else {
        log("failed", err ?? `${res.status} ${res.body.slice(0, 200)}`);
        await db.prepare(`DELETE FROM code_usage_sent WHERE code = ?`).bind(st.code).run();
      }
    } catch (e) {
      // ما نعرفش الطلب وصل ولا لأ (انقطاع أو timeout): الحجز بيفضل، فما يتبعتش تاني لوحده
      log("failed", `${(e as Error).message} (مش متأكدين الطلب وصل: مش هيتبعت تاني لوحده)`);
    }
  }
  } finally {
    if (dirty) itemSaves.push(saveCodeState(db, state));
    if (itemSaves.length) await batchAll(db, itemSaves);
    await addUsable(db, usableNow);
    await autoLog(db, logs);
  }
  return logs;
}

/** الأصناف اللي طلبها فشل في آخر 24 ساعة (أو مستنية منك حاجة): ما نعيدش عليها لوحدنا. */
async function recentFailures(db: D1Database): Promise<Set<string>> {
  const row = await db.prepare(`SELECT json FROM portal WHERE key = 'code_auto_log'`).first<{ json: string }>();
  const dayAgo = Date.now() - 24 * 3600 * 1000;
  return new Set((row ? (JSON.parse(row.json) as AutoCodeLog[]) : []).filter(l => (l.result === "failed" || l.result === "needs_input") && Date.parse(l.at) > dayAgo).map(l => l.itemId));
}

/** الأصناف اللي محتاجة كود: اللي في إيصالات مستنية، واللي جت في فواتير شراء من يوم بداية المخزون. */
async function autoCodeCandidates(db: D1Database, settings: AppSettings): Promise<CatalogItem[]> {
  const [items, held, received] = await Promise.all([listItems(db), listHeld(db, ["waiting", "needs_action"]), listReceived(db)]);
  const ids = new Set(held.flatMap(h => h.lines.map(l => l.itemId)));
  const from = settings.stockStartDate;
  for (const inv of received.filter(i => isValidDoc(i) && i.hasLines && quantitySign(i) === 1 && (!from || cairoDate(i.dateTimeIssued) >= from)))
    for (const l of inv.lines.filter(isGoods)) { const it = findItem(items, l.itemType, l.itemCode); if (it) ids.add(it.id); }
  return items.filter(i => ids.has(i.id));
}

app.get("/codes/auto-log", async c => {
  const row = await c.env.DB.prepare(`SELECT json FROM portal WHERE key = 'code_auto_log'`).first<{ json: string }>();
  const day = c.req.query("day") ?? cairoDate(new Date());
  return c.json({ day, entries: (row ? (JSON.parse(row.json) as AutoCodeLog[]) : []).filter(l => cairoDate(l.at) === day) });
});

/**
 * دورة طلبات الاستخدام لكل الأصناف اللي عندك وكودها مش مسموح لك: GS1 للباركود أو EGS المورد.
 * كل نداء بيبعت لحد 10 طلبات؛ الصفحة بتنادي تاني لحد ما remaining يبقى صفر.
 */
app.post("/codes/request-all", async c => {
  const db = c.env.DB;
  if (!etaConfigured(c.env)) throw bad("حساب الـERP مش متظبط: حط ETA_CLIENT_ID و ETA_CLIENT_SECRET الأول");
  if (c.req.query("first")) await refreshCodeRequests(c.env);
  const items = await listItems(db);
  const entries = await autoRequestCodes(c.env, items, 10, true);
  // اللي فاضل: أصناف لسه محتاجة طلب (من غير اللي فشلت في آخر 24 ساعة)
  const [stateOf, failed] = await Promise.all([codeStates(db, await getSettings(db)), recentFailures(db)]);
  const left = (await listItems(db)).filter(i => !failed.has(i.id)).map(stateOf).filter(x => x.state === "request_gs1" || x.state === "request_egs");
  return c.json({ entries, remaining: left.length, remainingGs1: left.filter(x => x.type === "GS1").length, remainingEgs: left.filter(x => x.type === "EGS").length });
});

/** عدد الأصناف حسب حالة الكود (للدورة). */
app.get("/codes/summary", async c => {
  const db = c.env.DB;
  const [stateOf, items, failed] = await Promise.all([codeStates(db, await getSettings(db)), listItems(db), recentFailures(db)]);
  const n: Record<string, number> = { ok: 0, waiting: 0, rejected: 0, request_gs1: 0, request_egs: 0, none: 0, failedToday: 0 };
  for (const it of items) {
    const st = stateOf(it).state;
    n[st]++;
    if ((st === "request_gs1" || st === "request_egs") && failed.has(it.id)) n.failedToday++;
  }
  return c.json({ total: items.length, ...n });
});

app.post("/codes/auto-request", async c => {
  const db = c.env.DB;
  const settings = await getSettings(db);
  if (!settings.autoRequestCodes) throw bad("الطلب الآلي للأكواد مقفول في الإعدادات");
  await refreshCodeRequests(c.env);
  return c.json({ entries: await autoRequestCodes(c.env, await autoCodeCandidates(db, settings)) });
});

// ===================== المشتريات (الفواتير المستلمة) =====================

app.get("/received", async c => {
  const db = c.env.DB;
  const [received, items, receipts, settings] = await Promise.all([listReceived(db), listItems(db), receiptsInOrder(db), getSettings(db)]);
  const stock = computeStock(items, received, receipts, settings.stockStartDate).map(s => ({
    itemId: s.item?.id ?? null, key: s.key, name: s.name, received: s.received.toFixed(), sold: s.sold.toFixed(), remaining: s.remaining.toFixed(),
    problems: s.item ? itemProblems(s.item, "").length > 0 : false,
  }));
  const invoices = received.map(i => ({
    uuid: i.uuid, internalId: i.internalId, issuerName: i.issuerName || i.issuerId, dateTimeIssued: i.dateTimeIssued, total: i.total,
    status: i.status, kind: quantitySign(i), lines: i.hasLines ? i.lines.length : null, valid: isValidDoc(i),
  }));
  return c.json({ invoices, stock, lastSync: settings.lastReceivedSyncUtc, stockStartDate: settings.stockStartDate });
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
  const b = await c.req.json<{ receipts?: unknown; outside?: boolean }>();
  return c.json(await importReceipts(c.env.DB, chunk(b.receipts, 100, "الإيصالات"), !!b.outside));
});
app.post("/import/received", async c => {
  const b = await c.req.json<{ invoices?: unknown }>();
  return c.json(await importReceived(c.env.DB, chunk(b.invoices, 100, "الفواتير المستلمة")));
});

app.get("/practice", async c => {
  const db = c.env.DB;
  const day = c.req.query("day") ?? "";
  const [config, days] = await Promise.all([getPracticeConfig(db), practiceDays(db)]);
  const show = day || days[0]?.day || "";
  return c.json({ config, days, day: show, receipts: show ? await practiceOfDay(db, show) : [] });
});
app.put("/practice/config", async c => c.json(await savePracticeConfig(c.env.DB, await c.req.json())));
app.post("/practice/generate", async c => {
  let made: PracticeReceipt[];
  try { made = await generatePracticeNow(c.env.DB, await getPracticeConfig(c.env.DB), p => issueGenerated(c.env, p)); }
  finally { c.executionCtx.waitUntil(submitGenerated(c.env).catch(e => console.error("generated submit", e))); }
  return c.json({ made: made.length, day: made[0]?.day ?? null });
});
async function preprodProfile(db: D1Database): Promise<{ profile: PreprodProfile; raw: string | null }> {
  const [row, settings] = await Promise.all([db.prepare(`SELECT json FROM sync WHERE key = 'practice_preprod'`).first<{ json: string }>(), getSettings(db)]);
  const base = defaultPreprodProfile(settings);
  return { profile: row ? cleanPreprodProfile(JSON.parse(row.json) as Partial<PreprodProfile>, base) : base, raw: row?.json ?? null };
}
app.get("/practice/preprod", async c => {
  const { profile } = await preprodProfile(c.env.DB);
  return c.json({ profile, problems: preprodProblems(profile, await getSettings(c.env.DB)) });
});
app.put("/practice/preprod", async c => {
  const db = c.env.DB;
  const { profile: cur } = await preprodProfile(db);
  const profile = cleanPreprodProfile(await c.req.json<Partial<PreprodProfile>>(), cur);
  await db.prepare(`INSERT INTO sync (key, json) VALUES ('practice_preprod', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(JSON.stringify(profile)).run();
  return c.json({ profile, problems: preprodProblems(profile, await getSettings(db)) });
});

app.post("/practice/preprod/export", async c => {
  const db = c.env.DB;
  const day = c.req.query("day") ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw bad("حدد اليوم");
  const [{ profile, raw }, settings, all] = await Promise.all([preprodProfile(db), getSettings(db), practiceOfDay(db, day)]);
  const receipts = all.filter(r => !r.issued && !r.heldId);
  const problems = preprodProblems(profile, settings);
  if (problems.length) throw bad("كمّل بيانات البيئة التجريبية الأول: " + problems.join("، "));
  if (!receipts.length) throw bad("مفيش إيصالات تجريبية في اليوم ده");
  const todo = receipts.filter(r => !r.preprod);
  if (todo.length) {
    const items = new Map((await listItems(db)).map(i => [i.id, i]));
    // أرقام البيئة التجريبية اللي اتاخدت قبل كده: ما تتكررش
    const { results: used } = await db.prepare(`SELECT json_extract(json, '$.preprod.number') AS n FROM practice_receipts WHERE json_extract(json, '$.preprod.number') IS NOT NULL`).all<{ n: string }>();
    const { built, profile: next } = await buildPreprod(profile, todo, items, new Date(), new Set(used.map(u => u.n)));
    // العدّاد بيتحجز الأول: لو تنزيلين في نفس الوقت، التاني بيرفض بدل ما الأرقام تتكرر
    const claim = raw === null
      ? await db.prepare(`INSERT INTO sync (key, json) VALUES ('practice_preprod', ?) ON CONFLICT(key) DO NOTHING`).bind(JSON.stringify(next)).run()
      : await db.prepare(`UPDATE sync SET json = ? WHERE key = 'practice_preprod' AND json = ?`).bind(JSON.stringify(next), raw).run();
    if (!claim.meta.changes) throw bad("فيه تنزيل تاني شغال: جرّب تاني", 409);
    const docs = new Map(built.map(b => [b.id, b.doc]));
    await batchAll(db, todo.map(r => db.prepare(`UPDATE practice_receipts SET json = ? WHERE id = ?`).bind(JSON.stringify({ ...r, preprod: docs.get(r.id) }), r.id)));
    for (const r of todo) r.preprod = docs.get(r.id);
  }
  return c.body(preprodFile(receipts.map(r => r.preprod!)), 200, { "content-type": "application/json; charset=utf-8" });
});

app.delete("/practice/:id", async c => {
  await c.env.DB.prepare(`DELETE FROM practice_receipts WHERE id = ?`).bind(c.req.param("id")).run();
  return c.json({ ok: true });
});
app.delete("/practice", async c => {
  const day = c.req.query("day");
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw bad("حدد اليوم");
  const r = await c.env.DB.prepare(`DELETE FROM practice_receipts WHERE day = ?`).bind(day).run();
  return c.json({ deleted: r.meta.changes });
});

export { EtaNotifications } from "./callback";

export default {
  fetch: app.fetch,
  // كل 10 دقايق: الإيصالات المستنية أكواد، طلبات الأكواد، الإرسال الآلي للمصلحة، ومتابعة الحالة (periodic)
  async scheduled(_e: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(periodic(env).then(r => console.log("periodic", JSON.stringify(r))).catch(e => console.error("periodic", e)));
    
    ctx.waitUntil(ensureSchema(env.DB).then(() => dailyPractice(env.DB, p => issueGenerated(env, p))).then(r => r && console.log("practice", JSON.stringify(r))).finally(() => submitGenerated(env)).catch(e => console.error("practice", e)));
  },
} satisfies ExportedHandler<Env>;
