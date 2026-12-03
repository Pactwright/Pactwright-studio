/**
 * `GET /api/keeper` — one keeper pass: extend the contract's TTL when it is running low, and release escrow
 * that is due (ADR-024). Behind `CRON_SECRET`, like the other scheduled routes.
 */
import { runKeepers } from "@/lib/keeper";

export const maxDuration = 120;

export async function GET(request: Request): Promise<Response> {
  // Fail closed: the keeper pays fees, so it must not run for anyone who asks.
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (bearer !== cronSecret && request.headers.get("x-cron-secret") !== cronSecret) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const report = await runKeepers();
    // A pass that could not do its job is a 500, so the scheduler's run goes red and someone looks.
    const failed = report.ttl.kind === "failed" || report.release.records.some((r) => r.outcome === "failed");
    return Response.json({ ok: !failed, report }, { status: failed ? 500 : 200 });
  } catch (err) {
    console.error("keeper pass failed:", err instanceof Error ? err.message : err);
    return Response.json({ error: "The keeper pass could not start: the chain or its configuration is unavailable." }, { status: 503 });
  }
}
