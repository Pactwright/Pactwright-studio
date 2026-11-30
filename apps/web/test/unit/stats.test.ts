/**
 * Network stats, seller records, the badge and the feeds all read the same counts. What is pinned: money is
 * summed exactly, a rate never appears below the minimum sample, and "empty", "unreadable" and "too little
 * data" are three different answers on every surface.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("next/headers", () => ({ headers: vi.fn(async () => new Headers({ host: "studio.example", "x-forwarded-proto": "https" })) }));

import { GET as badgeRoute } from "@/app/badge/[address]/route";
import { GET as feedRoute } from "@/app/feed.xml/route";
import { GET as pactFeedRoute } from "@/app/pact/[id]/feed.xml/route";
import { GET as sellerFeedRoute } from "@/app/seller/[address]/feed.xml/route";
import SellerPage from "@/app/seller/[address]/page";
import StatsPage from "@/app/stats/page";
import { badgeMessage, escapeXml, renderBadge } from "@/lib/badge";
import { db } from "@/lib/db";
import { eventEntries, pactEntries, renderAtom } from "@/lib/feed";
import type { PactState } from "@/lib/types";
import { fromStroops, MIN_SAMPLE, percent, reputationOf, returnedShare, summarize, toStroops } from "@/lib/stats";

const SELLER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const ID = "ab".repeat(32);
const query = vi.fn();

type Row = { mode: "escrow" | "exact-refund"; state: PactState; pacts: number; cap: string; to_seller: string; to_buyer: string };
const row = (state: PactState, pacts: number, to_seller = "0", to_buyer = "0", mode: Row["mode"] = "escrow", cap = "0"): Row => ({
  mode,
  state,
  pacts,
  cap,
  to_seller,
  to_buyer,
});
const TIMING = { verdict_sample: 10, verdict_median: "120", close_sample: 8, close_median: 200.5 };

/** Answers the three queries `readStats` sends, by what each asks for. */
function answer(rows: Row[], verdicts = { total: 0, allowed: 0 }, timing: object = { verdict_sample: 0, verdict_median: null, close_sample: 0, close_median: null }, name?: string) {
  query.mockImplementation(async (sql: string) => {
    if (sql.includes("FROM sellers")) return { rows: name ? [{ name }] : [] };
    if (sql.includes("percentile_cont")) return { rows: [timing] };
    if (sql.includes("e.stage = 'verdict'")) return { rows: [verdicts] };
    return { rows };
  });
}

const render = async (page: Promise<unknown>) => renderToStaticMarkup((await page) as never);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(db).mockReturnValue({ query } as unknown as ReturnType<typeof db>);
});

describe("amounts are exact", () => {
  it("round-trips decimal strings through stroops without a float", () => {
    expect(toStroops("0.1")).toBe(1_000_000n);
    expect(toStroops("12.3400000")).toBe(123_400_000n);
    expect(toStroops("-1.5")).toBe(-15_000_000n);
    expect(toStroops("")).toBe(0n);
    expect(fromStroops(toStroops("0.1") + toStroops("0.2"))).toBe("0.3000000");
  });

  it("gives a percentage only when there is something to divide by", () => {
    expect(percent(1, 3)).toBe(33);
    expect(percent(0, 0)).toBeNull();
  });
});

