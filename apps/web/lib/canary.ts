/**
 * The live canary's runs (ROADMAP S-30, Kit K-27). `pactwright canary` posts each run here; Studio keeps
 * the detail in `ops_canary_runs` and the pass/fail in `ops_probe_runs` as the `canary` signal, so
 * `/status` shows it beside the other checks, plus a line for the last live purchase.
 *
 * The body comes from a caller holding `CRON_SECRET`, but it is still checked field by field: what is
 * stored here is shown on a public page.
 */
import { db } from "@/lib/db";

export const CANARY_STAGES = ["offer", "buy", "receipt", "evidence", "verdict", "sweep"] as const;
export type CanaryStage = (typeof CANARY_STAGES)[number];

export interface CanaryRun {
  ok: boolean;
  failedAt: CanaryStage | null;
  error: string | null;
  pactId: string | null;
  paymentTx: string | null;
  verdict: "ALLOW" | "DENY" | null;
  /** The envelope's sha256, from the verifier's reference. */
  envelopeSha256: string | null;
  swept: boolean | null;
  durationMs: number;
  startedAt: Date;
}

const HEX64 = /^[0-9a-f]{64}$/;
const MAX_ERROR = 300;
const MAX_DURATION_MS = 60 * 60 * 1000;

/** Validates a posted run. Returns the run, or the list of what is wrong with it. Pure. */
export function parseCanaryRun(body: unknown): { run: CanaryRun } | { problems: string[] } {
  const b = (typeof body === "object" && body !== null ? body : {}) as Record<string, unknown>;
  const problems: string[] = [];
  const hex = (key: string): string | null => {
    const v = b[key];
    if (v === undefined || v === null) return null;
    if (typeof v !== "string" || !HEX64.test(v.toLowerCase())) {
      problems.push(`${key} must be 64 hexadecimal characters`);
      return null;
    }
    return v.toLowerCase();
  };

  if (typeof b.ok !== "boolean") problems.push("ok must be true or false");
  const failedAt = b.failedAt === undefined || b.failedAt === null ? null : (b.failedAt as CanaryStage);
  if (failedAt !== null && !CANARY_STAGES.includes(failedAt)) problems.push(`failedAt must be one of ${CANARY_STAGES.join(", ")}`);
  if (b.ok === true && failedAt !== null) problems.push("a run that failed at a step is not ok");
  if (b.ok === false && failedAt === null) problems.push("a failed run names the step it failed at");
  const error = typeof b.error === "string" ? b.error.slice(0, MAX_ERROR) : null;
  const pactId = hex("pactId");
  const paymentTx = hex("paymentTx");
  const verdict = b.verdict === undefined || b.verdict === null ? null : b.verdict;
  if (verdict !== null && verdict !== "ALLOW" && verdict !== "DENY") problems.push("verdict must be ALLOW or DENY");
  let envelopeSha256: string | null = null;
  if (typeof b.envelopeRef === "string") {
    const m = /sha256=([0-9a-f]{64})/i.exec(b.envelopeRef);
    if (m) envelopeSha256 = m[1]!.toLowerCase();
    else problems.push("envelopeRef has no sha256");
  }
  const swept = typeof b.swept === "boolean" ? b.swept : null;
  const durationMs = b.durationMs;
  if (typeof durationMs !== "number" || !Number.isInteger(durationMs) || durationMs < 0 || durationMs > MAX_DURATION_MS) {
    problems.push("durationMs must be a whole number of milliseconds, under an hour");
  }
  const startedAt = typeof b.startedAt === "string" ? new Date(b.startedAt) : new Date(NaN);
  if (Number.isNaN(startedAt.getTime())) problems.push("startedAt must be an ISO date");
  if (b.ok === true && (!pactId || verdict !== "ALLOW")) problems.push("an ok run has a pact id and an ALLOW verdict");

  if (problems.length) return { problems };
  return {
    run: {
      ok: b.ok as boolean,
      failedAt,
      error,
      pactId,
      paymentTx,
      verdict: verdict as CanaryRun["verdict"],
      envelopeSha256,
      swept,
      durationMs: durationMs as number,
      startedAt,
    },
  };
}

/** Stores a run, and its pass/fail as the `canary` probe signal, in one transaction. */
export async function recordCanaryRun(run: CanaryRun, pool = db()): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO ops_canary_runs (ok, failed_at, error, pact_id, payment_tx, verdict, envelope_ref, swept, duration_ms, started_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [run.ok, run.failedAt, run.error, run.pactId, run.paymentTx, run.verdict, run.envelopeSha256, run.swept, run.durationMs, run.startedAt],
    );
    await client.query(
      `INSERT INTO ops_probe_runs (signal, value, threshold, healthy, alert, recorded_at) VALUES ('canary', $1, null, $2, $3, now())`,
      [run.durationMs, run.ok, run.ok ? null : `canary failed at ${run.failedAt}: ${run.error ?? "no detail"}`],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface LastCanary {
  ok: boolean;
  failedAt: string | null;
  error: string | null;
  pactId: string | null;
  paymentTx: string | null;
  verdict: string | null;
  envelopeSha256: string | null;
  recordedAt: Date;
  /** The last run that passed, when the latest did not. */
  lastPassAt: Date | null;
}

/** The latest run, or null when none was recorded. Throws when the database cannot be read. */
export async function readLastCanary(pool = db()): Promise<LastCanary | null> {
  const res = await pool.query<{
    ok: boolean; failed_at: string | null; error: string | null; pact_id: string | null; payment_tx: string | null;
    verdict: string | null; envelope_ref: string | null; recorded_at: Date; last_pass: Date | null;
  }>(
    `SELECT r.ok, r.failed_at, r.error, r.pact_id, r.payment_tx, r.verdict, r.envelope_ref, r.recorded_at,
            (SELECT max(p.recorded_at) FROM ops_canary_runs p WHERE p.ok) AS last_pass
       FROM ops_canary_runs r ORDER BY r.recorded_at DESC LIMIT 1`,
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    ok: row.ok,
    failedAt: row.failed_at,
    error: row.error,
    pactId: row.pact_id,
    paymentTx: row.payment_tx,
    verdict: row.verdict,
    envelopeSha256: row.envelope_ref,
    recordedAt: new Date(row.recorded_at),
    lastPassAt: row.ok ? null : row.last_pass ? new Date(row.last_pass) : null,
  };
}
