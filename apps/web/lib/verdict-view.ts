/**
 * What the pact page's verdict section renders from: the verdict the chain recorded, the envelope the
 * verifier serves for it, and what checking that envelope found.
 *
 * Studio's `verdicts` table holds the on-chain event, not the envelope, so the envelope is fetched from the
 * verifier by the hash the contract stored. Each way that can go wrong is its own state.
 */
import { checkEnvelope, parseEnvelope, type Envelope, type EnvelopeChecks } from "@/lib/envelope";
import { stroopsToUsdc } from "@/lib/format";
import type { PactEventRow, PactRow } from "@/lib/types";

/** The verdict as the contract recorded it. */
export interface ChainVerdict {
  decision: "ALLOW" | "DENY";
  /** Decimal USDC owed to the seller, or null when the event did not carry an amount. */
  amount: string | null;
  envelopeHash: string | null;
  ledger: number | null;
  txHash: string | null;
}

export type EnvelopeResult =
  /** No `VERIFIER_URL`: this Studio cannot ask anyone for the envelope. */
  | { kind: "no-verifier" }
  /** The chain recorded a verdict with no envelope hash. */
  | { kind: "no-hash" }
  | { kind: "not-found" }
  | { kind: "unreachable" }
  /** Something was served, but it is not an envelope. */
  | { kind: "malformed"; reason: string }
  | { kind: "loaded"; envelope: Envelope; checks: EnvelopeChecks; agreement: Agreement; source: string };

/** How the envelope lines up with this pact and with what the chain recorded. */
export interface Agreement {
  /** The envelope names this pact. False is the collision ADR-018 describes. */
  samePact: boolean;
  sameCondition: boolean;
  sameDecision: boolean;
}

export interface VerdictView {
  chain: ChainVerdict;
  envelope: EnvelopeResult;
}

const HEX64 = /^[0-9a-f]{64}$/i;
export const ENVELOPE_TIMEOUT_MS = 5_000;

/** The pact's delivery verdict from its indexed events, or null when none has been recorded. */
export function chainVerdict(events: PactEventRow[]): ChainVerdict | null {
  const event = events.find((e) => e.stage === "verdict");
  if (!event) return null;
  const d = event.data ?? {};
  const hash = typeof d.envelope_hash === "string" && HEX64.test(d.envelope_hash) ? d.envelope_hash.toLowerCase() : null;
  return {
    decision: Number(d.verdict) === 1 ? "ALLOW" : "DENY",
    amount: stroopsToUsdc(d.amount),
    envelopeHash: hash,
    ledger: event.ledger,
    txHash: event.tx_hash,
  };
}

export async function readVerdictView(
  pact: Pick<PactRow, "pact_id" | "condition_hash">,
  events: PactEventRow[],
  deps: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {},
): Promise<VerdictView | null> {
  const chain = chainVerdict(events);
  if (!chain) return null;
  return { chain, envelope: await loadEnvelope(pact, chain, deps) };
}

async function loadEnvelope(
  pact: Pick<PactRow, "pact_id" | "condition_hash">,
  chain: ChainVerdict,
  deps: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch },
): Promise<EnvelopeResult> {
  if (!chain.envelopeHash) return { kind: "no-hash" };
  const base = (deps.env ?? process.env).VERIFIER_URL?.trim().replace(/\/+$/, "");
  if (!base) return { kind: "no-verifier" };

  const source = `${base}/v1/envelopes/${chain.envelopeHash}`;
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? globalThis.fetch)(source, {
      signal: AbortSignal.timeout(ENVELOPE_TIMEOUT_MS),
      headers: { Accept: "application/json" },
      cache: "no-store",
    });
  } catch (err) {
    console.warn("verdict viewer: verifier unreachable:", err instanceof Error ? err.message : err);
    return { kind: "unreachable" };
  }
  if (res.status === 404) return { kind: "not-found" };
  if (!res.ok) {
    console.warn("verdict viewer: verifier answered", res.status);
    return { kind: "unreachable" };
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return { kind: "malformed", reason: "it is not JSON" };
  }
  const parsed = parseEnvelope(body);
  if (!parsed.ok) return { kind: "malformed", reason: parsed.reason };

  const envelope = parsed.envelope;
  return {
    kind: "loaded",
    envelope,
    checks: await checkEnvelope(envelope),
    agreement: {
      samePact: envelope.agreementId.toLowerCase() === pact.pact_id.toLowerCase(),
      sameCondition: envelope.conditionHash === pact.condition_hash.trim().toLowerCase(),
      sameDecision: envelope.verdict.decision === chain.decision,
    },
    source,
  };
}

/** True only when the envelope is sound and is this pact's: the one case the page may call "verified". */
export function proves(result: EnvelopeResult): boolean {
  return (
    result.kind === "loaded" &&
    result.checks.proofHash &&
    result.checks.signature === "valid" &&
    result.agreement.samePact &&
    result.agreement.sameCondition &&
    result.agreement.sameDecision
  );
}
