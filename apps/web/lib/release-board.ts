/**
 * The data behind `/release`: every escrow pact the index still holds open, sorted into "can be released
 * now" and "opens next". ADR-021.
 *
 * This is the index's view, sorted by the contract's rule against the chain's current ledger. It decides
 * what to show, not what to send: each row links to the pact page, which asks the chain before offering a
 * button.
 */
import { db } from "@/lib/db";
import { releaseWindow, type ReleaseRule } from "@/lib/release";
import { currentLedger, tryChainConfig, type LedgerGap, type LedgerReading } from "@/lib/release-chain";
import type { PactRow } from "@/lib/types";

/** Enough for any honest backlog; past it the page says it is showing the first part. */
export const BOARD_LIMIT = 500;

export type BoardPact = Pick<
  PactRow,
  "pact_id" | "mode" | "state" | "metered" | "silence" | "verdict_deadline" | "settle_deadline" | "cap" | "buyer" | "seller" | "created_at"
>;

export interface OpenRow {
  pact: BoardPact;
  rule: ReleaseRule;
  since: number | null;
}

export interface PendingRow {
  pact: BoardPact;
  rule: ReleaseRule;
  opensAt: number;
}

export type BoardView =
  | { kind: "unavailable" }
  | {
      kind: "board";
      /** `gap` is null only for an empty board, where the ledger was never needed. */
      ledger: { ok: true; reading: LedgerReading } | { ok: false; gap: LedgerGap | null };
      open: OpenRow[];
      pending: PendingRow[];
      /** Rows the ledger can't sort: no ledger, or no deadlines indexed. Shown, never dropped. */
      unsorted: BoardPact[];
      total: number;
      truncated: boolean;
    };

export async function loadEscrowPacts(): Promise<BoardPact[]> {
  const { rows } = await db().query<BoardPact>(
    `SELECT pact_id, mode, state, metered, silence, verdict_deadline, settle_deadline, cap, buyer, seller, created_at
       FROM pacts
      WHERE mode = 'escrow' AND state IN ('funded', 'allowed', 'denied')
      ORDER BY created_at ASC, pact_id ASC
      LIMIT $1`,
    [BOARD_LIMIT + 1],
  );
  return rows;
}

export async function readBoard(
  deps: { load?: () => Promise<BoardPact[]>; env?: NodeJS.ProcessEnv; now?: number } = {},
): Promise<BoardView> {
  let rows: BoardPact[];
  try {
    rows = await (deps.load ?? loadEscrowPacts)();
  } catch {
    return { kind: "unavailable" };
  }
  const truncated = rows.length > BOARD_LIMIT;
  if (truncated) rows = rows.slice(0, BOARD_LIMIT);

  const chain = tryChainConfig(deps.env ?? process.env);
  // No rows means nothing to sort: don't spend an RPC round trip to say "empty".
  let ledger: Extract<BoardView, { kind: "board" }>["ledger"];
  if (rows.length === 0) ledger = { ok: false, gap: null };
  else if (!chain.ok) ledger = { ok: false, gap: "not-connected" };
  else {
    const read = await currentLedger(chain.config, deps.now);
    if (read.ok) ledger = { ok: true, reading: read.ledger };
    else {
      console.warn("release board: ledger unreadable:", read.reason);
      ledger = { ok: false, gap: "no-answer" };
    }
  }

  return { kind: "board", ledger, total: rows.length, truncated, ...sortBoard(rows, ledger.ok ? ledger.reading.sequence : null) };
}

/** Pure: sorts rows by the contract's rule. Exported for tests. */
export function sortBoard(rows: BoardPact[], now: number | null): { open: OpenRow[]; pending: PendingRow[]; unsorted: BoardPact[] } {
  const open: OpenRow[] = [];
  const pending: PendingRow[] = [];
  const unsorted: BoardPact[] = [];

  for (const pact of rows) {
    if (now == null) {
      // A DENY is releasable whatever the ledger; everything else needs the clock.
      if (pact.state === "denied") open.push({ pact, rule: "denied", since: null });
      else unsorted.push(pact);
      continue;
    }
    const w = releaseWindow(pact, now);
    if (w.kind === "open") open.push({ pact, rule: w.rule, since: w.since });
    else if (w.kind === "pending") pending.push({ pact, rule: w.rule, opensAt: w.opensAt });
    else unsorted.push(pact);
  }

  // Longest-waiting first: a DENY (since = null) has been owed the longest by definition of "at once".
  open.sort((a, b) => (a.since ?? -Infinity) - (b.since ?? -Infinity));
  pending.sort((a, b) => a.opensAt - b.opensAt);
  return { open, pending, unsorted };
}
