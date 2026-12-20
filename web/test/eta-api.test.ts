// الـAPI الرسمي: التوكن بـBasic، الكاش، تجديده مع 401، والاستنى مع 429. الشبكة متمثلة (mock).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EtaAuthFailed, EtaNotConfigured, etaGet, etaToken, resetEtaTokenCache } from "../worker/eta-api";

/** D1 صغير كفاية لجدول portal (مفتاح → json). */
function fakeDb() {
  const rows = new Map<string, string>();
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async () => (sql.startsWith("SELECT") && rows.has("eta_token") ? { json: rows.get("eta_token") } : null),
    run: async () => { if (sql.startsWith("INSERT")) rows.set("eta_token", String(args[0])); return { meta: { changes: 1 } }; },
  });
  return { prepare: (sql: string) => stmt(sql), rows } as unknown as D1Database & { rows: Map<string, string> };
}

const env = (db = fakeDb()) => ({ DB: db, ETA_CLIENT_ID: "client-1", ETA_CLIENT_SECRET: "s3cret" });
const json = (o: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(o), { status, headers });

let calls: { url: string; init?: RequestInit }[];
function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => { calls.push({ url, init }); return handler(url, init); }));
}

beforeEach(() => resetEtaTokenCache());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("ETA API client", () => {
  it("gets a token with Basic auth and client_credentials, then reuses it", async () => {
    let n = 0;
    mockFetch(url => url.endsWith("/connect/token") ? json({ access_token: `tok${++n}`, expires_in: 3600, token_type: "Bearer" }) : json({}));
    const e = env();
    expect(await etaToken(e)).toBe("tok1");
    const req = calls[0];
    expect(req.url).toBe("https://id.eta.gov.eg/connect/token");
    expect((req.init!.headers as Record<string, string>).authorization).toBe("Basic " + btoa("client-1:s3cret"));
    expect(String(req.init!.body)).toBe("grant_type=client_credentials&scope=InvoicingAPI");
    expect(await etaToken(e)).toBe("tok1");
    // من D1 كمان (isolate جديد)
    resetEtaTokenCache();
    expect(await etaToken(e)).toBe("tok1");
    expect(calls.length).toBe(1);
    expect(await etaToken(e, true)).toBe("tok2");
  });

  it("explains a rejected client and a firewall page", async () => {
    mockFetch(() => json({ error: "invalid_client" }, 400));
    await expect(etaToken(env())).rejects.toThrow(/client ID أو الـsecret غلط/);
    resetEtaTokenCache();
    mockFetch(() => new Response('{"supportID":"123"}', { status: 403 }));
    await expect(etaToken(env())).rejects.toBeInstanceOf(EtaAuthFailed);
  });

  it("refuses without credentials", async () => {
    await expect(etaToken({ DB: fakeDb() })).rejects.toBeInstanceOf(EtaNotConfigured);
  });

  it("renews the token once on 401", async () => {
    let n = 0, api = 0;
    mockFetch((url, init) => {
      if (url.endsWith("/connect/token")) return json({ access_token: `tok${++n}`, expires_in: 3600 });
      api++;
      const auth = (init!.headers as Record<string, string>).authorization;
      return auth === "Bearer tok1" ? new Response("", { status: 401 }) : json({ result: [] });
    });
    const r = await etaGet(env(), "/api/v1.0/documenttypes");
    expect(r.status).toBe(200);
    expect(api).toBe(2);
    expect(calls.filter(c => c.url.endsWith("/connect/token")).length).toBe(2);
    expect(calls[1].url).toBe("https://api.invoicing.eta.gov.eg/api/v1.0/documenttypes");
  });

  it("waits and retries on 429", async () => {
    vi.useFakeTimers();
    let api = 0;
    mockFetch(url => url.endsWith("/connect/token") ? json({ access_token: "t", expires_in: 3600 })
      : ++api === 1 ? new Response("slow down", { status: 429, headers: { "retry-after": "2" } }) : json({ ok: 1 }));
    const p = etaGet(env(), "/api/v1.0/documents/search?x=1");
    await vi.advanceTimersByTimeAsync(2100);
    expect((await p).status).toBe(200);
    expect(api).toBe(2);
  });
});