describe("summarize", () => {
  const stats = summarize(
    [row("settled", 6, "160.1500000", "5.2500000"), row("released", 2, "0", "63.5000000"), row("funded", 1, "0", "0", "escrow", "25.0000000"), row("denied", 2, "0", "0", "escrow", "10.0000000"), row("refunded", 3, "0", "7.7500000", "exact-refund"), row("funded", 3, "0", "0", "exact-refund", "9.0000000")],
    { total: 10, allowed: 8 },
    TIMING,
  );

  it("counts closed, open-in-escrow and fully returned pacts from the states that mean them", () => {
    expect(stats.totals).toMatchObject({ pacts: 17, closed: 11, inEscrow: 3, inEscrowAmount: "35.0000000", fullyReturned: 5 });
  });

  it("does not count an exact-refund pact as escrow, whatever its state", () => {
    expect(stats.totals.inEscrow).toBe(3);
  });

  it("sums money exactly and reports the share returned", () => {
    expect(stats.totals.paidToSellers).toBe("160.1500000");
    expect(stats.totals.returnedToBuyers).toBe("76.5000000");
    expect(returnedShare(stats)).toBe(32.3);
  });

  it("reads verdicts and medians, accepting the string a numeric column comes back as", () => {
    expect(stats.verdicts).toEqual({ total: 10, allowed: 8, denied: 2 });
    expect(stats.toVerdict).toEqual({ sample: 10, medianLedgers: 120 });
    expect(stats.toClose).toEqual({ sample: 8, medianLedgers: 200.5 });
  });

  it("is all zeros and nulls on an empty index, not NaN", () => {
    const empty = summarize([], undefined, undefined);
    expect(empty.totals.pacts).toBe(0);
    expect(returnedShare(empty)).toBeNull();
    expect(empty.toVerdict).toEqual({ sample: 0, medianLedgers: null });
  });
});

describe("reputation never shows a rate below the minimum sample", () => {
  it("withholds rates under the line and gives them at it", () => {
    const few = summarize([row("settled", 2, "2", "0"), row("released", 1, "0", "1")], { total: 2, allowed: 1 }, TIMING);
    expect(reputationOf(few)).toMatchObject({ rated: false, fullRefundRate: null, approvalRate: null, closed: 3 });

    const enough = summarize([row("settled", MIN_SAMPLE - 1, "9", "0"), row("released", 1, "0", "1")], { total: 10, allowed: 9 }, TIMING);
    expect(reputationOf(enough)).toMatchObject({ rated: true, fullRefundRate: 10, approvalRate: 90 });
  });

  it("has no approval rate for a rated seller with no verdicts", () => {
    const stats = summarize([row("paid", 12, "12", "0", "exact-refund")], { total: 0, allowed: 0 }, undefined);
    expect(reputationOf(stats)).toMatchObject({ rated: true, approvalRate: null, fullRefundRate: 0 });
  });
});

describe("/stats", () => {
  it("empty index: says so and links to the ledger, with no table", async () => {
    answer([]);
    const html = await render(StatsPage());
    expect(html).toContain('data-testid="stats-empty"');
    expect(html).not.toContain("<table");
  });

  it("database down: an alert that the numbers are unavailable, not zero", async () => {
    query.mockRejectedValue(new Error("connect ECONNREFUSED postgres://user:secret@db"));
    const html = await render(StatsPage());
    expect(html).toContain('data-testid="stats-unavailable"');
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain("not zero, they are unavailable");
    expect(html).not.toContain("secret");
  });

  it("shows totals, outcomes with shares, and verdict timing with its sample", async () => {
    answer([row("settled", 6, "160.1500000", "5.2500000"), row("released", 2, "0", "63.5000000"), row("funded", 2, "0", "0", "escrow", "30.0000000")], { total: 10, allowed: 8 }, TIMING);
    const words = text(await render(StatsPage()));
    expect(words).toContain("Pacts indexed 10");
    expect(words).toContain("160.15 USDC");
    expect(words).toContain("30% of the money that has settled");
    expect(words).toContain("2 open pacts");
    expect(words).toContain("60%");
    expect(words).toContain("8 allowed, 2 denied");
    expect(words).toContain("about 10 minutes");
    expect(words).toMatch(/120 ledgers from opening\s?, over 10 pacts/);
  });

  it("pacts but no verdicts: says there is no verdict data instead of a zero rate", async () => {
    answer([row("funded", 1, "0", "0", "escrow", "1")]);
    const html = await render(StatsPage());
    expect(html).toContain('data-testid="stats-no-verdicts"');
    expect(text(html)).toContain("nothing has settled yet");
    expect(text(html)).not.toContain("NaN");
  });

  it("never calls an exact-refund pact 'in escrow'", async () => {
    answer([row("funded", 3, "0", "0", "exact-refund", "9")]);
    const words = text(await render(StatsPage()));
    expect(words).toContain("Open, not yet paid");
    expect(words).toContain("no open escrow pacts");
  });
});

