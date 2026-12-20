// الـAPI الرسمي بتاع المصلحة بحساب ERP (client ID و client secret)، من غير متصفح.
// Login as Taxpayer System: https://sdk.invoicing.eta.gov.eg/api/01-login-as-taxpayer-system/
//   POST {id}/connect/token، Authorization: Basic base64(clientId:clientSecret)، grant_type=client_credentials، scope=InvoicingAPI
//   التوكن صالح ساعة. بنحتفظ بيه في الذاكرة وفي D1 ونجدده قبل ما يخلص بـ5 دقايق.
// الـclient ID والـsecret بيتحطوا Worker secrets (ETA_CLIENT_ID و ETA_CLIENT_SECRET) وما بيتكتبوش في الكود.

export const ETA_ID_URL = "https://id.eta.gov.eg";
export const ETA_API_URL = "https://api.invoicing.eta.gov.eg";

export interface EtaEnv {
  DB: D1Database;
  ETA_CLIENT_ID?: string;
  ETA_CLIENT_SECRET?: string;
  /** اختياري: عشان التجربة على pre-production (https://id.preprod.eta.gov.eg / https://api.preprod.invoicing.eta.gov.eg). */
  ETA_ID_URL?: string;
  ETA_API_URL?: string;
}

export class EtaNotConfigured extends Error {
  constructor() { super("بيانات حساب الـERP مش متظبطة: حط ETA_CLIENT_ID و ETA_CLIENT_SECRET كـWorker secrets."); }
}
export class EtaAuthFailed extends Error {}

interface Token { token: string; expiresAt: number; clientId: string }
let memo: Token | null = null;

const idUrl = (env: EtaEnv) => (env.ETA_ID_URL || ETA_ID_URL).replace(/\/+$/, "");
export const apiUrl = (env: EtaEnv) => (env.ETA_API_URL || ETA_API_URL).replace(/\/+$/, "");
export const etaConfigured = (env: EtaEnv) => !!(env.ETA_CLIENT_ID?.trim() && env.ETA_CLIENT_SECRET?.trim());

async function cached(env: EtaEnv): Promise<Token | null> {
  const id = env.ETA_CLIENT_ID!.trim();
  const fresh = (t: Token | null) => (t && t.clientId === id && t.expiresAt - Date.now() > 300_000 ? t : null);
  if (fresh(memo)) return memo;
  const row = await env.DB.prepare(`SELECT json FROM portal WHERE key = 'eta_token'`).first<{ json: string }>().catch(() => null);
  const t = row ? (JSON.parse(row.json) as Token) : null;
  if (fresh(t)) { memo = t; return t; }
  return null;
}

/** توكن صالح (من الكاش، أو جديد من id.eta.gov.eg). */
export async function etaToken(env: EtaEnv, force = false): Promise<string> {
  if (!etaConfigured(env)) throw new EtaNotConfigured();
  if (!force) { const t = await cached(env); if (t) return t.token; }
  const id = env.ETA_CLIENT_ID!.trim(), secret = env.ETA_CLIENT_SECRET!.trim();
  const r = await fetch(`${idUrl(env)}/connect/token`, {
    method: "POST",
    headers: { authorization: "Basic " + btoa(`${id}:${secret}`), "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: "grant_type=client_credentials&scope=InvoicingAPI",
  });
  const text = await r.text();
  let body: { access_token?: string; expires_in?: number; error?: string; error_description?: string } = {};
  try { body = JSON.parse(text); } catch { /* مش JSON (مثلاً صفحة جدار حماية) */ }
  if (!r.ok || !body.access_token) {
    const why = body.error === "invalid_client" ? "الـclient ID أو الـsecret غلط، أو حساب الـERP متوقف/منتهي"
      : body.error ? `${body.error}${body.error_description ? ` (${body.error_description})` : ""}`
        : `رد بـ${r.status}${text ? `: ${text.slice(0, 160)}` : ""}`;
    throw new EtaAuthFailed(`المصلحة رفضت تسجيل دخول الـERP: ${why}`);
  }
  const t: Token = { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000, clientId: id };
  memo = t;
  await env.DB.prepare(`INSERT INTO portal (key, json) VALUES ('eta_token', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`)
    .bind(JSON.stringify(t)).run().catch(() => {});
  return t.token;
}

/**
 * GET على الـAPI بالتوكن. لو رد 401 بيجدد التوكن ويعيد مرة. لو 429 (أكتر من المسموح) بيستنى ويعيد لحد 3 مرات.
 * بيرجع الحالة والنص؛ اللي بينادي بيقرر يعمل إيه مع 403/404.
 */
export async function etaGet(env: EtaEnv, path: string): Promise<{ status: number; body: string }> {
  return etaSend(env, "GET", path);
}

/**
 * POST بـJSON (زي طلب كود EGS). نفس التجديد مع 401 والاستنى مع 429 (الاتنين معناهم إن الطلب ما اتنفذش).
 * بيرجع النص كامل عشان الغلطات اللي بتيجي بـ200.
 */
export async function etaPost(env: EtaEnv, path: string, body: unknown): Promise<{ status: number; body: string }> {
  return etaSend(env, "POST", path, body);
}

/** طلب بأي method (PUT لطلب استخدام كود). */
export async function etaSend(env: EtaEnv, method: "GET" | "POST" | "PUT", path: string, json?: unknown): Promise<{ status: number; body: string }> {
  let token = await etaToken(env);
  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json", "accept-language": "ar" };
    if (json !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(`${apiUrl(env)}${path}`, { method, headers, body: json === undefined ? undefined : JSON.stringify(json) });
    if (r.status === 401 && attempt === 0) { token = await etaToken(env, true); continue; }
    // 429 معناه الطلب اترفض قبل ما يتنفذ (حد الطلبات)، فإعادته آمنة حتى للـPOST
    if (r.status === 429 && attempt < 3) {
      const wait = Math.min(Number(r.headers.get("retry-after")) || 3, 10);
      await new Promise(res => setTimeout(res, wait * 1000));
      continue;
    }
    return { status: r.status, body: r.ok || method !== "GET" ? await r.text() : (await r.text()).slice(0, 500) };
  }
}

/** للاختبار: ينسى التوكن اللي في الذاكرة. */
export function resetEtaTokenCache() { memo = null; }
