/**
 * The public status page's data: what each health probe last measured, and how it has done recently.
 *
 * It reads `ops_probe_runs`, which `/api/ops/health` appends to each time it is called. So this is a record
 * of checks that ran, not continuous monitoring: a quiet stretch means nothing asked, not that everything
 * was fine. The page says when the last check was and flags a record that has gone stale.
 */
import { db } from "@/lib/db";

export const STATUS_WINDOW_DAYS = 14;
/** Past this, the page says its own record is out of date. Twice the worst sync gap measured (S-10). */
export const STALE_AFTER_MS = 16 * 60 * 60_000;

/** The probes as a visitor should read them. An unknown signal falls back to its own name. */
export const SIGNAL_NAMES: Record<string, { label: string; meaning: string }> = {
  indexer_lag: { label: "Indexing", meaning: "How far Studio's copy is behind the chain." },
  pending_certificates: { label: "Receipt anchoring", meaning: "Receipts waiting to be anchored on-chain." },
  anchor_verification: { label: "Anchored proofs", meaning: "A sampled proof is re-checked against the chain after each anchor." },
  verifier_error_rate: { label: "Verifier", meaning: "The share of verdict requests the verifier failed." },
  sponsor_balance: { label: "Fee account", meaning: "The balance of the account that pays network fees." },
  canary: { label: "Live purchase", meaning: "Every six hours a real testnet pact is bought, its receipt checked and a verdict signed." },
};

export interface SignalStatus {
  signal: string;
  label: string;
  meaning: string;
  healthy: boolean;
  lastChecked: Date;
  /** Checks in the window, and how many passed. */
  runs: number;
  passed: number;
  /** One entry per day of the window, oldest first: null when no check ran that day. */
  days: (DayStatus | null)[];
  /** When the current failure began, if it is failing now. */
  failingSince: Date | null;
}

export interface DayStatus {
  date: string;
  runs: number;
  passed: number;
}

export type StatusView =
  | { kind: "unavailable" }
  /** No probe has ever been recorded: a new deployment, or nothing calls the health check. */
  | { kind: "empty" }
  | { kind: "status"; signals: SignalStatus[]; lastChecked: Date; stale: boolean; allHealthy: boolean; windowDays: number };

interface LatestRow {
  signal: string;
  healthy: boolean;
  recorded_at: Date;
}
interface DayRow {
  signal: string;
  day: string;
  runs: number;
  passed: number;
}
interface StreakRow {
  signal: string;
  failing_since: Date | null;
}

export async function readStatus(now: Date = new Date()): Promise<StatusView> {
  let latest: LatestRow[];
  let days: DayRow[];
  let streaks: StreakRow[];
  try {
    const pool = db();
    [latest, days, streaks] = await Promise.all([
      pool
        .query<LatestRow>(
          `SELECT DISTINCT ON (signal) signal, healthy, recorded_at
             FROM ops_probe_runs ORDER BY signal, recorded_at DESC`,
        )
        .then((r) => r.rows),
      pool
        .query<DayRow>(
          `SELECT signal, to_char(recorded_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
                  count(*)::int AS runs, count(*) FILTER (WHERE healthy)::int AS passed
             FROM ops_probe_runs
            WHERE recorded_at >= $1
            GROUP BY signal, day`,
          [new Date(now.getTime() - STATUS_WINDOW_DAYS * 86_400_000)],
        )
        .then((r) => r.rows),
      // For a signal failing now: the first failure after its last pass.
      pool
        .query<StreakRow>(
          `SELECT r.signal, min(r.recorded_at) AS failing_since
             FROM ops_probe_runs r
            WHERE NOT r.healthy
              AND r.recorded_at > coalesce(
                    (SELECT max(h.recorded_at) FROM ops_probe_runs h WHERE h.signal = r.signal AND h.healthy),
                    '-infinity'::timestamptz)
            GROUP BY r.signal`,
        )
        .then((r) => r.rows),
    ]);
  } catch (err) {
    console.error("status page: probe history unreadable:", err instanceof Error ? err.message : err);
    return { kind: "unavailable" };
  }
  return summarizeStatus(latest, days, streaks, now);
}

/** Pure: shapes the three result sets. Exported for tests. */
export function summarizeStatus(latest: LatestRow[], days: DayRow[], streaks: StreakRow[], now: Date): StatusView {
  if (latest.length === 0) return { kind: "empty" };

  const window = Array.from({ length: STATUS_WINDOW_DAYS }, (_, i) => {
    const d = new Date(now.getTime() - (STATUS_WINDOW_DAYS - 1 - i) * 86_400_000);
    return d.toISOString().slice(0, 10);
  });
  const byDay = new Map(days.map((d) => [`${d.signal}|${d.day}`, d]));
  const failing = new Map(streaks.map((s) => [s.signal, s.failing_since ? new Date(s.failing_since) : null]));

  const signals = latest
    .map((row): SignalStatus => {
      const name = SIGNAL_NAMES[row.signal] ?? { label: row.signal, meaning: "" };
      const cells = window.map((date) => {
        const d = byDay.get(`${row.signal}|${date}`);
        return d ? { date, runs: Number(d.runs), passed: Number(d.passed) } : null;
      });
      const counted = cells.filter((c): c is DayStatus => c !== null);
      return {
        signal: row.signal,
        label: name.label,
        meaning: name.meaning,
        healthy: row.healthy,
        lastChecked: new Date(row.recorded_at),
        runs: counted.reduce((n, c) => n + c.runs, 0),
        passed: counted.reduce((n, c) => n + c.passed, 0),
        days: cells,
        failingSince: row.healthy ? null : (failing.get(row.signal) ?? new Date(row.recorded_at)),
      };
    })
    .sort((a, b) => Number(a.healthy) - Number(b.healthy) || a.label.localeCompare(b.label));

  const lastChecked = signals.reduce((max, s) => (s.lastChecked > max ? s.lastChecked : max), new Date(0));
  return {
    kind: "status",
    signals,
    lastChecked,
    stale: now.getTime() - lastChecked.getTime() > STALE_AFTER_MS,
    allHealthy: signals.every((s) => s.healthy),
    windowDays: STATUS_WINDOW_DAYS,
  };
}
