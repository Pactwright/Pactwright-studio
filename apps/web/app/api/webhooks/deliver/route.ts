/**
 * `GET /api/webhooks/deliver` — one pass: turn newly indexed events into deliveries, then send those that
 * are due (ROADMAP S-31). Behind `CRON_SECRET`; `studio-cron` calls it after each sync.
 */
import { deliverDue, enqueueNewEvents } from "@/lib/webhooks";

export const maxDuration = 60;

export async function GET(request: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return Response.json({ error: "CRON_SECRET is not configured" }, { status: 503 });
  const authHeader = request.headers.get("authorization");
  const bearer = authHeader?.startsWith("Bearer ") ? authHeader.slice(7) : null;
  if (bearer !== cronSecret && request.headers.get("x-cron-secret") !== cronSecret) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const scan = await enqueueNewEvents();
    const delivery = await deliverDue();
    return Response.json({ ok: true, scan, delivery });
  } catch (err) {
    console.error("webhook pass failed:", err instanceof Error ? err.message : err);
    return Response.json({ error: "The webhook pass could not run: the database did not answer." }, { status: 503 });
  }
}
