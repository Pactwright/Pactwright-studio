/**
 * Webhooks (ROADMAP S-31): a signed POST for every state change of the pacts an address buys or sells.
 *
 * - Anyone may subscribe to any address: every event is already public on the chain and in Studio.
 *   Registration returns a signing secret and a manage token once; only the token's hash is stored.
 * - Deliveries go out through `safePost`: https on 443, public addresses only, the connection pinned to the
 *   address that was checked, no redirects, a deadline. A subscriber cannot aim Studio at its own network.
 * - Each delivery is signed: `Pactwright-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`.
 *   Receivers check it with `verifyWebhookSignature` (the same code is in the docs).
 * - A failed delivery is retried with backoff, six attempts over about 15 hours, then marked failed.
 *   Every attempt is kept, so the subscriber can read its own delivery log.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { StrKey } from "@stellar/stellar-sdk";
import { db } from "@/lib/db";
import { parseTarget, safePost, type SafeFetchResult } from "@/lib/safe-fetch";
import { siteOrigin } from "@/lib/sellers";

type Pool = ReturnType<typeof db>;

export const MAX_SUBSCRIPTIONS_PER_ADDRESS = 5;
/** Minutes to wait after each failed attempt; the last entry ends the retries. */
export const RETRY_MINUTES = [1, 5, 30, 120, 720] as const;
export const MAX_ATTEMPTS = RETRY_MINUTES.length + 1;
const SCAN_BATCH = 500;
const DELIVERY_BATCH = 50;
const SIGNATURE_TOLERANCE_SECONDS = 300;

// ------------------------------------------------------------------------------------------ signing