describe("/seller/<address>", () => {
  const page = (address = SELLER) => render(SellerPage({ params: Promise.resolve({ address }) }));

  it("404s for something that is not an account address, without touching the database", async () => {
    await expect(page("not-an-address")).rejects.toThrow("NEXT_NOT_FOUND");
    expect(query).not.toHaveBeenCalled();
  });

  it("no pacts: explains both reasons that can be true", async () => {
    answer([]);
    const html = await page();
    expect(html).toContain('data-testid="seller-empty"');
    expect(text(html)).toContain("exact-refund payments Studio cannot see yet");
    expect(text(html)).toContain("not registered with Studio");
  });

  it("database down: says nothing is implied about the seller", async () => {
    query.mockRejectedValue(new Error("down"));
    const html = await page();
    expect(html).toContain('data-testid="seller-unavailable"');
    expect(text(html)).toContain("Nothing about the seller is implied");
  });

  it("few pacts: counts, a note about why there is no rate, and no percentage", async () => {
    answer([row("settled", 2, "19.7500000", "5.2500000"), row("released", 1, "0", "4")], { total: 2, allowed: 1 }, TIMING, "Northstar Research API");
    const html = await page();
    const words = text(html);
    expect(words).toContain("Northstar Research API");
    expect(words).toContain("1 of 3");
    expect(words).toContain("1 of 2");
    expect(html).toContain('data-testid="seller-unrated"');
    expect(words).not.toMatch(/Fully refunded \d+%/);
  });

  it("enough pacts: rates, the badge, and an embed snippet with absolute links", async () => {
    answer([row("settled", 18, "180", "0"), row("released", 2, "0", "20")], { total: 20, allowed: 18 }, TIMING);
    const html = await page();
    const words = text(html);
    expect(words).toContain("Fully refunded 10%");
    expect(words).toContain("Verdicts allowed 90%");
    expect(html).not.toContain("seller-unrated");
    expect(html).toContain(`src="/badge/${SELLER}"`);
    expect(html).toContain(`https://studio.example/badge/${SELLER}`);
    expect(html).toContain(`href="/seller/${SELLER}/feed.xml"`);
  });
});

describe("badge", () => {
  const get = (address: string) => badgeRoute(new Request(`http://x/badge/${address}`), { params: Promise.resolve({ address }) });

  it("words follow the seller page's sample rule", () => {
    const few = summarize([row("settled", 6, "6", "0")], undefined, undefined);
    const many = summarize([row("settled", 9, "9", "0"), row("released", 1, "0", "1")], undefined, undefined);
    expect(badgeMessage("record", few)).toBe("6 pacts");
    expect(badgeMessage("record", many)).toBe("10 pacts · 10% fully refunded");
    expect(badgeMessage("record", summarize([row("settled", 1, "1", "0")], undefined, undefined))).toBe("1 pact");
    expect(badgeMessage("empty")).toBe("no pacts indexed");
  });

  it("is an image for every answer, and only a real record is cached", async () => {
    answer([row("settled", 6, "6", "0")]);
    const ok = await get(SELLER);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toContain("image/svg+xml");
    expect(ok.headers.get("cache-control")).toContain("max-age=300");
    expect(await ok.text()).toContain("6 pacts");

    const bad = await get("nope");
    expect(bad.status).toBe(400);
    expect(bad.headers.get("content-type")).toContain("image/svg+xml");
    expect(bad.headers.get("cache-control")).toBe("no-store");

    query.mockRejectedValue(new Error("down"));
    const down = await get(SELLER);
    expect(down.status).toBe(503);
    expect(await down.text()).toContain("record unavailable");
  });

  it("escapes what it draws and sizes itself to the text", () => {
    expect(escapeXml(`<a b="c">&'`)).toBe("&lt;a b=&quot;c&quot;&gt;&amp;&apos;");
    const short = Number(/width="(\d+)"/.exec(renderBadge("1 pact"))![1]);
    const long = Number(/width="(\d+)"/.exec(renderBadge("1,200 pacts · 10% fully refunded"))![1]);
    expect(long).toBeGreaterThan(short);
  });
});

