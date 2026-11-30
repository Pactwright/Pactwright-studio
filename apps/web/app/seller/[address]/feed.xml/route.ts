/** `GET /seller/<address>/feed.xml` — state changes of one seller's pacts, as Atom. */
import { atomResponse, FEED_SUBTITLE, feedRefused, feedUnavailable, pactEntries, recentChanges, renderAtom } from "@/lib/feed";
import { SELLER_ADDRESS, siteOrigin } from "@/lib/sellers";

export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }): Promise<Response> {
  const { address } = await params;
  if (!SELLER_ADDRESS.test(address ?? "")) return feedRefused(400, "That is not a Stellar account address.");
  const origin = siteOrigin(request);
  try {
    const pacts = await recentChanges(address);
    // A seller with no pacts gets a valid, empty feed: a reader can subscribe before the first sale.
    return atomResponse(
      renderAtom({
        id: `${origin}/seller/${address}/feed.xml`,
        title: `Pactwright Studio: pacts sold by ${address.slice(0, 4)}…${address.slice(-4)}`,
        subtitle: FEED_SUBTITLE,
        self: `${origin}/seller/${address}/feed.xml`,
        alternate: `${origin}/seller/${address}`,
        entries: pactEntries(pacts, origin),
      }),
    );
  } catch (err) {
    console.error("seller feed: index unreadable:", err instanceof Error ? err.message : err);
    return feedUnavailable();
  }
}
