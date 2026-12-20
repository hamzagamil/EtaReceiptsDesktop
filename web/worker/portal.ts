// البوابة في متصفح Cloudflare Browser Run. التطبيق بيعرض صورة الصفحة والخانات والزراير اللي ظاهرة فيها،
// وانت بتملا وتختار، والـWorker بيعمل نفس الحاجة في الصفحة الحقيقية. كده الدخول والـcaptcha والكود
// وأي خطوة زيادة بتعدي من غير ما نخمّن شكل صفحة الدخول.
// الباسورد بيتكتب في صفحة البوابة بس، وما بيتحفظش في أي مكان.
import { acquire, connect, type Browser, type Page } from "@cloudflare/playwright";

/** بوابة المستندات بتكلم الـAPI ده؛ لو ما شفناش الطلب نفسه بنستخدمه. */
export const DEFAULT_API_BASE = "https://api-portal.invoicing.eta.gov.eg";
const KEEP_ALIVE_MS = 600_000;

export interface PortalField { ref: string; kind: string; label: string; value: string; }
export interface PortalAction { ref: string; text: string; }
export interface PortalView {
  url: string;
  title: string;
  screenshot: string; // data:image/jpeg;base64,…
  fields: PortalField[];
  actions: PortalAction[];
  loggedIn: boolean;
  message: string;
}

export interface PortalAuth { authorization: string; apiBase: string; capturedAt: string; }
export interface PortalSession { sessionId: string; startedAt: string; }

// ---------- تخزين الجلسة والصلاحية في D1 ----------

async function getKey<T>(db: D1Database, key: string): Promise<T | null> {
  const r = await db.prepare(`SELECT json FROM portal WHERE key = ?`).bind(key).first<{ json: string }>();
  return r ? (JSON.parse(r.json) as T) : null;
}
const putKey = (db: D1Database, key: string, v: unknown) =>
  db.prepare(`INSERT INTO portal (key, json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`).bind(key, JSON.stringify(v)).run();
const delKey = (db: D1Database, key: string) => db.prepare(`DELETE FROM portal WHERE key = ?`).bind(key).run();

export const getAuth = (db: D1Database) => getKey<PortalAuth>(db, "auth");
export const getSession = (db: D1Database) => getKey<PortalSession>(db, "session");

// ---------- المتصفح ----------

/** بيتوصل بالجلسة المفتوحة، أو بيفتح واحدة جديدة. الصفحة بتبقى في الـcontext الافتراضي عشان تفضل موجودة بعد ما نفصل. */
async function attach(env: Env, fresh: boolean): Promise<{ browser: Browser; page: Page; session: PortalSession }> {
  let session = fresh ? null : await getSession(env.DB);
  if (!fresh && !session) throw new SessionGone();
  if (session) {
    try {
      const browser = await connectTo(env, session.sessionId);
      const ctx = browser.contexts()[0];
      const page = ctx?.pages().at(-1);
      if (ctx && page) return { browser, page, session };
      await closeBrowser(browser);
    } catch { /* الجلسة خلصت (عدّى عليها 10 دقايق من غير شغل) */ }
    if (!fresh) { await delKey(env.DB, "session"); throw new SessionGone(); }
  }
  const { sessionId } = await acquire(env.BROWSER, { keep_alive: KEEP_ALIVE_MS });
  session = { sessionId, startedAt: new Date().toISOString() };
  await putKey(env.DB, "session", session);
  const browser = await connectTo(env, sessionId);
  const ctx = browser.contexts()[0];
  if (!ctx) throw new Error("المتصفح فتح من غير context");
  const page = ctx.pages()[0] ?? await ctx.newPage();
  return { browser, page, session };
}

export class SessionGone extends Error {
  constructor() { super("متصفح البوابة اتقفل (بيقفل لوحده بعد 10 دقايق من غير شغل). افتح البوابة تاني."); }
}

/**
 * بيتوصل بجلسة بـpersistent: كده Playwright بيدّينا الـcontext الافتراضي بتاع المتصفح، وصفحاته
 * بتفضل مفتوحة بعد ما نفصل (من غيره الجلسة الجديدة بتبقى من غير context خالص).
 */
function connectTo(env: Env, sessionId: string): Promise<Browser> {
  return connect(env.BROWSER, { sessionId, persistent: true } as unknown as { sessionId: string });
}

/** بيفصل من غير ما يقفل الجلسة (المتصفح والصفحة بيفضلوا مفتوحين لحد keep_alive). */
async function detach(browser: Browser) { try { await browser.close(); } catch { /* اتفصل خلاص */ } }

async function closeBrowser(browser: Browser) {
  try { const cdp = await browser.newBrowserCDPSession(); await cdp.send("Browser.close"); } catch { /* مقفول */ }
  await detach(browser);
}

