/**
 * One attempt to free a pact's escrow, shared by `POST /api/pacts/{id}/release` and the button on the pact
 * page, so a program and a person get the same checks and the same answers. ADR-021.
 *
 * Order matters: the cheap refusals come first (bad id, throttled), then the chain is asked, and only a
 * call that simulated cleanly is handed to the sponsor. Nothing is ever sent on the index's word alone.
 */
import { getPactById } from "@/lib/pacts";
import { releaseCommand, releaseWindow } from "@/lib/release";
import {
  checkRelease,
  currentLedger,
  sponsorConfig,
  submitThroughSponsor,
  tryChainConfig,
  type BuildRelease,
  type ReleaseCheck,
} from "@/lib/release-chain";
import { Throttle } from "@/lib/throttle";

export type ReleaseOutcome =
  | { kind: "submitted"; txHash: string; feeStroops: number | null }
  | { kind: "bad-id" }
  | { kind: "throttled"; retryAfterSeconds: number; reason: "client" | "pact" }
  | { kind: "unknown-pact" }
  | { kind: "closed-on-chain" }
  | { kind: "not-releasable"; opensAtLedger: number | null; currentLedger: number | null }
  | { kind: "rejected"; code: number }
  | { kind: "chain-unreachable"; reason: string }
  | { kind: "no-sponsor"; command: string | null }
  | { kind: "sponsor-refused"; status: number; reason: string; retryAfterSeconds: number | null }
  | { kind: "sponsor-unreachable"; reason: string };

const PACT_ID = /^[0-9a-fA-F]{64}$/;

/** Five attempts per client per ten minutes: enough to retry a failure, not enough to make a loop useful. */
export const CLIENT_WINDOW = { limit: 5, ms: 10 * 60_000 };
/** After a submit, the pact is left alone while the transaction lands and the index catches up. */
export const PACT_LOCK_MS = 2 * 60_000;

const shared = new Throttle();

export interface AttemptDeps {
  throttle?: Throttle;
  build?: BuildRelease;
  fetchImpl?: typeof fetch;
  env?: NodeJS.ProcessEnv;
}

export async function attemptRelease(rawId: string, client: string, deps: AttemptDeps = {}): Promise<ReleaseOutcome> {
  if (!PACT_ID.test(rawId)) return { kind: "bad-id" };
  const pactId = rawId.toLowerCase();
  const throttle = deps.throttle ?? shared;
  const env = deps.env ?? process.env;

  const pactLock = throttle.locked(`pact:${pactId}`);
  if (!pactLock.ok) return { kind: "throttled", retryAfterSeconds: pactLock.retryAfterSeconds, reason: "pact" };
  const admitted = throttle.admit(`client:${client}`, CLIENT_WINDOW);
  if (!admitted.ok) return { kind: "throttled", retryAfterSeconds: admitted.retryAfterSeconds, reason: "client" };

  const chain = tryChainConfig(env);
  if (!chain.ok) return { kind: "chain-unreachable", reason: chain.reason };

  // Lock before the simulation, so two presses a second apart cannot both reach the sponsor.
  throttle.lock(`pact:${pactId}`, PACT_LOCK_MS);
  let check: ReleaseCheck;
  try {
    check = await checkRelease(chain.config, pactId, deps.build);
  } catch (err) {
    check = { kind: "unreachable", reason: err instanceof Error ? err.message : String(err) };
  }

  if (check.kind !== "releasable") {
    throttle.unlock(`pact:${pactId}`);
    switch (check.kind) {
      case "unknown-pact":
        return { kind: "unknown-pact" };
      case "closed-on-chain":
        return { kind: "closed-on-chain" };
      case "rejected":
        return { kind: "rejected", code: check.code };
      case "unreachable":
        return { kind: "chain-unreachable", reason: check.reason };
      case "not-releasable":
        return { kind: "not-releasable", ...(await whenItOpens(pactId, chain.config.rpcUrl)) };
    }
  }

  const sponsor = sponsorConfig(env);
  if (!sponsor) {
    throttle.unlock(`pact:${pactId}`);
    const network = env.STELLAR_NETWORK?.trim() === "pubnet" ? "pubnet" : "testnet";
    return { kind: "no-sponsor", command: releaseCommand(chain.config.pactContractId, pactId, network) };
  }

  const sent = await submitThroughSponsor(sponsor, check.transaction, deps.fetchImpl);
  switch (sent.kind) {
    case "submitted":
      return { kind: "submitted", txHash: sent.txHash, feeStroops: sent.feeStroops };
    case "refused":
      throttle.unlock(`pact:${pactId}`);
      return { kind: "sponsor-refused", status: sent.status, reason: sent.reason, retryAfterSeconds: sent.retryAfterSeconds };
    case "unreachable":
      // Keep the lock: the sponsor may have submitted before the answer was lost, and a second send
      // would only fail on-chain at the sponsor's expense.
      return { kind: "sponsor-unreachable", reason: sent.reason };
    case "no-sponsor":
      throttle.unlock(`pact:${pactId}`);
      return { kind: "no-sponsor", command: null };
  }
}

