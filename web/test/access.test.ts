// حماية Cloudflare Access: توكن حقيقي متوقّع بمفتاح RSA، والـWorker لازم يقبل الصح بس.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AccessDenied, requireAccess } from "../worker/access";

const TEAM = "https://myteam.cloudflareaccess.com";
const AUD = "aud-tag-123";
let priv: CryptoKey;
let jwk: JsonWebKey;
let other: CryptoKey;

const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

async function token(claims: Record<string, unknown>, key = priv, kid = "k1") {
  const head = enc({ alg: "RS256", kid, typ: "JWT" });
  const body = enc(claims);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${Buffer.from(sig).toString("base64url")}`;
}

const now = () => Math.floor(Date.now() / 1000);
const good = () => ({ aud: [AUD], exp: now() + 3600, iss: TEAM, email: "owner@example.com" });
const req = (t?: string, cookie?: string) => new Request("https://app.example/api/items", {
  headers: { ...(t ? { "cf-access-jwt-assertion": t } : {}), ...(cookie ? { cookie } : {}) },
});
const env = { APP_MODE: "production", ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };

async function denied(p: Promise<unknown>): Promise<AccessDenied> {
  try { await p; } catch (e) { if (e instanceof AccessDenied) return e; throw e; }
  throw new Error("expected AccessDenied");
}

beforeAll(async () => {
  const gen = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  priv = gen.privateKey;
  jwk = await crypto.subtle.exportKey("jwk", gen.publicKey);
  other = ((await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"])) as CryptoKeyPair).privateKey;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    expect(url).toBe(`${TEAM}/cdn-cgi/access/certs`);
    return new Response(JSON.stringify({ keys: [{ ...jwk, kid: "k1", alg: "RS256" }] }));
  }));
});
afterEach(() => vi.clearAllMocks());

describe("Cloudflare Access check", () => {
  it("accepts a valid token from the header or the cookie", async () => {
    expect(await requireAccess(req(await token(good())), env)).toBe("owner@example.com");
    expect(await requireAccess(req(undefined, `x=1; CF_Authorization=${await token(good())}`), env)).toBe("owner@example.com");
  });

  it("locks everything when Access isn't configured", async () => {
    const e = await denied(requireAccess(req(await token(good())), { APP_MODE: "production" }));
    expect(e.status).toBe(503);
    expect((await denied(requireAccess(req(await token(good())), { ACCESS_TEAM_DOMAIN: TEAM }))).status).toBe(503);
  });

  it("only skips the check in local development", async () => {
    expect(await requireAccess(req(), { APP_MODE: "development" })).toBe("dev");
    expect((await denied(requireAccess(req(), { ...env, APP_MODE: undefined }))).status).toBe(401);
  });

  it("rejects missing, malformed, forged, expired and foreign tokens", async () => {
    expect((await denied(requireAccess(req(), env))).status).toBe(401);
    expect((await denied(requireAccess(req("abc.def"), env))).status).toBe(401);
    expect((await denied(requireAccess(req(await token(good(), other)), env))).message).toMatch(/توقيع/);
    expect((await denied(requireAccess(req(await token({ ...good(), exp: now() - 120 })), env))).message).toMatch(/انتهى/);
    expect((await denied(requireAccess(req(await token({ ...good(), aud: ["someone-else"] })), env))).status).toBe(403);
    expect((await denied(requireAccess(req(await token({ ...good(), iss: "https://evil.cloudflareaccess.com" })), env))).status).toBe(403);
    expect((await denied(requireAccess(req(await token(good(), priv, "unknown-kid")), env))).status).toBe(401);
    // توكن متعدّل بعد التوقيع
    const t = (await token(good())).split(".");
    const tampered = [t[0], enc({ ...good(), email: "attacker@example.com" }), t[2]].join(".");
    expect((await denied(requireAccess(req(tampered), env))).status).toBe(401);
  });

  it("accepts a bare team name for the domain", async () => {
    expect(await requireAccess(req(await token(good())), { ...env, ACCESS_TEAM_DOMAIN: "myteam" })).toBe("owner@example.com");
  });
});