/** بيسمع لطلبات الـAPI اللي البوابة بتعملها عشان ياخد الصلاحية (Bearer) وعنوان الـAPI. */
function watchAuth(page: Page): { get: () => { authorization: string; apiBase: string } | null; stop: () => void } {
  let found: { authorization: string; apiBase: string } | null = null;
  const onRequest = (req: { url(): string; headers(): Record<string, string> }) => {
    try {
      const u = new URL(req.url());
      if (!u.hostname.endsWith("eta.gov.eg") || !u.pathname.includes("/api/")) return;
      const a = req.headers()["authorization"];
      if (a && /^Bearer\s+\S+/i.test(a)) found = { authorization: a, apiBase: `${u.protocol}//${u.host}` };
    } catch { /* عنوان غريب */ }
  };
  page.on("request", onRequest);
  return { get: () => found, stop: () => page.off("request", onRequest) };
}

/** بيشغّل كود JavaScript جوه صفحة البوابة (نص، عشان الـWorker ما عندوش أنواع DOM). */
function inPage<T>(page: Page, fnSource: string, arg?: unknown): Promise<T> {
  return page.evaluate(`(${fnSource})(${JSON.stringify(arg ?? null)})`) as Promise<T>;
}

/** البوابة بتحفظ الدخول في sessionStorage/localStorage (oidc). بندوّر على access_token هناك. */
const TOKEN_FROM_STORAGE = `() => {
  const scan = s => {
    for (let i = 0; i < s.length; i++) {
      const v = s.getItem(s.key(i)) || "";
      if (!v.includes("access_token")) continue;
      try { const o = JSON.parse(v); if (typeof o.access_token === "string" && (!o.expires_at || o.expires_at * 1000 > Date.now())) return o.access_token; }
      catch (e) {}
    }
    return null;
  };
  return scan(sessionStorage) || scan(localStorage);
}`;

async function tokenFromStorage(page: Page): Promise<string | null> {
  try { return await inPage<string | null>(page, TOKEN_FROM_STORAGE); } catch { return null; }
}

/** بيعلّم الخانات والزراير الظاهرة بأرقام (data-eta-ref) ويرجع وصفها. */
const DESCRIBE = `() => {
  const visible = e => {
    const r = e.getBoundingClientRect();
    const st = getComputedStyle(e);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const clean = s => (s || "").replace(/\\s+/g, " ").trim().slice(0, 80);
  const labelOf = e => {
    const byFor = e.id ? document.querySelector('label[for="' + CSS.escape(e.id) + '"]') : null;
    return clean(byFor && byFor.textContent) || clean(e.getAttribute("aria-label")) || clean(e.getAttribute("placeholder"))
      || clean(e.closest("label") && e.closest("label").textContent) || clean(e.getAttribute("name")) || clean(e.id) || e.tagName.toLowerCase();
  };
  document.querySelectorAll("[data-eta-ref]").forEach(e => e.removeAttribute("data-eta-ref"));
  const fields = [];
  let f = 0;
  for (const el of document.querySelectorAll("input, textarea, select")) {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    if (["hidden", "submit", "button", "image", "reset", "file"].includes(type) || el.disabled || !visible(el)) continue;
    const ref = "f" + (++f);
    el.setAttribute("data-eta-ref", ref);
    const kind = el.tagName === "SELECT" ? "select" : type === "password" ? "password" : (type === "checkbox" || type === "radio") ? type : "text";
    fields.push({ ref, kind, label: labelOf(el), value: kind === "password" ? "" : (kind === "checkbox" || kind === "radio") ? String(el.checked) : (el.value || "") });
  }
  const actions = [];
  let a = 0;
  for (const el of document.querySelectorAll("button, a[href], input[type=submit], input[type=button], [role=button], [role=menuitem], [role=tab]")) {
    if (!visible(el) || el.disabled) continue;
    const text = clean(el.innerText) || clean(el.value) || clean(el.getAttribute("aria-label")) || clean(el.getAttribute("title"));
    if (!text) continue;
    const ref = "a" + (++a);
    el.setAttribute("data-eta-ref", ref);
    actions.push({ ref, text });
    if (actions.length >= 60) break;
  }
  return { fields, actions };
}`;

function describe(page: Page): Promise<{ fields: PortalField[]; actions: PortalAction[] }> {
  return inPage(page, DESCRIBE);
}

async function settle(page: Page, ms = 15_000) {
  try { await page.waitForLoadState("networkidle", { timeout: ms }); } catch { /* صفحات SPA ما بتهداش */ }
}

