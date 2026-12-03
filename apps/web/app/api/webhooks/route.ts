/** `POST /api/webhooks` — subscribe a URL to the pacts an address buys or sells (ROADMAP S-31). */
import { clientKey } from "@/lib/release-http";
import { Throttle } from "@/lib/throttle";
import { registerWebhook } from "@/lib/webhooks";

const throttle = new Throttle();
const WINDOW = { limit: 10, ms: 60 * 60_000 };

export async function POST(request: Request): Promise<Response> {
  const admitted = throttle.admit(`webhooks:${clientKey(request)}`, WINDOW);
  if (!admitted.ok) {
    return Response.json(
      { error: "Too many subscriptions from here.", retryAfterSeconds: admitted.retryAfterSeconds },
      { status: 429, headers: { "Retry-After": String(admitted.retryAfterSeconds) } },
    );
  }
  const body = await request.json().catch(() => undefined);
  try {
    const result = await registerWebhook(body);
    if (!result.ok) return Response.json({ error: "invalid_subscription", problems: result.problems }, { status: result.status });
    return Response.json(
      {
        id: result.id,
        address: result.address,
        url: result.url,
        secret: result.secret,
        manageToken: result.manageToken,
        note: "The secret and the manage token are shown only now. Keep both.",
      },
      { status: 201 },
    );
  } catch (err) {
    console.error("webhook registration failed:", err instanceof Error ? err.message : err);
    return Response.json({ error: "The subscription could not be saved: the database did not answer." }, { status: 503 });
  }
}
