/** S-31: webhooks. Signing, retries, payloads, registration checks, and one scan-and-deliver pass. */
import { describe, expect, it, vi } from "vitest";
import {
  afterAttempt,
  deliverDue,
  enqueueNewEvents,
  eventPayload,
  MAX_ATTEMPTS,
  registerWebhook,
  signWebhook,
  verifyWebhookSignature,
  type EventRow,
} from "@/lib/webhooks";

const SELLER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const BUYER = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVTOO";
const PACT = "ab".repeat(32);

/** A pool that answers by the start of each query and records every call. */
function fakePool(answers: [RegExp, (params: unknown[]) => { rows: unknown[]; rowCount?: number }][]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const pool = {
    query: vi.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      const hit = answers.find(([re]) => re.test(sql));
      return hit ? hit[1](params) : { rows: [], rowCount: 1 };
    }),
  };
  return { pool: pool as never, calls };
}

describe("signatures", () => {
  const body = JSON.stringify({ id: "evt_1" });
  const now = new Date("2026-12-03T12:00:00Z");
  const t = Math.floor(now.getTime() / 1000);

  it("verifies its own signature, and nothing tampered with", () => {
    const header = signWebhook("whsec_x", t, body);
    expect(header).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
    expect(verifyWebhookSignature("whsec_x", header, body, now)).toBe(true);
    expect(verifyWebhookSignature("whsec_y", header, body, now)).toBe(false);
    expect(verifyWebhookSignature("whsec_x", header, body + " ", now)).toBe(false);
    expect(verifyWebhookSignature("whsec_x", header.replace(/t=\d+/, `t=${t + 1}`), body, now)).toBe(false);
    expect(verifyWebhookSignature("whsec_x", null, body, now)).toBe(false);
    expect(verifyWebhookSignature("whsec_x", "garbage", body, now)).toBe(false);
  });

  it("refuses a signature more than five minutes old, so a captured delivery cannot be replayed later", () => {
    const old = signWebhook("whsec_x", t - 301, body);
    expect(verifyWebhookSignature("whsec_x", old, body, now)).toBe(false);
    expect(verifyWebhookSignature("whsec_x", signWebhook("whsec_x", t - 299, body), body, now)).toBe(true);
  });
});

describe("retries", () => {
  const now = new Date("2026-12-03T12:00:00Z");
  it("delivered on any 2xx; otherwise back off 1, 5, 30, 120, 720 minutes, then fail", () => {
    expect(afterAttempt({ ok: true, status: 204, headers: {}, body: "", truncated: false }, 1, now)).toMatchObject({ status: "delivered" });
    const waits = [1, 2, 3, 4, 5].map((n) => (afterAttempt({ ok: true, status: 500, headers: {}, body: "", truncated: false }, n, now).nextAttemptAt!.getTime() - now.getTime()) / 60_000);
    expect(waits).toEqual([1, 5, 30, 120, 720]);
    expect(afterAttempt({ ok: false, reason: "private-address" }, MAX_ATTEMPTS, now)).toMatchObject({ status: "failed", lastError: "not delivered: private-address", nextAttemptAt: null });
  });

  it("does not follow a redirect: a 3xx is a failed attempt", () => {
    expect(afterAttempt({ ok: true, status: 302, headers: {}, body: "", truncated: false }, 1, now)).toMatchObject({ status: "pending", lastStatus: 302 });
  });
});

const event: EventRow = {
  id: "41",
  pact_id: PACT,
  stage: "settled",
  tx_hash: "cd".repeat(32),
  ledger: 1200,
  data: { toSeller: "1" },
  mode: "escrow",
  buyer: BUYER,
  seller: SELLER,
  state: "settled",
  cap: "1.0000000",
  to_seller: "1.0000000",
  to_buyer: "0.0000000",
};

describe("payloads", () => {
  it("names the event, the subscriber's role, the pact and where to see it", () => {
    expect(eventPayload(event, "https://studio.test", "seller")).toMatchObject({
      id: "evt_41",
      type: "pact.settled",
      role: "seller",
      pactId: PACT,
      pact: { state: "settled", toSeller: "1.0000000" },
      url: `https://studio.test/pact/${PACT}`,
    });
  });
});