async function viewOf(env: Env, page: Page, watcher: ReturnType<typeof watchAuth>, message = ""): Promise<PortalView> {
  // لو لسه ما شفناش طلب API، نستنى ثانيتين كمان (البوابة بتحمّل بياناتها بعد الدخول)
  if (!watcher.get()) await page.waitForTimeout(2000).catch(() => {});
  let seen = watcher.get();
  if (!seen) {
    const t = await tokenFromStorage(page);
    if (t) seen = { authorization: `Bearer ${t}`, apiBase: (await getAuth(env.DB))?.apiBase ?? DEFAULT_API_BASE };
  }
  if (seen) await putKey(env.DB, "auth", { ...seen, capturedAt: new Date().toISOString() } satisfies PortalAuth);
  const { fields, actions } = await describe(page).catch(() => ({ fields: [], actions: [] }));
  const shot = await page.screenshot({ type: "jpeg", quality: 60, fullPage: false });
  return {
    url: page.url(), title: await page.title().catch(() => ""), screenshot: "data:image/jpeg;base64," + toBase64(shot),
    fields, actions, loggedIn: !!seen && !fields.some(f => f.kind === "password"), message,
  };
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** بيفتح البوابة في متصفح جديد ويرجع شكل الصفحة. */
export async function openPortal(env: Env, portalUrl: string): Promise<PortalView> {
  if (!/^https:\/\/[^/]*eta\.gov\.eg(\/|$)/i.test(portalUrl)) throw new Error("عنوان البوابة لازم يكون على eta.gov.eg ويبدأ بـhttps://");
  const old = await getSession(env.DB);
  if (old) { try { await closeBrowser(await connectTo(env, old.sessionId)); } catch { /* خلصت */ } }
  const { browser, page } = await attach(env, true);
  const watcher = watchAuth(page);
  try {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(portalUrl, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await settle(page);
    return await viewOf(env, page, watcher);
  } finally { watcher.stop(); await detach(browser); }
}

/** بيملا الخانات اللي اتبعتت ويدوس على الزرار المختار (لو فيه)، ويرجع شكل الصفحة بعدها. */
export async function act(env: Env, input: { fields?: Record<string, string>; action?: string | null; goto?: string | null }): Promise<PortalView> {
  const session = await getSession(env.DB);
  if (!session) throw new Error("افتح البوابة الأول.");
  const { browser, page } = await attach(env, false);
  const watcher = watchAuth(page);
  try {
    for (const [ref, value] of Object.entries(input.fields ?? {})) {
      if (!/^f\d+$/.test(ref)) continue;
      const el = page.locator(`[data-eta-ref="${ref}"]`);
      if ((await el.count()) === 0) continue;
      const tag = String(await el.evaluate("e => e.tagName + ':' + (e.type || '')"));
      if (tag.startsWith("SELECT")) await el.selectOption(value);
      else if (/:(checkbox|radio)$/i.test(tag)) await el.setChecked(value === "true");
      else await el.fill(value);
    }
    if (input.action && /^a\d+$/.test(input.action)) {
      const el = page.locator(`[data-eta-ref="${input.action}"]`);
      if ((await el.count()) === 0) return await viewOf(env, page, watcher, "الزرار ده اختفى من الصفحة. اختار تاني.");
      await el.first().click({ timeout: 10_000 });
      await settle(page);
    } else if (input.goto) {
      if (!/^https:\/\/[^/]*eta\.gov\.eg(\/|$)/i.test(input.goto)) throw new Error("مسموح بس بعناوين eta.gov.eg");
      await page.goto(input.goto, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await settle(page);
    }
    // لو الدوسة فتحت تاب جديد، نكمّل عليه
    const pages = page.context().pages();
    const current = pages.at(-1) ?? page;
    return await viewOf(env, current, watcher);
  } finally { watcher.stop(); await detach(browser); }
}

export async function closePortal(env: Env): Promise<void> {
  const s = await getSession(env.DB);
  if (s) { try { await closeBrowser(await connectTo(env, s.sessionId)); } catch { /* خلصت */ } }
  await delKey(env.DB, "session");
}

export async function forgetAuth(env: Env) { await delKey(env.DB, "auth"); }

/**
 * GET على الـAPI بتاع البوابة بالصلاحية اللي اتسجلت: الأول من الـWorker مباشرة، ولو البوابة رفضته
 * (401/403 أو اتقطع)، من جوه المتصفح المفتوح (نفس الكوكيز والمصدر بتوع البوابة).
 */
export async function portalGet(env: Env, url: string): Promise<{ status: number; body: string; via: "worker" | "browser" }> {
  const auth = await getAuth(env.DB);
  if (!auth) throw new Error("سجّل دخول البوابة الأول.");
  const headers = {
    authorization: auth.authorization, accept: "application/json", "accept-language": "ar",
    origin: "https://invoicing.eta.gov.eg", referer: "https://invoicing.eta.gov.eg/",
  };
  let direct: { status: number; body: string } | null = null;
  try {
    const r = await fetch(url, { headers });
    direct = { status: r.status, body: r.ok ? await r.text() : "" };
    if (r.status !== 401 && r.status !== 403) return { ...direct, via: "worker" };
  } catch { /* الشبكة رفضت */ }

  const session = await getSession(env.DB);
  if (!session) return { ...(direct ?? { status: 0, body: "" }), via: "worker" };
  let browser: Browser | null = null;
  try {
    const att = await attach(env, false);
    browser = att.browser;
    const res = await inPage<{ status: number; body: string }>(att.page, `async ([u, a]) => {
      const r = await fetch(u, { headers: { authorization: a, accept: "application/json", "accept-language": "ar" }, credentials: "include" });
      return { status: r.status, body: r.ok ? await r.text() : "" };
    }`, [url, auth.authorization]);
    return { ...res, via: "browser" };
  } catch {
    return { ...(direct ?? { status: 0, body: "" }), via: "worker" };
  } finally { if (browser) await detach(browser); }
}
