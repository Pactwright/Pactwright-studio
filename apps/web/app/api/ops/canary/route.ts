/**
 * `POST /api/ops/canary` — records one live canary run (ROADMAP S-30). Behind `CRON_SECRET`, like the other
 * operations routes: it writes to a table a public page reads.
 */
import { parseCanaryRun, recordCanaryRun } from "@/lib/canary";

export async function POST(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (bearer !== cronSecret && request.headers.get("x-cron-secret") !== cronSecret) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => undefined);
  const parsed = parseCanaryRun(body);
  if ("problems" in parsed) return Response.json({ error: "invalid_run", problems: parsed.problems }, { status: 400 });

  try {
    await recordCanaryRun(parsed.run);
  } catch (err) {
    console.error("canary run not recorded:", err instanceof Error ? err.message : err);
    return Response.json({ error: "The run could not be recorded: the database did not answer." }, { status: 503 });
  }
  return Response.json({ recorded: true, ok: parsed.run.ok }, { status: 201 });
}
