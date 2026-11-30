/**
 * What the index says about outcomes: for the whole network (`/stats`) or one seller (`/seller/<address>`).
 *
 * Everything here is counted from rows the indexer wrote, so it is a statement about what Studio has
 * indexed, not about the chain: a pact opened since the last sync is missing, and an exact-refund pact that
 * never touched the contract may not be here at all (ROADMAP S-02). The pages say so.
 *
 * Durations are in ledgers because that is what an event carries; `pact_events` has no timestamp. A page
 * turns ledgers into "about N minutes" and keeps the ledger count beside it.
 */
import { db } from "@/lib/db";
import type { Mode, PactState } from "@/lib/types";

export interface OutcomeRow {
  mode: Mode;
  state: PactState;
  pacts: number;
  /** Decimal USDC strings, exact. */
  cap: string;
  toSeller: string;
  toBuyer: string;
}

export interface Timing {
  /** Pacts that have both events, so the median is over this many. */
  sample: number;
  /** Median ledgers between the two events; null when the sample is empty. */
  medianLedgers: number | null;
}

export interface Stats {
  outcomes: OutcomeRow[];
  totals: {
    pacts: number;
    /** Terminal: settled, released, paid or refunded. */
    closed: number;
    /** Escrow pacts still holding money. */
    inEscrow: number;
    inEscrowAmount: string;
    paidToSellers: string;
    returnedToBuyers: string;
    /** Closed pacts where the buyer got everything back (released or refunded). */
    fullyReturned: number;
  };
  verdicts: { total: number; allowed: number; denied: number };
  toVerdict: Timing;
  toClose: Timing;
}

const TERMINAL: readonly PactState[] = ["settled", "released", "paid", "refunded"];
const HOLDING: readonly PactState[] = ["funded", "allowed", "denied"];
const RETURNED: readonly PactState[] = ["released", "refunded"];

