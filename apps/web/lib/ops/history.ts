/**
 * Append-only ops probe runs for history, duration tracking, and alert deduplication.
 * ROADMAP XC-03, S-10, S-43, #47.
 */
import type { Pool } from "pg";
import { db } from "@/lib/db";
import type { ProbeResult } from "./monitoring";
import type { WebhookDeliveryResult } from "./webhook";

/** Postgres advisory lock held while an alert is on its way, so that two checks don't send it twice. */
export const ALERT_LOCK_KEY = 849204821;

export interface EnrichedProbeResult extends ProbeResult {
  unhealthySince?: string;
  alertCount?: number;
}

/**
 * Records probe runs to the database and calculates unhealthySince and alertCount, the length of the streak.
 */
export async function recordProbeHistory(
  probes: ProbeResult[],
  pool = db()
): Promise<EnrichedProbeResult[]> {
  const client = await pool.connect();
  try {
    const enrichedProbes: EnrichedProbeResult[] = [];

    for (const probe of probes) {
      // 1. Record the current probe run
      await client.query(
        `INSERT INTO ops_probe_runs (signal, value, threshold, healthy, alert, recorded_at)
         VALUES ($1, $2, $3, $4, $5, now())`,
        [
          probe.name,
          probe.value ?? null,
          probe.threshold ?? null,
          probe.ok,
          probe.alert ?? null,
        ]
      );

      // 2. Query history to find unhealthy streak and first-seen time
      if (!probe.ok) {
        // Find the last healthy run for this signal
        const lastHealthyRes = await client.query<{ recorded_at: Date }>(
          `SELECT recorded_at FROM ops_probe_runs
           WHERE signal = $1 AND healthy = true
           ORDER BY recorded_at DESC LIMIT 1`,
          [probe.name]
        );
        const lastHealthyAt = lastHealthyRes.rows[0]?.recorded_at ?? new Date(0);

        // Find the first unhealthy run after the last healthy run (unhealthySince)
        const streakRes = await client.query<{ first_unhealthy: Date; alert_count: string }>(
          `SELECT MIN(recorded_at) as first_unhealthy, COUNT(*) as alert_count
           FROM ops_probe_runs
           WHERE signal = $1 AND healthy = false AND recorded_at > $2`,
          [probe.name, lastHealthyAt]
        );

        const unhealthySince = streakRes.rows[0]?.first_unhealthy
          ? new Date(streakRes.rows[0].first_unhealthy).toISOString()
          : new Date().toISOString();
        const alertCount = streakRes.rows[0]?.alert_count
          ? parseInt(streakRes.rows[0].alert_count, 10)
          : 1;

        enrichedProbes.push({
          ...probe,
          unhealthySince,
          alertCount,
        });
      } else {
        enrichedProbes.push(probe);
      }
    }

    return enrichedProbes;
  } finally {
    client.release();
  }
}

/** The failing checks of a signal since it last passed: one streak. `r` is the row looked at. */
const IN_CURRENT_STREAK = `r.signal = ANY($1) AND NOT r.healthy
  AND r.recorded_at > coalesce(
        (SELECT max(h.recorded_at) FROM ops_probe_runs h WHERE h.signal = r.signal AND h.healthy),
        '-infinity'::timestamptz)`;

/**
 * Calls `send` unless an alert about every one of these failing signals has already arrived since they began
 * to fail. Only a delivered alert counts, so one that got lost is sent again by the next check. Returns what
 * `send` returned, or undefined when nothing had to be sent.
 *
 * The health check is public, so two of them can run at once. The lock lets one send; the other one leaves it
 * to that one, and if it fails, the next check tries again.
 */
export async function alertOnce(
  signals: string[],
  send: () => Promise<WebhookDeliveryResult>,
  pool?: Pool
): Promise<WebhookDeliveryResult | undefined> {
  let sent: WebhookDeliveryResult | undefined;
  try {
    const client = await (pool ?? db()).connect();
    try {
      await client.query("BEGIN");
      const lock = await client.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_xact_lock($1) AS acquired",
        [ALERT_LOCK_KEY]
      );
      if (lock.rows[0]?.acquired) {
        const told = await client.query<{ signal: string }>(
          `SELECT DISTINCT r.signal FROM ops_probe_runs r
           WHERE ${IN_CURRENT_STREAK} AND r.alert_delivered_at IS NOT NULL`,
          [signals]
        );
        const known = new Set(told.rows.map((row) => row.signal));
        if (signals.some((signal) => !known.has(signal))) {
          sent = await send();
          if (sent.delivered) {
            await client.query(
              `UPDATE ops_probe_runs r SET alert_delivered_at = now()
               WHERE ${IN_CURRENT_STREAK} AND r.alert_delivered_at IS NULL`,
              [signals]
            );
          }
        }
      }
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error("Alert history could not be read or written:", err);
    // Without the history nobody knows whether this alert arrived. One too many is better than none.
    sent ??= await send();
  }
  return sent;
}
