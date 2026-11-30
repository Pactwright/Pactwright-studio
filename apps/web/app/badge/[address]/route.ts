/**
 * `GET /badge/<address>` — the seller badge as an SVG image.
 *
 * Every answer is an image, including the failures: this is loaded by an `<img>` on someone else's site, and
 * a JSON error there renders as a broken picture. A failure is never cached, so it clears on the next load.
 */
import { badgeMessage, renderBadge, type BadgeState } from "@/lib/badge";
import { SELLER_ADDRESS } from "@/lib/sellers";
import { readStats, type Stats } from "@/lib/stats";

export async function GET(_request: Request, { params }: { params: Promise<{ address: string }> }): Promise<Response> {
  const { address } = await params;
  if (!SELLER_ADDRESS.test(address ?? "")) return image("invalid", undefined, 400);

  let stats: Stats;
  try {
    stats = await readStats(address);
  } catch (err) {
    console.error("badge: index unreadable:", err instanceof Error ? err.message : err);
    return image("unavailable", undefined, 503);
  }
  return image(stats.totals.pacts === 0 ? "empty" : "record", stats, 200);
}

function image(state: BadgeState, stats: Stats | undefined, status: number): Response {
  return new Response(renderBadge(badgeMessage(state, stats)), {
    status,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      // Five minutes for a real record: fresh enough for a number that moves a few times a day.
      "Cache-Control": status === 200 ? "public, max-age=300" : "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
