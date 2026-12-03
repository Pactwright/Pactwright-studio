/**
 * `GET /api/exact-pacts` — one pass over the facilitator's record of exact-refund pacts (ADR-026).
 * Stores only pacts whose id Studio recomputes and whose transfer Horizon confirms. Behind `CRON_SECRET`;
 * `studio-cron` calls it after each sync.
 */
import { cronAuthFailure } from "@/lib/cron-auth";
import { exactPactDeps, syncExactPacts } from "@/lib/exact-pacts";

export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const unauthorized = cronAuthFailure(request);
  if (unauthorized) return unauthorized;
  const deps = exactPactDeps();
  if (Array.isArray(deps)) return Response.json({ error: `Not configured: ${deps.join(", ")} is not set.` }, { status: 503 });
  try {
    const result = await syncExactPacts(deps);
    // A source that could not be read is a 503, so the scheduler's run goes red; what was read is kept.
    if (result.stoppedAt) return Response.json({ error: result.stoppedAt.reason, ok: false, result }, { status: 503 });
    return Response.json({ ok: true, result });
  } catch (err) {
    console.error("exact-refund pass failed:", err instanceof Error ? err.message : err);
    return Response.json({ error: "The pass could not run: the database did not answer." }, { status: 503 });
  }
}