describe("registration", () => {
  it("checks the address and URL before touching the database", async () => {
    const { pool, calls } = fakePool([]);
    const bad = await registerWebhook({ address: "nope", url: "http://10.0.0.1/hook" }, pool);
    expect(bad).toMatchObject({ ok: false, status: 400 });
    expect(bad.ok === false && bad.problems.join(" ")).toMatch(/Stellar account.*url is refused/);
    expect(calls).toHaveLength(0);
  });

  it("returns a secret and a token once, and stores only the token's hash", async () => {
    const { pool, calls } = fakePool([[/^SELECT count/, () => ({ rows: [{ n: "0" }] })]]);
    const ok = await registerWebhook({ address: SELLER, url: "https://hooks.example.com/pactwright" }, pool);
    if (!ok.ok) throw new Error("expected registration");
    expect(ok.secret).toMatch(/^whsec_[0-9a-f]{64}$/);
    expect(ok.manageToken).toMatch(/^whtok_[0-9a-f]{64}$/);
    const insert = calls.find((c) => /^\s*INSERT INTO webhook_subscriptions/.test(c.sql))!;
    expect(insert.params).not.toContain(ok.manageToken);
    expect(insert.params[4]).toMatch(/^[0-9a-f]{64}$/);
  });

  it("allows five webhooks per address", async () => {
    const { pool } = fakePool([[/^SELECT count/, () => ({ rows: [{ n: "5" }] })]]);
    expect(await registerWebhook({ address: SELLER, url: "https://hooks.example.com/x" }, pool)).toMatchObject({ ok: false, status: 409 });
  });
});

describe("a pass", () => {
  it("starts from now on its first run, instead of replaying history", async () => {
    const { pool, calls } = fakePool([
      [/^SELECT last_event_id/, () => ({ rows: [] })],
      [/^SELECT coalesce\(max\(id\)/, () => ({ rows: [{ m: "900" }] })],
    ]);
    expect(await enqueueNewEvents(pool, "https://studio.test")).toEqual({ scanned: 0, queued: 0 });
    expect(calls.some((c) => /INSERT INTO webhook_cursor/.test(c.sql) && c.params[0] === 900)).toBe(true);
  });

  it("queues an event for the buyer's and the seller's subscriptions made before it, then moves the cursor", async () => {
    const { pool, calls } = fakePool([
      [/^SELECT last_event_id/, () => ({ rows: [{ last_event_id: "40" }] })],
      [/^\s*SELECT e\.id/, () => ({ rows: [event] })],
      [/^SELECT id, address, after_event_id/, () => ({
        rows: [
          { id: "wh_seller", address: SELLER, after_event_id: "10" },
          { id: "wh_buyer", address: BUYER, after_event_id: "10" },
          { id: "wh_late", address: SELLER, after_event_id: "41" },
        ],
      })],
    ]);
    expect(await enqueueNewEvents(pool, "https://studio.test")).toEqual({ scanned: 1, queued: 2 });
    const inserts = calls.filter((c) => /INSERT INTO webhook_deliveries/.test(c.sql));
    expect(inserts.map((c) => c.params[0])).toEqual(["wh_seller", "wh_buyer"]);
    expect(JSON.parse(inserts[1]!.params[2] as string).role).toBe("buyer");
    expect(calls.at(-1)).toMatchObject({ sql: expect.stringContaining("UPDATE webhook_cursor"), params: ["41"] });
  });

  it("signs each delivery and records the outcome", async () => {
    const payload = eventPayload(event, "https://studio.test", "seller");
    const { pool, calls } = fakePool([[/^\s*SELECT d\.id/, () => ({ rows: [{ id: "7", url: "https://hooks.example.com/x", secret: "whsec_s", payload, attempts: 0 }] })]]);
    const post = vi.fn(async (_u: string, _b: string, _h: Record<string, string>) => ({ ok: true as const, status: 200, headers: {}, body: "", truncated: false }));
    const now = new Date("2026-12-03T12:00:00Z");
    expect(await deliverDue(pool, post, () => now)).toEqual({ attempted: 1, delivered: 1, failed: 0 });
    const [url, body, headers] = post.mock.calls[0]!;
    expect(url).toBe("https://hooks.example.com/x");
    expect(headers["Pactwright-Event-Id"]).toBe("evt_41");
    expect(verifyWebhookSignature("whsec_s", headers["Pactwright-Signature"]!, body, now)).toBe(true);
    expect(calls.at(-1)!.params.slice(0, 3)).toEqual(["7", "delivered", 1]);
  });
});

describe("safePost", () => {
  it("refuses a name that resolves to a private address, and sends method and body when public", async () => {
    const { safePost } = await import("@/lib/safe-fetch");
    const request = vi.fn(async () => ({ ok: true as const, status: 200, headers: {}, body: "", truncated: false }));
    expect(await safePost("https://internal.example/x", "{}", {}, { resolve: async () => [{ address: "10.1.2.3", family: 4 }], request })).toEqual({ ok: false, reason: "private-address" });
    expect(request).not.toHaveBeenCalled();
    await safePost("https://hooks.example.com/x", '{"a":1}', { "X-Test": "1" }, { resolve: async () => [{ address: "93.184.216.34", family: 4 }], request });
    expect(request.mock.calls[0]!.slice(4)).toEqual([{ method: "POST", headers: { "X-Test": "1" }, body: '{"a":1}' }]);
  });
});