/** Best effort: the index's deadlines and the chain's ledger, so a "not yet" can say until when. */
async function whenItOpens(pactId: string, rpcUrl: string): Promise<{ opensAtLedger: number | null; currentLedger: number | null }> {
  // `async` wrappers so a synchronous throw (an unconfigured database) is caught like a rejected read.
  const [details, ledger] = await Promise.all([
    (async () => getPactById(pactId))().catch(() => null),
    (async () => currentLedger({ rpcUrl }))().catch(() => null),
  ]);
  const now = ledger?.ok ? ledger.ledger.sequence : null;
  if (!details) return { opensAtLedger: null, currentLedger: now };
  const window = releaseWindow(details.pact, now ?? 0);
  return { opensAtLedger: window.kind === "pending" ? window.opensAt : null, currentLedger: now };
}

/** The HTTP status each outcome answers with. One table, so the route and its documentation agree. */
export function statusOf(outcome: ReleaseOutcome): number {
  switch (outcome.kind) {
    case "submitted":
      return 200;
    case "bad-id":
      return 400;
    case "unknown-pact":
      return 404;
    case "closed-on-chain":
    case "not-releasable":
    case "rejected":
      return 409;
    case "throttled":
      return 429;
    case "sponsor-refused":
    case "sponsor-unreachable":
      return 502;
    case "chain-unreachable":
    case "no-sponsor":
      return 503;
  }
}

/** A sentence for each outcome, written for the person who pressed the button. */
export function explainOutcome(outcome: ReleaseOutcome): string {
  switch (outcome.kind) {
    case "submitted":
      return "Sent. The escrow is on its way back to the buyer; the transaction is linked below. This page shows the new state after Studio's next sync.";
    case "bad-id":
      return "That is not a pact ID. A pact ID is 64 hexadecimal characters.";
    case "throttled":
      return outcome.reason === "pact"
        ? `A release for this pact was just tried. Wait about ${outcome.retryAfterSeconds} s, then reload: it has probably landed.`
        : `Too many release attempts from here. Try again in about ${outcome.retryAfterSeconds} s.`;
    case "unknown-pact":
      return "The contract has no pact with this ID, so there is nothing to release.";
    case "closed-on-chain":
      return "Nothing to do: the chain already closed this pact. Studio's copy is behind and catches up at the next sync.";
    case "not-releasable":
      return outcome.opensAtLedger
        ? `The contract won't release this pact yet. It opens at ledger ${outcome.opensAtLedger}${outcome.currentLedger ? ` (the chain is at ${outcome.currentLedger})` : ""}.`
        : "The contract won't release this pact yet: on-chain, a deadline has not passed or a verdict let the seller settle.";
    case "rejected":
      return `The contract refused the call with error #${outcome.code}. Nothing was sent.`;
    case "chain-unreachable":
      return "Studio couldn't reach the Stellar network to check this pact, so it sent nothing. Try again in a minute.";
    case "no-sponsor":
      return "This Studio has no sponsor configured to pay the network fee, so it can't send the release for you. Anyone can send it themselves with the command below.";
    case "sponsor-refused":
      return `The sponsor declined to pay for this release (${outcome.reason}). Nothing was sent. You can still send it yourself.`;
    case "sponsor-unreachable":
      return "The sponsor didn't answer, so Studio can't tell whether the release was sent. Wait two minutes and reload before trying again.";
  }
}
