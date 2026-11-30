/**
 * `POST /api/pacts/{id}/release` — return a pact's escrow to its buyer, when the contract allows it. ADR-021.
 *
 * Anyone may call `release`; this route only spares the caller a wallet and a fee. It simulates the call
 * against the chain first and forwards it to the sponsor only if the simulation succeeded, so a caller can
 * never spend the sponsor's fee on a release the contract would refuse.
 */
import { attemptRelease, type ReleaseOutcome } from "@/lib/release-attempt";
import { clientKey, releaseResponse } from "@/lib/release-http";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  let outcome: ReleaseOutcome;
  try {
    outcome = await attemptRelease(id ?? "", clientKey(request));
  } catch (err) {
    console.error("release route failed:", err instanceof Error ? err.message : err);
    outcome = { kind: "chain-unreachable", reason: "unexpected failure" };
  }
  return releaseResponse(id ?? "", outcome);
}
