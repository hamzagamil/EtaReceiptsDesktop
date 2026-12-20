// جلب الفواتير المستلمة على خطوات صغيرة: كل نداء لـstep بيعمل حاجة واحدة (صفحة بحث، أو كام مستند)
// وبيحفظ مكانه في D1. الصفحة بتنادي step لحد ما يخلص، فمفيش طلب طويل يقطع، ولو وقف بيكمّل.
// نفس ترتيب تطبيق الديسكتوب: Search documents الرسمي (30 يوم، كل الصفحات، طلب كل ثانيتين)،
// ولو رجّع صفر أو فشل: قايمة Recent بتاعة البوابة (آخر 30 يوم بس). وبعدها سطور كل فاتورة جديدة.
import { fillFromDocument, mergeIntoCatalog, mergeSummaries, parseSearch, searchWindows, type ReceivedInvoice } from "../src/core/portal";
import { getAuth, portalGet } from "./portal";
import {
  batchAll, countReceivedNeedingLines, getReceivedByIds, getSettings, listItems, listReceived, receivedNeedingLines,
  saveItemStmt, saveReceivedStmt, saveSettingsStmt,
} from "./db";

export interface SyncJob {
  phase: "search" | "recent" | "lines" | "done" | "failed";
  from: string;
  to: string;
  windows: { from: string; to: string }[];
  window: number;
  continuationToken: string;
  page: number;
  found: number;
  added: number;
  statusChanged: number;
  linesDone: number;
  linesFailed: number;
  linesTotal: number;
  itemsAdded: number;
  itemsUpdated: number;
  lastSearchAt: number;
  message: string;
  errors: string[];
  /** مستندات فشلت في الجلب ده: ما نلفّش عليها تاني فيه، وبتتجرب تاني في الجلب الجاي. */
  failedUuids: string[];
  startedAt: string;
  finishedAt: string;
}

const LINES_PER_STEP = 5;

export async function getJob(db: D1Database): Promise<SyncJob | null> {
  const r = await db.prepare(`SELECT json FROM sync WHERE key = 'received'`).first<{ json: string }>();
  return r ? (JSON.parse(r.json) as SyncJob) : null;
}

