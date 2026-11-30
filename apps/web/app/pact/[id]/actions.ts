"use server";

import { headers } from "next/headers";
import { attemptRelease, explainOutcome } from "@/lib/release-attempt";
import { clientKey } from "@/lib/release-http";
import type { ReleaseFormState } from "./release-state";

/**
 * The button on the pact page. Same checks and same wording as `POST /api/pacts/{id}/release`, because it
 * is the same function: a person and a program cannot be told different things about the same pact.
 */
export async function releasePact(_prev: ReleaseFormState, formData: FormData): Promise<ReleaseFormState> {
  const pactId = String(formData.get("pact_id") ?? "");
  const h = await headers();
  const outcome = await attemptRelease(pactId, clientKey(new Request("http://studio.local", { headers: h })));

  switch (outcome.kind) {
    case "submitted":
      return { outcome: { kind: "submitted", message: explainOutcome(outcome), txHash: outcome.txHash } };
    case "closed-on-chain":
      return { outcome: { kind: "settled-elsewhere", message: explainOutcome(outcome) } };
    default:
      return {
        outcome: {
          kind: "failed",
          message: explainOutcome(outcome),
          command: outcome.kind === "no-sponsor" ? outcome.command : null,
          retryable:
            outcome.kind === "chain-unreachable" ||
            outcome.kind === "sponsor-refused" ||
            (outcome.kind === "throttled" && outcome.reason === "client"),
        },
      };
  }
}
