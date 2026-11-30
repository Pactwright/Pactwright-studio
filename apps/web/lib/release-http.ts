/** The HTTP shape of a release attempt, shared by the route and its tests. ADR-021. */
import { explainOutcome, statusOf, type ReleaseOutcome } from "@/lib/release-attempt";

export function releaseResponse(id: string, outcome: ReleaseOutcome): Response {
  const status = statusOf(outcome);
  const headers = new Headers();
  const retry =
    outcome.kind === "throttled" ? outcome.retryAfterSeconds : outcome.kind === "sponsor-refused" ? outcome.retryAfterSeconds : null;
  if (retry) headers.set("Retry-After", String(retry));

  if (outcome.kind === "submitted") {
    return Response.json(
      { status: "submitted", pactId: id.toLowerCase(), transaction: outcome.txHash, feeStroops: outcome.feeStroops },
      { status, headers },
    );
  }

  const body: Record<string, unknown> = { error: explainOutcome(outcome), reason: outcome.kind };
  if (outcome.kind === "not-releasable") {
    body.opensAtLedger = outcome.opensAtLedger;
    body.currentLedger = outcome.currentLedger;
  }
  if (outcome.kind === "no-sponsor" && outcome.command) body.command = outcome.command;
  if (outcome.kind === "rejected") body.code = outcome.code;
  if (retry) body.retryAfterSeconds = retry;
  return Response.json(body, { status, headers });
}

/**
 * Who is asking, for the per-client window. On Vercel the first `x-forwarded-for` hop is the client; a
 * caller that forges it only moves itself to another bucket of the same per-instance window, and the
 * on-chain once-per-pact rule is what actually bounds the cost.
 */
export function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "anonymous";
}