describe("feeds", () => {
  const pact = { pact_id: ID, mode: "escrow" as const, state: "settled" as const, seller: SELLER, buyer: "GB", cap: "1.0000000", to_seller: "0.7500000", to_buyer: "0.2500000", updated_at: new Date(Date.UTC(2026, 10, 5, 12)) };

  it("an entry's id changes with the pact's state, so a reader shows it again when it moves", () => {
    const [settled] = pactEntries([pact], "https://s.example");
    const [released] = pactEntries([{ ...pact, state: "released" }], "https://s.example");
    expect(settled.id).toBe(`https://s.example/pact/${ID}#settled`);
    expect(released.id).not.toBe(settled.id);
    expect(settled.summary).toContain("0.75 USDC to the seller, 0.25 USDC back to the buyer");
  });

  it("is valid Atom with escaped text, and an empty feed still carries the required fields", () => {
    const xml = renderAtom({ id: "https://s.example/feed.xml", title: "A & B", subtitle: "s", self: "https://s.example/feed.xml", alternate: "https://s.example/pacts", entries: [] });
    expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(xml).toContain("<title>A &amp; B</title>");
    expect(xml).toContain("<updated>1970-01-01T00:00:00.000Z</updated>");
    expect(xml).not.toContain("<entry>");
  });

  it("lists one pact's events newest first, each naming its ledger", () => {
    const entries = eventEntries(
      { pact_id: ID, created_at: new Date(1), updated_at: new Date(2) },
      [
        { id: 1, pact_id: ID, stage: "opened", tx_hash: "t1", ledger: 100, data: { cap: "10000000" } },
        { id: 2, pact_id: ID, stage: "settled", tx_hash: "t2", ledger: 300, data: { to_seller: "7500000", to_buyer: "2500000" } },
      ],
      "https://s.example",
    );
    expect(entries.map((e) => e.title)).toEqual(["Settled at ledger 300", "Opened at ledger 100"]);
    expect(entries[1].updated).toEqual(new Date(1));
    expect(entries[0].summary).toContain("Transaction t2");
  });

  it("routes answer Atom, refuse bad ids, 404 an unindexed pact and 503 when the index is down", async () => {
    query.mockResolvedValue({ rows: [pact] });
    const all = await feedRoute(new Request("https://s.example/feed.xml"));
    expect(all.headers.get("content-type")).toContain("application/atom+xml");
    expect(await all.text()).toContain(`https://s.example/pact/${ID}#settled`);

    const seller = await sellerFeedRoute(new Request(`https://s.example/seller/${SELLER}/feed.xml`), { params: Promise.resolve({ address: SELLER }) });
    expect(seller.status).toBe(200);
    expect(query.mock.calls.at(-1)![1]).toEqual([SELLER]);
    expect((await sellerFeedRoute(new Request("https://s.example/x"), { params: Promise.resolve({ address: "nope" }) })).status).toBe(400);

    expect((await pactFeedRoute(new Request("https://s.example/x"), { params: Promise.resolve({ id: "nope" }) })).status).toBe(400);
    query.mockResolvedValue({ rows: [] });
    expect((await pactFeedRoute(new Request("https://s.example/x"), { params: Promise.resolve({ id: ID }) })).status).toBe(404);
    const emptySeller = await sellerFeedRoute(new Request("https://s.example/x"), { params: Promise.resolve({ address: SELLER }) });
    expect(emptySeller.status).toBe(200);

    query.mockRejectedValue(new Error("down"));
    const down = await feedRoute(new Request("https://s.example/feed.xml"));
    expect(down.status).toBe(503);
    expect(down.headers.get("retry-after")).toBe("60");
  });
});
