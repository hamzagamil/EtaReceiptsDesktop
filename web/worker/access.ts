// حماية الـAPI بـCloudflare Access. التطبيق فيه إيصالاتك وصلاحية البوابة، فما ينفعش يتفتح من غير دخول.
// الـWorker بيتأكد بنفسه من توكن Access (Cf-Access-Jwt-Assertion)، لأن Workers اللي فيها static assets
// ما بيوصلهاش ctx.access. لو ACCESS_TEAM_DOMAIN أو ACCESS_AUD مش متظبطين على Cloudflare، كل الطلبات بتترفض.
// https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/

interface Jwk { kid: string; kty: string; n: string; e: string; alg?: string }
interface Claims { aud?: string | string[]; exp?: number; nbf?: number; iss?: string; email?: string; sub?: string }

export interface AccessEnv { APP_MODE?: string; ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string }

export class AccessDenied extends Error {
  constructor(message: string, readonly status: 401 | 403 | 503 = 403) { super(message); }
}

let certs: { team: string; keys: Map<string, CryptoKey>; at: number } | null = null;

const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const json = <T>(part: string) => JSON.parse(new TextDecoder().decode(b64url(part))) as T;

/** https://<team>.cloudflareaccess.com من غير / في الآخر. */
function teamOrigin(v: string): string {
  const t = v.trim().replace(/\/+$/, "");
  return /^https:\/\//.test(t) ? t : `https://${t.includes(".") ? t : `${t}.cloudflareaccess.com`}`;
}

async function keysFor(team: string, refresh = false): Promise<Map<string, CryptoKey>> {
  if (!refresh && certs && certs.team === team && Date.now() - certs.at < 3_600_000) return certs.keys;
  const r = await fetch(`${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new AccessDenied(`ما قدرتش أجيب مفاتيح Access (${r.status})`, 503);
  const { keys } = (await r.json()) as { keys: Jwk[] };
  const map = new Map<string, CryptoKey>();
  for (const k of keys ?? []) {
    if (k.kty !== "RSA") continue;
    map.set(k.kid, await crypto.subtle.importKey("jwk", { kty: "RSA", n: k.n, e: k.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  certs = { team, keys: map, at: Date.now() };
  return map;
}

function tokenOf(req: Request): string | null {
  const h = req.headers.get("cf-access-jwt-assertion");
  if (h) return h;
  const cookie = req.headers.get("cookie") ?? "";
  const m = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m ? decodeURIComponent(m[1]) : null;
}

/** بيرجع إيميل اللي داخل، أو بيرمي AccessDenied. في التطوير المحلي (vite dev) بيعدّي. */
export async function requireAccess(req: Request, env: AccessEnv): Promise<string> {
  if (env.APP_MODE === "development") return "dev";
  if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD)
    throw new AccessDenied("التطبيق لسه مش محمي بـCloudflare Access، فكل الطلبات مقفولة. فعّل Access وحط ACCESS_TEAM_DOMAIN و ACCESS_AUD.", 503);
  const token = tokenOf(req);
  if (!token) throw new AccessDenied("لازم تدخل بـCloudflare Access الأول.", 401);
  const parts = token.split(".");
  if (parts.length !== 3) throw new AccessDenied("توكن Access مش صحيح.", 401);
  let header: { alg?: string; kid?: string }, claims: Claims;
  try { header = json(parts[0]); claims = json(parts[1]); } catch { throw new AccessDenied("توكن Access مش صحيح.", 401); }
  if (header.alg !== "RS256" || !header.kid) throw new AccessDenied("توكن Access مش صحيح.", 401);

  const team = teamOrigin(env.ACCESS_TEAM_DOMAIN);
  let key = (await keysFor(team)).get(header.kid);
  if (!key) key = (await keysFor(team, true)).get(header.kid); // المفاتيح بتتغير كل فترة
  if (!key) throw new AccessDenied("توكن Access متوقّع بمفتاح مش معروف.", 401);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
  if (!ok) throw new AccessDenied("توقيع توكن Access مش صحيح.", 401);

  const now = Math.floor(Date.now() / 1000);
  const auds = Array.isArray(claims.aud) ? claims.aud : claims.aud ? [claims.aud] : [];
  if (!auds.includes(env.ACCESS_AUD.trim())) throw new AccessDenied("توكن Access لتطبيق تاني.", 403);
  if (!claims.exp || claims.exp < now - 30) throw new AccessDenied("دخول Access انتهى. حدّث الصفحة.", 401);
  if (claims.nbf && claims.nbf > now + 30) throw new AccessDenied("توكن Access لسه ما بدأش.", 401);
  if (claims.iss && teamOrigin(claims.iss) !== team) throw new AccessDenied("توكن Access من فريق تاني.", 403);
  return claims.email ?? claims.sub ?? "access";
}
