/** `GET /pact/<id>/feed.xml` — one pact's events, as Atom, for anyone waiting on its outcome. */
import { atomResponse, eventEntries, FEED_SUBTITLE, feedRefused, feedUnavailable, renderAtom } from "@/lib/feed";
import { getPactById } from "@/lib/pacts";
import { siteOrigin } from "@/lib/sellers";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  if (!/^[0-9a-fA-F]{64}$/.test(id ?? "")) return feedRefused(400, "A pact ID is 64 hexadecimal characters.");
  const origin = siteOrigin(request);
  let details: Awaited<ReturnType<typeof getPactById>>;
  try {
    details = await getPactById(id);
  } catch (err) {
    console.error("pact feed: index unreadable:", err instanceof Error ? err.message : err);
    return feedUnavailable();
  }
  // Unlike a seller, a pact that isn't indexed can't be told apart from a typo, so this is a 404.
  if (!details) return feedRefused(404, "No pact with that ID has been indexed.");
  return atomResponse(
    renderAtom({
      id: `${origin}/pact/${id}/feed.xml`,
      title: `Pactwright Studio: pact ${id.slice(0, 8)}…`,
      subtitle: FEED_SUBTITLE,
      self: `${origin}/pact/${id}/feed.xml`,
      alternate: `${origin}/pact/${id}`,
      entries: eventEntries(details.pact, details.events, origin),
    }),
  );
}
