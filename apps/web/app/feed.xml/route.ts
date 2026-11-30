/** `GET /feed.xml` — the latest state changes across every indexed pact, as Atom. */
import { atomResponse, FEED_SUBTITLE, feedUnavailable, pactEntries, recentChanges, renderAtom } from "@/lib/feed";
import { siteOrigin } from "@/lib/sellers";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const origin = siteOrigin(request);
  try {
    const pacts = await recentChanges();
    return atomResponse(
      renderAtom({
        id: `${origin}/feed.xml`,
        title: "Pactwright Studio: pact state changes",
        subtitle: FEED_SUBTITLE,
        self: `${origin}/feed.xml`,
        alternate: `${origin}/pacts`,
        entries: pactEntries(pacts, origin),
      }),
    );
  } catch (err) {
    console.error("feed: index unreadable:", err instanceof Error ? err.message : err);
    return feedUnavailable();
  }
}
