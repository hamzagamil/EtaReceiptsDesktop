// رفع الإيصالات بالـAPI كـنقطة بيع (POS): Authenticate POS
//   https://sdk.invoicing.eta.gov.eg/ereceiptapi/01-authenticate-pos/
//   POST {id}/connect/token، فورم grant_type=client_credentials و client_id و client_secret،
//   وهيدرز posserial (سيريال الجهاز اللي في الإيصالات) و pososversion و posmodelframework و presharedkey.
// البيانات Worker secrets بس (الـrepo Public): ETA_POS_CLIENT_ID و ETA_POS_CLIENT_SECRET و ETA_POS_PRESHARED_KEY،
// واختياري ETA_POS_OS_VERSION و ETA_POS_MODEL_FRAMEWORK. من غيرهم بنستخدم حساب الـERP (posCredentials).
// السيريال من الإعدادات (نفس اللي في الإيصالات).
import { apiUrl, EtaAuthFailed, type EtaEnv } from "./eta-api";

export interface PosEnv extends EtaEnv {
  ETA_POS_CLIENT_ID?: string;
  ETA_POS_CLIENT_SECRET?: string;
  ETA_POS_PRESHARED_KEY?: string;
  ETA_POS_OS_VERSION?: string;
  ETA_POS_MODEL_FRAMEWORK?: string;
}

export class PosNotConfigured extends Error {
  constructor() { super("مفيش بيانات دخول للمصلحة: حط حساب الـERP (ETA_CLIENT_ID و ETA_CLIENT_SECRET)، أو بيانات نقطة البيع (ETA_POS_CLIENT_ID و ETA_POS_CLIENT_SECRET)، كـWorker secrets."); }
}

/**
 * بيانات الدخول: بتوع نقطة البيع لو متحطين، وإلا حساب الـERP نفسه (ETA_CLIENT_ID و ETA_CLIENT_SECRET).
 * توثيق المصلحة ما بيقولش صراحة مين ينفع يبعت إيصالات: صفحة Authenticate POS بتقول "taxpayer system"
 * وأسئلة الإيصال بتتكلم عن "ERP or POS device" وعن "If submitted by a POS"، فبنجرب الـERP بهيدرز الجهاز.
 */
export function posCredentials(env: PosEnv): { id: string; secret: string; source: "pos" | "erp" } | null {
  if (env.ETA_POS_CLIENT_ID?.trim() && env.ETA_POS_CLIENT_SECRET?.trim()) return { id: env.ETA_POS_CLIENT_ID.trim(), secret: env.ETA_POS_CLIENT_SECRET.trim(), source: "pos" };
  if (env.ETA_CLIENT_ID?.trim() && env.ETA_CLIENT_SECRET?.trim()) return { id: env.ETA_CLIENT_ID.trim(), secret: env.ETA_CLIENT_SECRET.trim(), source: "erp" };
  return null;
}

export const posConfigured = (env: PosEnv) => posCredentials(env) !== null;

interface Token { token: string; expiresAt: number; key: string }
let memo: Token | null = null;

const idUrl = (env: EtaEnv) => (env.ETA_ID_URL || "https://id.eta.gov.eg").replace(/\/+$/, "");

/** توكن نقطة البيع (ساعة). بيتخزن في الذاكرة و D1 لنفس الـclient والسيريال. */
export async function posToken(env: PosEnv, serial: string, force = false): Promise<string> {
  const cred = posCredentials(env);
  if (!cred) throw new PosNotConfigured();
  if (!serial.trim()) throw new EtaAuthFailed("سيريال الجهاز فاضي في الإعدادات");
  const id = cred.id;
  const key = `${id}|${serial.trim()}`;
  const fresh = (t: Token | null) => (t && t.key === key && t.expiresAt - Date.now() > 300_000 ? t : null);
  if (!force) {
    if (fresh(memo)) return memo!.token;
    const row = await env.DB.prepare(`SELECT json FROM portal WHERE key = 'eta_pos_token'`).first<{ json: string }>().catch(() => null);
    const t = row ? (JSON.parse(row.json) as Token) : null;
    if (fresh(t)) { memo = t; return t!.token; }
  }
  const form = new URLSearchParams({ grant_type: "client_credentials", client_id: id, client_secret: cred.secret });
  const r = await fetch(`${idUrl(env)}/connect/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded", accept: "application/json",
      posserial: serial.trim(),
      pososversion: env.ETA_POS_OS_VERSION?.trim() || "os",
      posmodelframework: env.ETA_POS_MODEL_FRAMEWORK?.trim() || "1",
      presharedkey: env.ETA_POS_PRESHARED_KEY?.trim() || "",
    },
    body: form.toString(),
  });
  const text = await r.text();
  let body: { access_token?: string; expires_in?: number; error?: string; error_description?: string } = {};
  try { body = JSON.parse(text); } catch { /* مش JSON */ }
  if (!r.ok || !body.access_token) {
    const reasons: Record<string, string> = {
      invalid_client: "الـclient ID أو الـsecret مش مقبولين", invalid_clientsecret: "الـclient secret مش مقبول",
      unauthorized_client: "نقطة البيع دي مش مسموحلها، أو مش متفعلة، أو حسابها متوقف",
      invalid_posserial: "سيريال الجهاز في الإعدادات مش متسجل بالـclient ده",
      invalid_presharedkey: "الـpre-shared key غلط", invalid_pososversion: "إصدار نظام الجهاز (ETA_POS_OS_VERSION) مش مقبول",
      invalid_posmodelframework: "موديل الجهاز (ETA_POS_MODEL_FRAMEWORK) مش مقبول",
    };
    const why = (body.error && reasons[body.error]) ?? (body.error ? `${body.error}${body.error_description ? ` (${body.error_description})` : ""}` : `رد بـ${r.status}${text ? `: ${text.slice(0, 160)}` : ""}`);
    throw new EtaAuthFailed(cred.source === "erp"
      ? `المصلحة رفضت إرسال الإيصالات بحساب الـERP (${why}). يبقى محتاج بيانات نقطة البيع من البوابة: ETA_POS_CLIENT_ID و ETA_POS_CLIENT_SECRET`
      : `المصلحة رفضت تسجيل دخول نقطة البيع: ${why}`);
  }
  const t: Token = { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000, key };
  memo = t;
  await env.DB.prepare(`INSERT INTO portal (key, json) VALUES ('eta_pos_token', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json`)
    .bind(JSON.stringify(t)).run().catch(() => {});
  return t.token;
}

/**
 * طلب بتوكن نقطة البيع: 401 = توكن جديد ومرة كمان. 429 = استنى وعيد (الطلب ما اتنفذش).
 * 422 DuplicateSubmission (نفس الجسم في آخر 10 دقايق) بيرجع زي ما هو، واللي بينادي بيقرر.
 */
export async function posSend(env: PosEnv, serial: string, method: "GET" | "POST", path: string, body?: string): Promise<{ status: number; body: string; retryAfter: number }> {
  let token = await posToken(env, serial);
  for (let attempt = 0; ; attempt++) {
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json", "accept-language": "ar" };
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await fetch(`${apiUrl(env)}${path}`, { method, headers, body });
    if (r.status === 401 && attempt === 0) { token = await posToken(env, serial, true); continue; }
    const retryAfter = Number(r.headers.get("retry-after")) || 0;
    if (r.status === 429 && attempt < 3) { await new Promise(res => setTimeout(res, Math.min(retryAfter || 3, 10) * 1000)); continue; }
    return { status: r.status, body: await r.text(), retryAfter };
  }
}

export function resetPosTokenCache() { memo = null; }
