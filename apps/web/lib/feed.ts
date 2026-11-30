/**
 * Atom feeds of pact state changes: the whole index, one seller, or one pact.
 *
 * An entry is a pact in a state, and its id includes the state, so a reader shows a pact again when it
 * moves. `updated` is when Studio recorded the change, not when it happened on-chain: events carry a ledger
 * and no clock, and Studio syncs hours apart. Each entry names the ledger so the on-chain order is exact.
 */
import { escapeXml } from "@/lib/badge";
import { db } from "@/lib/db";
import { describeEvent, formatUsdc, modeName, stateStamp } from "@/lib/format";
import type { PactEventRow, PactRow } from "@/lib/types";

export const FEED_LIMIT = 50;

export type FeedPact = Pick<PactRow, "pact_id" | "mode" | "state" | "seller" | "buyer" | "cap" | "to_seller" | "to_buyer" | "updated_at">;

export async function recentChanges(seller?: string): Promise<FeedPact[]> {
  const { rows } = await db().query<FeedPact>(
    `SELECT pact_id, mode, state, seller, buyer, cap, to_seller, to_buyer, updated_at
       FROM pacts ${seller ? "WHERE seller = $1" : ""}
      ORDER BY updated_at DESC, pact_id DESC
      LIMIT ${FEED_LIMIT}`,
    seller ? [seller] : [],
  );
  return rows;
}

export interface FeedEntry {
  id: string;
  title: string;
  link: string;
  updated: Date;
  summary: string;
}

export function pactEntries(pacts: FeedPact[], origin: string): FeedEntry[] {
  return pacts.map((p) => {
    const link = `${origin}/pact/${p.pact_id}`;
    return {
      id: `${link}#${p.state}`,
      title: `${stateStamp(p.state).word}: ${formatUsdc(p.cap)} USDC pact ${p.pact_id.slice(0, 8)}…`,
      link,
      updated: new Date(p.updated_at),
      summary:
        `${modeName(p.mode)} pact for ${formatUsdc(p.cap)} USDC is now ${stateStamp(p.state).word.toLowerCase()}. ` +
        `${formatUsdc(p.to_seller)} USDC to the seller, ${formatUsdc(p.to_buyer)} USDC back to the buyer so far.`,
    };
  });
}

export function eventEntries(pact: Pick<PactRow, "pact_id" | "created_at" | "updated_at">, events: PactEventRow[], origin: string): FeedEntry[] {
  const link = `${origin}/pact/${pact.pact_id}`;
  // Newest first, as a feed reader expects.
  return [...events].reverse().map((e) => {
    const { title, detail } = describeEvent(e);
    return {
      id: `${link}#${e.stage}-${e.id}`,
      title: e.ledger != null ? `${title} at ledger ${e.ledger}` : title,
      link,
      // The opening is as old as the row; anything later is no newer than the row's last change.
      updated: new Date(e.stage === "opened" ? pact.created_at : pact.updated_at),
      summary: e.tx_hash ? `${detail} Transaction ${e.tx_hash}.` : detail,
    };
  });
}

export function renderAtom(feed: { id: string; title: string; subtitle: string; self: string; alternate: string; entries: FeedEntry[] }): string {
  // An Atom feed must carry `updated`; with no entries, the epoch says "nothing has happened" without
  // claiming something changed at the moment of the request.
  const updated = feed.entries.reduce((latest, e) => (e.updated > latest ? e.updated : latest), new Date(0));
  const entries = feed.entries
    .map(
      (e) =>
        `  <entry>\n    <id>${escapeXml(e.id)}</id>\n    <title>${escapeXml(e.title)}</title>\n` +
        `    <link href="${escapeXml(e.link)}"/>\n    <updated>${e.updated.toISOString()}</updated>\n` +
        `    <summary>${escapeXml(e.summary)}</summary>\n  </entry>\n`,
    )
    .join("");
  return (
    `<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">\n` +
    `  <id>${escapeXml(feed.id)}</id>\n  <title>${escapeXml(feed.title)}</title>\n  <subtitle>${escapeXml(feed.subtitle)}</subtitle>\n` +
    `  <link rel="self" href="${escapeXml(feed.self)}"/>\n  <link rel="alternate" href="${escapeXml(feed.alternate)}"/>\n` +
    `  <updated>${updated.toISOString()}</updated>\n  <author><name>Pactwright Studio</name></author>\n` +
    entries +
    `</feed>\n`
  );
}

const SUBTITLE = "Entry times are when Studio recorded a change, which can be hours after it happened on-chain.";

export function atomResponse(xml: string): Response {
  return new Response(xml, {
    headers: { "Content-Type": "application/atom+xml; charset=utf-8", "Cache-Control": "public, max-age=300" },
  });
}

/** A feed reader retries on 503; a plain-text body tells a person who opens the URL why. */
export function feedUnavailable(): Response {
  return new Response("The pact index can't be read right now. Try again in a minute.\n", {
    status: 503,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "60" },
  });
}

export function feedRefused(status: 400 | 404, why: string): Response {
  return new Response(`${why}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

export { SUBTITLE as FEED_SUBTITLE };