const saveJob = (db: D1Database, j: SyncJob) =>
  db.prepare(`INSERT INTO sync (key, json) VALUES ('received', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(JSON.stringify(j));

export async function startJob(env: Env, fromDate: string): Promise<SyncJob> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) throw new Error("اكتب التاريخ بالشكل 2026-01-31.");
  if (!(await getAuth(env.DB))) throw new Error("سجّل دخول البوابة الأول.");
  // من أول اليوم بتوقيت القاهرة (UTC+2)
  const from = new Date(`${fromDate}T00:00:00+02:00`);
  const to = new Date();
  if (!(from < to)) throw new Error("التاريخ لازم يكون قبل النهارده.");
  const job: SyncJob = {
    phase: "search", from: from.toISOString(), to: to.toISOString(),
    windows: searchWindows(from, to).map(w => ({ from: w.from.toISOString(), to: w.to.toISOString() })),
    window: 0, continuationToken: "", page: 1, found: 0, added: 0, statusChanged: 0,
    linesDone: 0, linesFailed: 0, linesTotal: 0, itemsAdded: 0, itemsUpdated: 0, lastSearchAt: 0,
    message: "بدأ الجلب…", errors: [], failedUuids: [], startedAt: new Date().toISOString(), finishedAt: "",
  };
  await saveJob(env.DB, job).run();
  return job;
}

const D = (iso: string) => iso.replace(/\.\d{3}Z$/, "");

/** البوابة بتسمح بطلب بحث واحد كل ثانيتين. */
async function throttle(job: SyncJob) {
  const wait = job.lastSearchAt + 2200 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  job.lastSearchAt = Date.now();
}

/** بيحفظ الملخصات: الجديد بيتضاف، والموجود حالته بتتحدث (السطور اللي اتجابت قبل كده بتفضل). */
async function storeSummaries(db: D1Database, job: SyncJob, items: ReceivedInvoice[], ownRin: string) {
  const mine = items.filter(i => !ownRin || i.issuerId !== ownRin);
  const existing = await getReceivedByIds(db, mine.map(i => i.uuid));
  const stored = [...existing.values()];
  const { added, statusChanged } = mergeSummaries(stored, mine);
  job.found += mine.length; job.added += added; job.statusChanged += statusChanged;
  await batchAll(db, stored.map(s => saveReceivedStmt(db, s)));
}

/** خطوة واحدة. بترجع الشغلانة بعد الخطوة. */
export async function stepJob(env: Env): Promise<SyncJob> {
  const db = env.DB;
  const job = await getJob(db);
  if (!job || job.phase === "done" || job.phase === "failed") throw new Error("مفيش جلب شغال. ابدأ جلب جديد.");
  const auth = await getAuth(db);
  if (!auth) { job.phase = "failed"; job.message = "صلاحية البوابة مش موجودة. سجّل دخول تاني وابدأ من جديد."; await saveJob(db, job).run(); return job; }
  const settings = await getSettings(db);

  try {
    if (job.phase === "search") {
      const w = job.windows[job.window];
      await throttle(job);
      const url = `${auth.apiBase}/api/v1.0/documents/search?submissionDateFrom=${D(w.from)}&submissionDateTo=${D(w.to)}` +
        `&direction=Received&pageSize=100&continuationToken=${encodeURIComponent(job.continuationToken)}`;
      const r = await portalGet(env, url);
      if (r.status === 401 || r.status === 403) throw new Error("البوابة رفضت الصلاحية (انتهت الجلسة). سجّل دخول تاني وكمّل.");
      if (r.status !== 200) {
        job.errors.push(`search رد بـ${r.status}`);
        job.phase = "recent"; job.page = 1;
        job.message = `البحث الرسمي رد بـ${r.status}، هجرب قايمة البوابة (آخر 30 يوم).`;
      } else {
        const { items, continuationToken } = parseSearch(r.body);
        await storeSummaries(db, job, items, settings.rin);
        job.message = `الفترة ${job.window + 1} من ${job.windows.length} (${w.from.slice(0, 10)} لـ${w.to.slice(0, 10)})، صفحة ${job.page}: لقيت ${job.found} مستند (${job.added} جديد)`;
        if (items.length > 0 && continuationToken) { job.continuationToken = continuationToken; job.page++; }
        else if (job.window + 1 < job.windows.length) { job.window++; job.continuationToken = ""; job.page = 1; }
        else if (job.found === 0) { job.phase = "recent"; job.page = 1; job.message = "البحث الرسمي رجّع صفر، هجرب قايمة البوابة (آخر 30 يوم)."; }
        else job.phase = "lines";
      }
    } else if (job.phase === "recent") {
      await throttle(job);
      const r = await portalGet(env, `${auth.apiBase}/api/v1/documents/recent?PageSize=100&PageNo=${job.page}&InvoiceDirection=received`);
      if (r.status === 401 || r.status === 403) throw new Error("البوابة رفضت الصلاحية (انتهت الجلسة). سجّل دخول تاني وكمّل.");
      if (r.status !== 200) {
        job.errors.push(`recent رد بـ${r.status}`);
        job.phase = "lines";
      } else {
        const { items, totalPages } = parseSearch(r.body);
        const before = job.found;
        await storeSummaries(db, job, items, settings.rin);
        job.message = `(قايمة البوابة) صفحة ${job.page}: لقيت ${job.found} مستند`;
        if (items.length === 0 || job.found === before || (totalPages !== null && job.page >= totalPages) || (totalPages === null && items.length < 100)) job.phase = "lines";
        else job.page++;
      }
    }

    if (job.phase === "lines") {
      job.failedUuids ??= [];
      const batch = (await receivedNeedingLines(db, LINES_PER_STEP + job.failedUuids.length))
        .filter(i => !job.failedUuids.includes(i.uuid)).slice(0, LINES_PER_STEP);
      if (job.linesTotal === 0) job.linesTotal = await countReceivedNeedingLines(db);
      if (batch.length > 0) {
        for (const inv of batch) {
          try {
            let ok = false; let last = "";
            for (const path of ["raw", "details"]) {
              const r = await portalGet(env, `${auth.apiBase}/api/v1.0/documents/${encodeURIComponent(inv.uuid)}/${path}`);
              if (r.status !== 200) { last = `${path} رد بـ${r.status}`; continue; }
              try { fillFromDocument(inv, r.body); ok = true; break; } catch (e) { last = `${path}: ${(e as Error).message}: ${r.body.slice(0, 200)}`; }
            }
            if (!ok) throw new Error(last);
            inv.fetchedAtUtc = new Date().toISOString();
            job.linesDone++;
          } catch (e) {
            job.failedUuids.push(inv.uuid);
            job.linesFailed++;
            if (job.errors.length < 20) job.errors.push(`${inv.internalId || inv.uuid}: ${(e as Error).message}`);
          }
        }
        await batchAll(db, batch.map(i => saveReceivedStmt(db, i)));
        job.message = `بجيب أصناف الفواتير: ${job.linesDone + job.linesFailed} من ${job.linesTotal}`;
      } else {
        const [items, received] = await Promise.all([listItems(db), listReceived(db)]);
        const { added, updated } = mergeIntoCatalog(items, received);
        job.itemsAdded = added.length; job.itemsUpdated = updated.length;
        const stmts = [...added, ...updated].map(i => saveItemStmt(db, i));
        if (job.found > 0) stmts.push(saveSettingsStmt(db, { ...settings, lastReceivedSyncUtc: new Date().toISOString().replace(/\.\d{3}Z$/, "Z") }));
        await batchAll(db, stmts);
        job.phase = "done"; job.finishedAt = new Date().toISOString();
        job.message = `خلص: ${job.found} مستند مستلم (${job.added} جديد${job.statusChanged ? `، ${job.statusChanged} حالته اتغيرت` : ""}). ` +
          `اتجابت أصناف ${job.linesDone} فاتورة${job.linesFailed ? ` و${job.linesFailed} ما اتجابتش` : ""}. ` +
          `اتضاف ${added.length} صنف جديد واتحدث آخر سعر شراء لـ${updated.length} صنف.` +
          (added.length ? " الأصناف الجديدة من غير سعر بيع ولا ضريبة، فكمّلها من تبويب الأصناف قبل ما تبيعها." : "");
      }
    }
  } catch (e) {
    job.phase = "failed";
    job.message = (e as Error).message;
  }
  await saveJob(db, job).run();
  return job;
}

export async function cancelJob(db: D1Database): Promise<SyncJob | null> {
  const job = await getJob(db);
  if (!job || job.phase === "done" || job.phase === "failed") return job;
  job.phase = "failed"; job.message = "اتلغى. اللي اتجاب اتحفظ.";
  await saveJob(db, job).run();
  return job;
}
