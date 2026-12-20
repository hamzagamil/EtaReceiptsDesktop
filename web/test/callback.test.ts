import { describe, expect, it } from "vitest";
import { apiKeyOf, documentStatusOf, parseNotification, pingReply, receiptStatusOf, receiptStatusWins, sameKey } from "../src/core/callback";

describe("callback auth", () => {
  it("reads the ApiKey header", () => {
    expect(apiKeyOf("ApiKey abc123")).toBe("abc123");
    expect(apiKeyOf("apikey   abc 123 ")).toBe("abc 123");
    expect(apiKeyOf("Bearer abc")).toBeNull();
    expect(apiKeyOf("abc")).toBeNull();
    expect(apiKeyOf(null)).toBeNull();
  });
  it("compares keys", async () => {
    expect(await sameKey("k-1", "k-1")).toBe(true);
    expect(await sameKey("k-1", "k-2")).toBe(false);
    expect(await sameKey("k-1", "k-1x")).toBe(false);
    expect(await sameKey("", "")).toBe(false);
  });
});

describe("callback body", () => {
  it("parses a receipt notification", () => {
    const n = parseNotification({ deliveryId: "838847HS2", type: "Receipt", count: 2, message: [
      { type: "Validated", uuid: "u1", submissionUUID: "S1", longId: "L1", internalId: "R-1", status: "Valid" },
      { type: "Cancelled", uuid: "u2", submissionUUID: "S1", longId: "", internalId: "R-2", status: "Cancelled" },
    ] });
    expect(n.deliveryId).toBe("838847HS2");
    expect(n.messages).toHaveLength(2);
    expect(n.messages[0]).toMatchObject({ uuid: "u1", submissionUuid: "S1", longId: "L1", status: "Valid" });
  });
  it("refuses a body without deliveryId", () => {
    expect(() => parseNotification({ message: [] })).toThrow();
    expect(() => parseNotification([])).toThrow();
    expect(() => parseNotification(null)).toThrow();
  });
  it("maps receipt statuses", () => {
    expect(receiptStatusOf({ type: "Validated", status: "Valid" })).toBe("valid");
    expect(receiptStatusOf({ type: "Validated", status: "Invalid" })).toBe("invalid");
    expect(receiptStatusOf({ type: "Received", status: "" })).toBe("submitted");
    expect(receiptStatusOf({ type: "Cancelled", status: "Cancelled" })).toBe("cancelled");
    expect(receiptStatusOf({ type: "Other", status: "x" })).toBeNull();
  });
  it("late or repeated notifications don't undo a final state", () => {
    expect(receiptStatusWins("valid", "submitted")).toBe(false);
    expect(receiptStatusWins("invalid", "submitted")).toBe(false);
    expect(receiptStatusWins("cancelled", "valid")).toBe(false);
    expect(receiptStatusWins("submitted", "valid")).toBe(true);
    expect(receiptStatusWins("", "submitted")).toBe(true);
    expect(receiptStatusWins("valid", "cancelled")).toBe(true);
  });
  it("maps document statuses", () => {
    expect(documentStatusOf({ type: "document-validated", status: "Valid" })).toBe("Valid");
    expect(documentStatusOf({ type: "document-validated", status: "Invalid" })).toBe("Invalid");
    expect(documentStatusOf({ type: "document-rejected", status: "Rejected" })).toBe("Rejected");
    expect(documentStatusOf({ type: "document-cancelled", status: "" })).toBe("Cancelled");
    expect(documentStatusOf({ type: "document-received", status: "" })).toBe("");
  });
});

describe("ping", () => {
  it("echoes the rin", () => {
    expect(pingReply({ rin: "123456789" }, "")).toEqual({ rin: "123456789" });
    expect(pingReply({ rin: "123456789" }, "123456789")).toEqual({ rin: "123456789" });
    expect(pingReply({ rin: "999" }, "123456789")).toBeNull();
    expect(pingReply({}, "")).toBeNull();
  });
});

import { handleCallback, type CallbackKind, type NotificationsTarget } from "../src/core/callback";

describe("callback worker", () => {
  const calls: string[] = [];
  const main: NotificationsTarget = {
    async ping(b) { calls.push("ping"); return { status: 200, body: b as Record<string, unknown> }; },
    async notify(kind: CallbackKind) { calls.push(kind); return { status: 200, body: { ok: true } }; },
  };
  const req = (path: string, init: RequestInit = {}) => new Request(`https://eta-callback.example.workers.dev${path}`, { method: "PUT", ...init });
  const auth = { authorization: "ApiKey k-1", "content-type": "application/json" };

  it("forwards only authenticated PUTs on ETA's paths", async () => {
    let r = await handleCallback(req("/ping", { headers: auth, body: '{"rin":"123456789"}' }), "k-1", main);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ rin: "123456789" });
    r = await handleCallback(req("/notifications/receipts", { headers: auth, body: '{"deliveryId":"d"}' }), "k-1", main);
    expect(r.status).toBe(200);
    r = await handleCallback(req("/notifications/documents/", { headers: auth, body: "{}" }), "k-1", main);
    expect(r.status).toBe(200);
    expect(calls).toEqual(["ping", "receipts", "documents"]);
  });
  it("refuses everything else before calling the main Worker", async () => {
    calls.length = 0;
    expect((await handleCallback(req("/ping", { headers: { authorization: "ApiKey nope" }, body: "{}" }), "k-1", main)).status).toBe(401);
    expect((await handleCallback(req("/ping", { body: "{}" }), "k-1", main)).status).toBe(401);
    expect((await handleCallback(req("/ping", { headers: auth, body: "{}" }), "", main)).status).toBe(503);
    expect((await handleCallback(req("/ping", { headers: auth, body: "not json" }), "k-1", main)).status).toBe(400);
    expect((await handleCallback(req("/api/receipts", { headers: auth, body: "{}" }), "k-1", main)).status).toBe(404);
    expect((await handleCallback(new Request("https://x.dev/ping", { headers: auth }), "k-1", main)).status).toBe(405);
    expect(calls).toEqual([]);
  });
});
