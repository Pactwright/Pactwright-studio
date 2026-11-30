/**
 * When the money in an escrow pact can be returned to the buyer, and by whom. ADR-021.
 *
 * This is the contract's `release` rule (pactwright-contracts `lifecycle.rs`, ARCHITECTURE §4) restated in
 * TypeScript, so Studio can say what the chain will answer *before* asking it. It decides what to ask, never
 * what to send: the page and the route still simulate `release` on-chain, because the index can be hours
 * behind the chain.
 *
 * The comparisons are strict, as in the contract: at `ledger == verdict_deadline` a verdict can still be
 * recorded, so release on silence opens one ledger later.
 *
 * Pure functions only: no database, no RPC, no clock.
 */
import type { PactRow } from "@/lib/types";

/** Why the contract allows `release`. Same three reasons as its `ReleaseReason`. */
export type ReleaseRule = "denied" | "silence" | "deadline";

export type ReleaseWindow =
  /** Exact-refund pacts hold no escrow: a refund comes from the seller's RefundVault, not from `release`. */
  | { kind: "not-escrow" }
  /** The pact reached a terminal state; nothing is left to release. */
  | { kind: "closed" }
  /** The index has no deadlines for this pact, so Studio cannot say. */
  | { kind: "unknown" }
  /** `release` would succeed now. `since` is the first ledger it could (null for a DENY: at once). */
  | { kind: "open"; rule: ReleaseRule; since: number | null }
  /** Not yet. `opensAt` is the first ledger at which `release` succeeds if nothing else happens first. */
  | { kind: "pending"; rule: ReleaseRule; opensAt: number; holder: Holder };

/** Who can still move the money before release opens, and how. */
export type Holder =
  /** Waiting for the verifier's verdict (`record_verdict`), until the verdict deadline. */
  | "verifier"
  /** The seller may `settle` (an ALLOW, or silence = pay), until the settle deadline. */
  | "seller";

export type ReleaseInput = Pick<
  PactRow,
  "mode" | "state" | "metered" | "silence" | "verdict_deadline" | "settle_deadline"
>;

const TERMINAL = new Set(["settled", "released", "refunded", "paid"]);

export function releaseWindow(pact: ReleaseInput, ledger: number): ReleaseWindow {
  if (pact.mode !== "escrow") return { kind: "not-escrow" };
  if (TERMINAL.has(pact.state)) return { kind: "closed" };
  if (pact.state === "denied") return { kind: "open", rule: "denied", since: null };

  const verdict = pact.verdict_deadline;
  const settle = pact.settle_deadline;
  if (settle == null || (pact.state === "funded" && verdict == null)) return { kind: "unknown" };

  // `(Funded ∨ Allowed) ∧ now > settle_deadline` — checked first, as the contract does.
  if (ledger > settle) return { kind: "open", rule: "deadline", since: settle + 1 };

  if (pact.state === "allowed") {
    return { kind: "pending", rule: "deadline", opensAt: settle + 1, holder: "seller" };
  }

  // Funded from here on.
  const silenceRefunds = !pact.metered && pact.silence === "refund";
  if (silenceRefunds) {
    if (ledger > verdict!) return { kind: "open", rule: "silence", since: verdict! + 1 };
    return { kind: "pending", rule: "silence", opensAt: verdict! + 1, holder: "verifier" };
  }

  // Silence = pay, or metered: nothing but the settle deadline frees the money. Until the verdict
  // deadline the verifier may still answer; after it, only the seller can move the money.
  const holder: Holder = !pact.metered && ledger <= verdict! ? "verifier" : "seller";
  return { kind: "pending", rule: "deadline", opensAt: settle + 1, holder };
}

/** The sentence a page shows for why `release` is open, from the rule the contract will apply. */
export function ruleReason(rule: ReleaseRule): string {
  switch (rule) {
    case "denied":
      return "The verifier denied the delivery, so the whole amount goes back to the buyer.";
    case "silence":
      return "No verdict arrived before the verdict deadline, and this pact's policy for silence is to refund the buyer.";
    case "deadline":
      return "The settle deadline passed without the seller settling, so the whole amount goes back to the buyer.";
  }
}

/** Testnet and pubnet both aim for ~5 s per ledger; used only when the RPC gives no close time. */
export const NOMINAL_LEDGER_SECONDS = 5;

/** A deadline as a person reads it: passed or not, how far, and roughly when. */
export interface DeadlineReading {
  ledger: number;
  /** True once `release`/`settle` rules treat it as over (`now > deadline`). */
  passed: boolean;
  /** Ledgers between now and the deadline, always ≥ 0. */
  ledgersAway: number;
  /** Rough wall-clock distance, or null when Studio has no current ledger to measure from. */
  approx: string | null;
}

export function readDeadline(deadline: number, now: number | null, secondsPerLedger = NOMINAL_LEDGER_SECONDS): DeadlineReading {
  if (now == null) return { ledger: deadline, passed: false, ledgersAway: 0, approx: null };
  const passed = now > deadline;
  const ledgersAway = Math.abs(deadline - now);
  return { ledger: deadline, passed, ledgersAway, approx: approxDuration(ledgersAway * secondsPerLedger) };
}

/** "about 32 days", "about 4 hours", "under a minute". Never more precise than a ledger estimate allows. */
export function approxDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "an unknown time";
  if (seconds < 60) return "under a minute";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `about ${plural(minutes, "minute")}`;
  const hours = Math.round(seconds / 3600);
  if (hours < 48) return `about ${plural(hours, "hour")}`;
  const days = Math.round(seconds / 86400);
  if (days < 730) return `about ${plural(days, "day")}`;
  return `about ${plural(Math.round(days / 365), "year")}`;
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}

/** How the stellar CLI is told which network to use: by name for the public ones, by address for a local one. */
export type CliNetwork = "testnet" | "pubnet" | { rpcUrl: string; passphrase: string };

/** The network a chain configuration points at, in the form `releaseCommand` takes. */
export function cliNetwork(env: NodeJS.ProcessEnv, config: { rpcUrl: string; networkPassphrase: string }): CliNetwork {
  const name = env.STELLAR_NETWORK?.trim();
  if (name === "pubnet") return "pubnet";
  if (name === "local") return { rpcUrl: config.rpcUrl, passphrase: config.networkPassphrase };
  return "testnet";
}

/** The CLI command that does the same thing without Studio, for the page's self-serve path. */
export function releaseCommand(pactContractId: string, pactId: string, network: CliNetwork): string {
  const where =
    typeof network === "string" ? `--network ${network}` : `--rpc-url ${network.rpcUrl} --network-passphrase "${network.passphrase}"`;
  return `stellar contract invoke --id ${pactContractId} ${where} --source <your-key> -- release --pact_id ${pactId}`;
}