/** `seller` narrows every number to one seller's pacts; omitted, it is the whole index. */
export async function readStats(seller?: string): Promise<Stats> {
  const pool = db();
  const where = seller ? "WHERE p.seller = $1" : "";
  const and = seller ? "AND p.seller = $1" : "";
  const params = seller ? [seller] : [];

  const [byState, verdictSplit, timing] = await Promise.all([
    pool.query<{ mode: Mode; state: PactState; pacts: number; cap: string; to_seller: string; to_buyer: string }>(
      `SELECT p.mode, p.state, count(*)::int AS pacts,
              coalesce(sum(p.cap), 0)::text AS cap,
              coalesce(sum(p.to_seller), 0)::text AS to_seller,
              coalesce(sum(p.to_buyer), 0)::text AS to_buyer
         FROM pacts p ${where}
        GROUP BY p.mode, p.state
        ORDER BY p.mode, p.state`,
      params,
    ),
    pool.query<{ total: number; allowed: number }>(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE e.data->>'verdict' = '1')::int AS allowed
         FROM pact_events e JOIN pacts p USING (pact_id)
        WHERE e.stage = 'verdict' ${and}`,
      params,
    ),
    pool.query<{ verdict_sample: number; verdict_median: number | string | null; close_sample: number; close_median: number | string | null }>(
      `WITH opened AS (SELECT pact_id, min(ledger) AS l FROM pact_events WHERE stage = 'opened' AND ledger IS NOT NULL GROUP BY pact_id),
            verdict AS (SELECT pact_id, min(ledger) AS l FROM pact_events WHERE stage = 'verdict' AND ledger IS NOT NULL GROUP BY pact_id),
            closed AS (SELECT pact_id, min(ledger) AS l FROM pact_events
                        WHERE stage IN ('settled', 'released', 'meter_closed') AND ledger IS NOT NULL GROUP BY pact_id)
       SELECT count(verdict.l)::int AS verdict_sample,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY verdict.l - opened.l) FILTER (WHERE verdict.l IS NOT NULL) AS verdict_median,
              count(closed.l)::int AS close_sample,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY closed.l - opened.l) FILTER (WHERE closed.l IS NOT NULL) AS close_median
         FROM opened
         JOIN pacts p USING (pact_id)
         LEFT JOIN verdict USING (pact_id)
         LEFT JOIN closed USING (pact_id)
        ${where}`,
      params,
    ),
  ]);

  return summarize(byState.rows, verdictSplit.rows[0], timing.rows[0]);
}

/** Pure: turns the three result sets into the numbers a page shows. Exported for tests. */
export function summarize(
  rows: { mode: Mode; state: PactState; pacts: number; cap: string; to_seller: string; to_buyer: string }[],
  verdictSplit: { total: number; allowed: number } | undefined,
  timing:
    | { verdict_sample: number; verdict_median: number | string | null; close_sample: number; close_median: number | string | null }
    | undefined,
): Stats {
  const outcomes: OutcomeRow[] = rows.map((r) => ({
    mode: r.mode,
    state: r.state,
    pacts: Number(r.pacts),
    cap: r.cap,
    toSeller: r.to_seller,
    toBuyer: r.to_buyer,
  }));

  const count = (pick: (o: OutcomeRow) => boolean) => outcomes.filter(pick).reduce((n, o) => n + o.pacts, 0);
  const sum = (pick: (o: OutcomeRow) => boolean, field: "cap" | "toSeller" | "toBuyer") =>
    fromStroops(outcomes.filter(pick).reduce((n, o) => n + toStroops(o[field]), 0n));

  const total = Number(verdictSplit?.total ?? 0);
  const allowed = Number(verdictSplit?.allowed ?? 0);
  const holding = (o: OutcomeRow) => o.mode === "escrow" && HOLDING.includes(o.state);

  return {
    outcomes,
    totals: {
      pacts: count(() => true),
      closed: count((o) => TERMINAL.includes(o.state)),
      inEscrow: count(holding),
      inEscrowAmount: sum(holding, "cap"),
      paidToSellers: sum(() => true, "toSeller"),
      returnedToBuyers: sum(() => true, "toBuyer"),
      fullyReturned: count((o) => RETURNED.includes(o.state)),
    },
    verdicts: { total, allowed, denied: total - allowed },
    toVerdict: readTiming(timing?.verdict_sample, timing?.verdict_median),
    toClose: readTiming(timing?.close_sample, timing?.close_median),
  };
}

function readTiming(sample: number | undefined, median: number | string | null | undefined): Timing {
  const n = Number(sample ?? 0);
  const m = median == null ? NaN : Number(median);
  return { sample: n, medianLedgers: n > 0 && Number.isFinite(m) && m >= 0 ? m : null };
}

/** "12.3400000" → 123400000n. Exact: amounts never pass through a float. */
export function toStroops(decimal: string | null | undefined): bigint {
  if (!decimal) return 0n;
  const negative = decimal.startsWith("-");
  const [whole, frac = ""] = decimal.replace("-", "").split(".");
  const value = BigInt(whole || "0") * 10_000_000n + BigInt(frac.padEnd(7, "0").slice(0, 7) || "0");
  return negative ? -value : value;
}

export function fromStroops(stroops: bigint): string {
  const abs = stroops < 0n ? -stroops : stroops;
  return `${stroops < 0n ? "-" : ""}${abs / 10_000_000n}.${(abs % 10_000_000n).toString().padStart(7, "0")}`;
}

/** A share as a whole percentage, or null when there is nothing to divide by. */
export function percent(part: number, whole: number): number | null {
  if (!(whole > 0)) return null;
  return Math.round((part / whole) * 100);
}

/** The share of settled money that went back to buyers, from exact amounts. */
export function returnedShare(stats: Stats): number | null {
  const paid = toStroops(stats.totals.paidToSellers);
  const back = toStroops(stats.totals.returnedToBuyers);
  const all = paid + back;
  if (all <= 0n) return null;
  return Number((back * 1000n) / all) / 10;
}

/**
 * Below this many closed pacts a rate is noise: one refund out of three reads as "33% refunded". The seller
 * page and the badge show counts under the line and rates only at or above it.
 */
export const MIN_SAMPLE = 10;

export interface Reputation {
  /** Whether there is enough history to show rates at all. */
  rated: boolean;
  closed: number;
  /** Closed pacts where the buyer got everything back, as a share of closed pacts. */
  fullRefundRate: number | null;
  /** ALLOW verdicts as a share of verdicts; null when no verdict has been recorded. */
  approvalRate: number | null;
  medianLedgersToClose: number | null;
}

export function reputationOf(stats: Stats): Reputation {
  const rated = stats.totals.closed >= MIN_SAMPLE;
  return {
    rated,
    closed: stats.totals.closed,
    fullRefundRate: rated ? percent(stats.totals.fullyReturned, stats.totals.closed) : null,
    approvalRate: rated ? percent(stats.verdicts.allowed, stats.verdicts.total) : null,
    medianLedgersToClose: stats.toClose.medianLedgers,
  };
}