export function signWebhook(secret: string, timestamp: number, body: string): string {
  const mac = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${mac}`;
}

/**
 * True when `header` is a valid signature of `body` by `secret`, made within five minutes of `now`.
 * Receivers should use this, or the same steps, before trusting a delivery.
 */
export function verifyWebhookSignature(secret: string, header: string | null, body: string, now = new Date()): boolean {
  if (!header) return false;
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=") as [string, string]));
  const t = Number(parts.t);
  if (!Number.isInteger(t) || !parts.v1 || !/^[0-9a-f]{64}$/.test(parts.v1)) return false;
  if (Math.abs(now.getTime() / 1000 - t) > SIGNATURE_TOLERANCE_SECONDS) return false;
  const expected = Buffer.from(signWebhook(secret, t, body).split("v1=")[1]!, "hex");
  return timingSafeEqual(expected, Buffer.from(parts.v1, "hex"));
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

// ------------------------------------------------------------------------------------------ subscriptions

export type RegisterResult =
  | { ok: true; id: string; secret: string; manageToken: string; address: string; url: string }
  | { ok: false; status: 400 | 409; problems: string[] };

/** Checks and stores a subscription. Pure checks first; the database only when they pass. */
export async function registerWebhook(body: unknown, pool: Pool = db()): Promise<RegisterResult> {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const address = typeof b.address === "string" ? b.address.trim() : "";
  if (!StrKey.isValidEd25519PublicKey(address)) problems.push("address must be a Stellar account (G…)");
  const url = typeof b.url === "string" ? b.url.trim() : "";
  const target = parseTarget(url);
  if (url.length > 500) problems.push("url must be at most 500 characters");
  else if (!target.ok) problems.push(`url is refused: ${target.reason} (https on port 443, no credentials)`);
  if (problems.length) return { ok: false, status: 400, problems };

  const active = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM webhook_subscriptions WHERE address = $1 AND disabled_at IS NULL",
    [address],
  );
  if (Number(active.rows[0]?.n ?? 0) >= MAX_SUBSCRIPTIONS_PER_ADDRESS) {
    return { ok: false, status: 409, problems: [`this address already has ${MAX_SUBSCRIPTIONS_PER_ADDRESS} webhooks; delete one first`] };
  }

  const id = `wh_${randomBytes(12).toString("hex")}`;
  const secret = `whsec_${randomBytes(32).toString("hex")}`;
  const manageToken = `whtok_${randomBytes(32).toString("hex")}`;
  await pool.query(
    `INSERT INTO webhook_subscriptions (id, address, url, secret, manage_token_hash, after_event_id)
     VALUES ($1, $2, $3, $4, $5, (SELECT coalesce(max(id), 0) FROM pact_events))`,
    [id, address, url, secret, sha256(manageToken)],
  );
  return { ok: true, id, secret, manageToken, address, url };
}

export interface DeliveryView {
  eventId: string;
  type: string;
  pactId: string;
  status: "pending" | "delivered" | "failed";
  attempts: number;
  lastStatus: number | null;
  lastError: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
}

export interface SubscriptionView {
  id: string;
  address: string;
  url: string;
  createdAt: string;
  active: boolean;
  deliveries: DeliveryView[];
}

/** The subscription and its last 50 deliveries, or null when the id or token is wrong (one answer for both). */
export async function readWebhook(id: string, token: string, pool: Pool = db()): Promise<SubscriptionView | null> {
  const sub = await pool.query<{ id: string; address: string; url: string; created_at: Date; disabled_at: Date | null }>(
    "SELECT id, address, url, created_at, disabled_at FROM webhook_subscriptions WHERE id = $1 AND manage_token_hash = $2",
    [id, sha256(token)],
  );
  const row = sub.rows[0];
  if (!row) return null;
  const deliveries = await pool.query<{
    event_id: string; payload: { type: string; pactId: string }; status: DeliveryView["status"]; attempts: number;
    last_status: number | null; last_error: string | null; next_attempt_at: Date; delivered_at: Date | null;
  }>(
    `SELECT event_id::text, payload, status, attempts, last_status, last_error, next_attempt_at, delivered_at
       FROM webhook_deliveries WHERE subscription_id = $1 ORDER BY created_at DESC LIMIT 50`,
    [id],
  );
  return {
    id: row.id,
    address: row.address,
    url: row.url,
    createdAt: new Date(row.created_at).toISOString(),
    active: row.disabled_at === null,
    deliveries: deliveries.rows.map((d) => ({
      eventId: d.event_id,
      type: d.payload.type,
      pactId: d.payload.pactId,
      status: d.status,
      attempts: d.attempts,
      lastStatus: d.last_status,
      lastError: d.last_error,
      nextAttemptAt: d.status === "pending" ? new Date(d.next_attempt_at).toISOString() : null,
      deliveredAt: d.delivered_at ? new Date(d.delivered_at).toISOString() : null,
    })),
  };
}

/** Disables the subscription and drops its pending deliveries. False when the id or token is wrong. */
export async function deleteWebhook(id: string, token: string, pool: Pool = db()): Promise<boolean> {
  const res = await pool.query(
    "UPDATE webhook_subscriptions SET disabled_at = now() WHERE id = $1 AND manage_token_hash = $2 AND disabled_at IS NULL",
    [id, sha256(token)],
  );
  if (!res.rowCount) return false;
  await pool.query("DELETE FROM webhook_deliveries WHERE subscription_id = $1 AND status = 'pending'", [id]);
  return true;
}

// ------------------------------------------------------------------------------------------ the scan

export interface EventRow {
  id: string;
  pact_id: string;
  stage: string;
  tx_hash: string | null;
  ledger: number | null;
  data: unknown;
  mode: string;
  buyer: string;
  seller: string;
  state: string;
  cap: string;
  to_seller: string;
  to_buyer: string;
}

/** What a subscriber receives for one event. Pure. */
export function eventPayload(e: EventRow, origin: string, role: "buyer" | "seller"): Record<string, unknown> {
  return {
    id: `evt_${e.id}`,
    type: `pact.${e.stage}`,
    role,
    pactId: e.pact_id.trim(),
    mode: e.mode,
    buyer: e.buyer,
    seller: e.seller,
    txHash: e.tx_hash,
    ledger: e.ledger,
    data: e.data,
    pact: { state: e.state, cap: e.cap, toSeller: e.to_seller, toBuyer: e.to_buyer },
    url: `${origin}/pact/${e.pact_id.trim()}`,
  };
}

/** Turns events indexed since the last scan into deliveries for the subscriptions that want them. */
export async function enqueueNewEvents(pool: Pool = db(), origin = siteOrigin()): Promise<{ scanned: number; queued: number }> {
  const cursor = await pool.query<{ last_event_id: string }>("SELECT last_event_id::text FROM webhook_cursor WHERE id");
  let after = cursor.rows[0] ? Number(cursor.rows[0].last_event_id) : null;
  if (after === null) {
    // First run: start from now, not from the beginning of history.
    const max = await pool.query<{ m: string }>("SELECT coalesce(max(id), 0)::text AS m FROM pact_events");
    after = Number(max.rows[0]?.m ?? 0);
    await pool.query("INSERT INTO webhook_cursor (id, last_event_id) VALUES (true, $1) ON CONFLICT (id) DO NOTHING", [after]);
    return { scanned: 0, queued: 0 };
  }

  const events = await pool.query<EventRow>(
    `SELECT e.id::text, e.pact_id, e.stage, e.tx_hash, e.ledger, e.data, p.mode, p.buyer, p.seller, p.state,
            p.cap::text, p.to_seller::text, p.to_buyer::text
       FROM pact_events e JOIN pacts p ON p.pact_id = e.pact_id
      WHERE e.id > $1 ORDER BY e.id LIMIT $2`,
    [after, SCAN_BATCH],
  );
  if (events.rows.length === 0) return { scanned: 0, queued: 0 };

  const addresses = [...new Set(events.rows.flatMap((e) => [e.buyer, e.seller]))];
  const subs = await pool.query<{ id: string; address: string; after_event_id: string }>(
    "SELECT id, address, after_event_id::text FROM webhook_subscriptions WHERE disabled_at IS NULL AND address = ANY($1)",
    [addresses],
  );
  let queued = 0;
  for (const e of events.rows) {
    for (const s of subs.rows) {
      if (Number(e.id) <= Number(s.after_event_id)) continue;
      const role = s.address === e.buyer ? "buyer" : s.address === e.seller ? "seller" : null;
      if (!role) continue;
      const res = await pool.query(
        `INSERT INTO webhook_deliveries (subscription_id, event_id, payload) VALUES ($1, $2, $3)
         ON CONFLICT (subscription_id, event_id) DO NOTHING`,
        [s.id, e.id, JSON.stringify(eventPayload(e, origin, role))],
      );
      queued += res.rowCount ?? 0;
    }
  }
  const last = events.rows[events.rows.length - 1]!.id;
  await pool.query("UPDATE webhook_cursor SET last_event_id = $1 WHERE id", [last]);
  return { scanned: events.rows.length, queued };
}

// ------------------------------------------------------------------------------------------ delivery

export type Poster = (url: string, body: string, headers: Record<string, string>) => Promise<SafeFetchResult>;

/** What happens after an attempt. Pure. */
export function afterAttempt(result: SafeFetchResult, attempts: number, now: Date): {
  status: "delivered" | "pending" | "failed";
  lastStatus: number | null;
  lastError: string | null;
  nextAttemptAt: Date | null;
} {
  if (result.ok && result.status >= 200 && result.status < 300) return { status: "delivered", lastStatus: result.status, lastError: null, nextAttemptAt: null };
  const lastStatus = result.ok ? result.status : null;
  const lastError = result.ok ? `answered HTTP ${result.status}` : `not delivered: ${result.reason}`;
  if (attempts >= MAX_ATTEMPTS) return { status: "failed", lastStatus, lastError, nextAttemptAt: null };
  const wait = RETRY_MINUTES[attempts - 1]!;
  return { status: "pending", lastStatus, lastError, nextAttemptAt: new Date(now.getTime() + wait * 60_000) };
}

/** Sends deliveries that are due, at most 50 a run. */
export async function deliverDue(
  pool: Pool = db(),
  post: Poster = (url, body, headers) => safePost(url, body, headers),
  now = () => new Date(),
): Promise<{ attempted: number; delivered: number; failed: number }> {
  const due = await pool.query<{ id: string; url: string; secret: string; payload: unknown; attempts: number }>(
    `SELECT d.id::text, s.url, s.secret, d.payload, d.attempts
       FROM webhook_deliveries d JOIN webhook_subscriptions s ON s.id = d.subscription_id
      WHERE d.status = 'pending' AND d.next_attempt_at <= $1 AND s.disabled_at IS NULL
      ORDER BY d.next_attempt_at LIMIT $2`,
    [now(), DELIVERY_BATCH],
  );
  let delivered = 0;
  let failed = 0;
  for (const d of due.rows) {
    const body = JSON.stringify(d.payload);
    const at = now();
    const t = Math.floor(at.getTime() / 1000);
    const payload = d.payload as { id: string; type: string };
    const result = await post(d.url, body, {
      "Content-Type": "application/json",
      "Pactwright-Event-Id": payload.id,
      "Pactwright-Event-Type": payload.type,
      "Pactwright-Signature": signWebhook(d.secret, t, body),
    });
    const attempts = d.attempts + 1;
    const next = afterAttempt(result, attempts, at);
    if (next.status === "delivered") delivered++;
    if (next.status === "failed") failed++;
    await pool.query(
      `UPDATE webhook_deliveries SET status = $2, attempts = $3, last_status = $4, last_error = $5,
              next_attempt_at = coalesce($6, next_attempt_at), delivered_at = CASE WHEN $2 = 'delivered' THEN $7 ELSE delivered_at END
        WHERE id = $1`,
      [d.id, next.status, attempts, next.lastStatus, next.lastError, next.nextAttemptAt, at],
    );
  }
  return { attempted: due.rows.length, delivered, failed };
}
