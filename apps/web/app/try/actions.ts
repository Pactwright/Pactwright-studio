"use server";

import { headers } from "next/headers";
import { openDemoPact, type DemoOutcome } from "@/lib/demo";
import { sync } from "@/lib/indexer";
import { clientKey } from "@/lib/release-http";
import { withTimeout } from "@/lib/release-chain";
import type { TryState } from "./state";

/**
 * The playground's button. It takes nothing from the form: every term of the pact is fixed in
 * `lib/demo.ts`, so there is no field a visitor could use to aim the demo key somewhere else.
 */
export async function openPact(_prev: TryState, _formData: FormData): Promise<TryState> {
  const h = await headers();
  const outcome = await openDemoPact(clientKey(new Request("http://studio.local", { headers: h })));
  if (outcome.kind !== "opened") return { outcome: { kind: "failed", message: explain(outcome), retryable: retryable(outcome) } };

  // The pact page reads the index, so index now instead of leaving the visitor on a 404 until the next
  // scheduled sync. If this fails the pact still exists; the page says when it will appear.
  let indexed = false;
  try {
    await withTimeout(sync(), 20_000, "The indexer");
    indexed = true;
  } catch (err) {
    console.warn("playground: opened, but not indexed yet:", err instanceof Error ? err.message : err);
  }
  return { outcome: { kind: "opened", pactId: outcome.pactId, txHash: outcome.txHash, verdictDeadline: outcome.verdictDeadline, indexed } };
}

function retryable(outcome: Exclude<DemoOutcome, { kind: "opened" }>): boolean {
  return outcome.kind === "chain-unreachable" || outcome.kind === "failed";
}

function explain(outcome: Exclude<DemoOutcome, { kind: "opened" }>): string {
  switch (outcome.kind) {
    case "off":
      return "The playground isn't set up on this Studio.";
    case "refused":
      return outcome.reason;
    case "throttled":
      return outcome.scope === "client"
        ? `You've opened a few demo pacts already. Try again in about ${minutes(outcome.retryAfterSeconds)}.`
        : `The playground has reached its limit for today. Try again in about ${minutes(outcome.retryAfterSeconds)}.`;
    case "out-of-funds":
      return "The demo account is out of test USDC: every cent is locked in pacts other visitors opened. Each one frees up when its deadline passes and someone releases it. The release board shows which are ready.";
    case "chain-unreachable":
      return "Studio couldn't reach the Stellar network, so nothing was opened. Try again in a minute.";
    case "failed":
      return "The network didn't accept the transaction, so no pact was opened and no money moved. Try again.";
  }
}

function minutes(seconds: number): string {
  const m = Math.ceil(seconds / 60);
  return m >= 120 ? `${Math.round(m / 60)} hours` : m === 1 ? "a minute" : `${m} minutes`;
}
