/**
 * Everything the pact page's deadline clock renders from, gathered once on the server. ADR-021.
 *
 * Each source can fail on its own — no RPC configured, RPC down, simulation refused — and each failure is a
 * state with its own sentence rather than a thrown error, because the rest of the pact page is still worth
 * showing when the chain is unreachable.
 */
import { readDeadline, releaseCommand, releaseWindow, type DeadlineReading, type ReleaseWindow } from "@/lib/release";
import {
  checkRelease,
  currentLedger,
  sponsorConfig,
  tryChainConfig,
  type BuildRelease,
  type LedgerGap,
  type LedgerReading,
  type ReleaseCheck,
} from "@/lib/release-chain";
import type { PactRow } from "@/lib/types";

export type ClockPact = Pick<
  PactRow,
  "pact_id" | "mode" | "state" | "metered" | "silence" | "verdict_deadline" | "settle_deadline" | "cap" | "buyer"
>;

export interface ReleaseView {
  /** The chain's current ledger, or why Studio could not read it. */
  ledger: { ok: true; reading: LedgerReading } | { ok: false; gap: LedgerGap };
  verdict: DeadlineReading | null;
  settle: DeadlineReading | null;
  /** By the index and the current ledger. Null when the ledger is unknown and the state alone cannot say. */
  window: ReleaseWindow | null;
  /** Asked of the chain only when `window` says open, because only then is there something to offer. */
  check: ReleaseCheck | null;
  /** Whether this Studio can pay the fee for a visitor. */
  sponsored: boolean;
  /** The self-serve command, when the chain is configured. */
  command: string | null;
}

export async function readReleaseView(
  pact: ClockPact,
  deps: { env?: NodeJS.ProcessEnv; build?: BuildRelease; now?: number } = {},
): Promise<ReleaseView> {
  const env = deps.env ?? process.env;
  const chain = tryChainConfig(env);
  const network = env.STELLAR_NETWORK?.trim() === "pubnet" ? "pubnet" : "testnet";
  const sponsored = sponsorConfig(env) !== null;

  let ledger: ReleaseView["ledger"];
  if (!chain.ok) ledger = { ok: false, gap: "not-connected" };
  else {
    const read = await currentLedger(chain.config, deps.now);
    if (read.ok) ledger = { ok: true, reading: read.ledger };
    else {
      console.warn("release clock: ledger unreadable:", read.reason);
      ledger = { ok: false, gap: "no-answer" };
    }
  }

  const now = ledger.ok ? ledger.reading.sequence : null;
  const rate = ledger.ok ? ledger.reading.secondsPerLedger : undefined;
  const verdict = pact.verdict_deadline != null ? readDeadline(pact.verdict_deadline, now, rate) : null;
  const settle = pact.settle_deadline != null ? readDeadline(pact.settle_deadline, now, rate) : null;

  // Without a ledger, only answers that don't depend on time can be given.
  let window: ReleaseWindow | null;
  if (now != null) window = releaseWindow(pact, now);
  else {
    const timeless = releaseWindow(pact, 0);
    window = timeless.kind === "not-escrow" || timeless.kind === "closed" || (timeless.kind === "open" && timeless.rule === "denied") ? timeless : null;
  }

  let check: ReleaseCheck | null = null;
  if (window?.kind === "open" && chain.ok) {
    check = await checkRelease(chain.config, pact.pact_id, deps.build).catch((err: unknown) => ({
      kind: "unreachable" as const,
      reason: err instanceof Error ? err.message : String(err),
    }));
    if (check.kind === "unreachable") console.warn("release clock: simulation unreachable:", check.reason);
  }

  return {
    ledger,
    verdict,
    settle,
    window,
    check,
    sponsored,
    command: chain.ok ? releaseCommand(chain.config.pactContractId, pact.pact_id, network) : null,
  };
}
