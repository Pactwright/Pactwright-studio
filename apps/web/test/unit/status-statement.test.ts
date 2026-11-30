/**
 * The status page and the buyer statement.
 *
 * Status: a record of checks that ran is not the same as continuous monitoring, so what is pinned is that
 * the page never turns silence into green: a day with no checks is a gap, an old record says it is old,
 * and no record at all says so.
 *
 * Statement: it is opened in spreadsheets and read by scripts, so what is pinned is exact amounts, valid
 * CSV, no formula injection, and an empty statement that is still a valid file.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: vi.fn() }));

import { GET as statementRoute } from "@/app/statement/[address]/route";
import StatusPage from "@/app/status/page";
import { db } from "@/lib/db";
import { csvCell, CSV_COLUMNS, STATEMENT_LIMIT, toCsv, toJson, type Statement } from "@/lib/statement";
import { STALE_AFTER_MS, STATUS_WINDOW_DAYS, summarizeStatus } from "@/lib/status";

const query = vi.fn();
const NOW = new Date(Date.UTC(2026, 10, 30, 12));
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const day = (offset: number) => ago(offset * 86_400_000).toISOString().slice(0, 10);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(db).mockReturnValue({ query } as unknown as ReturnType<typeof db>);
});

describe("summarizeStatus", () => {
  it("is empty when no check has ever been recorded", () => {
    expect(summarizeStatus([], [], [], NOW)).toEqual({ kind: "empty" });
  });

  it("puts failing checks first, names them for people, and counts the window", () => {
    const view = summarizeStatus(
      [
        { signal: "indexer_lag", healthy: true, recorded_at: ago(60_000) },
        { signal: "verifier_error_rate", healthy: false, recorded_at: ago(120_000) },
      ],
      [
        { signal: "indexer_lag", day: day(0), runs: 4, passed: 4 },
        { signal: "indexer_lag", day: day(2), runs: 3, passed: 1 },
        { signal: "verifier_error_rate", day: day(0), runs: 2, passed: 0 },
      ],
      [{ signal: "verifier_error_rate", failing_since: ago(3 * 3_600_000) }],
      NOW,
    );
    if (view.kind !== "status") throw new Error("expected a status");
    expect(view.signals.map((s) => s.label)).toEqual(["Verifier", "Indexing"]);
    expect(view.allHealthy).toBe(false);
    expect(view.stale).toBe(false);
    expect(view.signals[0].failingSince).toEqual(ago(3 * 3_600_000));
    const indexing = view.signals[1];
    expect(indexing).toMatchObject({ runs: 7, passed: 5, failingSince: null });
    expect(indexing.days).toHaveLength(STATUS_WINDOW_DAYS);
    // A day with no checks is null, not a pass.
    expect(indexing.days.at(-1)).toEqual({ date: day(0), runs: 4, passed: 4 });
    expect(indexing.days.at(-2)).toBeNull();
    expect(indexing.days.at(-3)).toEqual({ date: day(2), runs: 3, passed: 1 });
  });

  it("calls the record stale when the last check is too old, even if it passed", () => {
    const view = summarizeStatus([{ signal: "indexer_lag", healthy: true, recorded_at: ago(STALE_AFTER_MS + 1) }], [], [], NOW);
    expect(view).toMatchObject({ kind: "status", stale: true, allHealthy: true });
  });

  it("keeps an unknown signal under its own name rather than dropping it", () => {
    const view = summarizeStatus([{ signal: "something_new", healthy: true, recorded_at: ago(1) }], [], [], NOW);
    expect(view.kind === "status" && view.signals[0].label).toBe("something_new");
  });
});

describe("/status", () => {
  const render = async () => renderToStaticMarkup(await StatusPage());
  const answer = (latest: object[], days: object[] = [], streaks: object[] = []) =>
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes("DISTINCT ON") ? latest : sql.includes("to_char") ? days : streaks }));
  const recent = () => new Date(Date.now() - 60_000);

  it("no history: says nothing has been recorded, not that all is well", async () => {
    answer([]);
    const html = await render();
    expect(html).toContain('data-testid="status-empty"');
    expect(text(html)).not.toContain("Every check passed");
  });

  it("database down: an alert, and a reminder that the contract is unaffected", async () => {
    query.mockRejectedValue(new Error("connect ECONNREFUSED postgres://u:secret@db"));
    const html = await render();
    expect(html).toContain('data-testid="status-unavailable"');
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain("says nothing about the chain or the contract");
    expect(html).not.toContain("secret");
  });

  it("all passing: says so, with when it last checked", async () => {
    answer([{ signal: "indexer_lag", healthy: true, recorded_at: recent() }], [{ signal: "indexer_lag", day: new Date().toISOString().slice(0, 10), runs: 5, passed: 5 }]);
    const html = await render();
    expect(html).toContain('data-testid="status-ok"');
    expect(text(html)).toContain("Every check passed");
    expect(text(html)).toContain("5 of 5 checks passed (100%)");
  });

  it("one failing: counts it, names it, and says since when", async () => {
    const since = new Date(Date.now() - 2 * 3_600_000);
    answer(
      [
        { signal: "indexer_lag", healthy: false, recorded_at: recent() },
        { signal: "sponsor_balance", healthy: true, recorded_at: recent() },
      ],
      [],
      [{ signal: "indexer_lag", failing_since: since }],
    );
    const html = await render();
    expect(html).toContain('data-testid="status-failing"');
    const words = text(html);
    expect(words).toContain("1 of 2 checks is failing");
    expect(words).toContain("Failing for about 2 hours");
    expect(words).toContain("No checks in this period.");
  });

  it("stale: leads with the record being out of date, whatever it last said", async () => {
    answer([{ signal: "indexer_lag", healthy: true, recorded_at: new Date(Date.now() - 3 * 86_400_000) }]);
    const html = await render();
    expect(html).toContain('data-testid="status-stale"');
    expect(text(html)).toContain("This record is out of date");
    expect(text(html)).toContain("about 3 days ago");
    expect(text(html)).not.toContain("Every check passed");
  });

  it("marks a day without checks as a gap in words, for a reader who cannot see the cell", async () => {
    answer([{ signal: "indexer_lag", healthy: true, recorded_at: recent() }]);
    expect(text(await render())).toContain("no checks");
  });
});

const BUYER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const AGENT = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVWGS";
const ID = "ab".repeat(32);
const LEAF = "cd".repeat(32);

const statement = (over: Partial<Statement> = {}): Statement => ({
  account: BUYER,
  agents: [AGENT],
  truncated: false,
  rows: [
    {
      pactId: ID,
      openedAt: new Date(Date.UTC(2026, 10, 3, 17, 46)),
      lastChangedAt: new Date(Date.UTC(2026, 10, 3, 17, 50)),
      state: "settled",
      mode: "escrow",
      buyer: AGENT,
      seller: "GSELLER",
      cap: "1.0000000",
      toSeller: "0.7500000",
      toBuyer: "0.2500000",
      certificates: [{ leaf: LEAF, transition: "settled", anchored: true }],
    },
  ],
  ...over,
});

describe("statement files", () => {
  it("writes RFC 4180 CSV with exact amounts and absolute links", () => {
    const csv = toCsv(statement(), "https://studio.example");
    const [header, row, tail] = csv.split("\r\n");
    expect(header).toBe(CSV_COLUMNS.join(","));
    expect(row).toBe(
      `${ID},2026-11-03T17:46:00.000Z,2026-11-03T17:50:00.000Z,settled,escrow,${AGENT},GSELLER,1.0000000,0.7500000,0.2500000,https://studio.example/pact/${ID},https://studio.example/verify?id=${LEAF},1 of 1`,
    );
    expect(tail).toBe("");
  });

  it("is a header and nothing else for an account with no pacts", () => {
    expect(toCsv(statement({ rows: [] }), "https://s.example")).toBe(CSV_COLUMNS.join(",") + "\r\n");
    expect(toJson(statement({ rows: [] }), "https://s.example").pacts).toEqual([]);
  });

  it("quotes cells with commas or quotes, and disarms cells a spreadsheet would run", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=HYPERLINK(1)")).toBe("'=HYPERLINK(1)");
    expect(csvCell("+1")).toBe("'+1");
    expect(csvCell("-1.5")).toBe("'-1.5");
    expect(csvCell("@cmd")).toBe("'@cmd");
    expect(toCsv(statement({ rows: [{ ...statement().rows[0], seller: "=cmd|' /C calc'!A0" }] }), "https://s.example")).toContain("'=cmd|' /C calc'!A0");
  });

  it("leaves certificates empty for a pact that has none yet, and marks pending ones", () => {
    const none = toCsv(statement({ rows: [{ ...statement().rows[0], certificates: [] }] }), "https://s.example").split("\r\n")[1];
    expect(none.endsWith(",,")).toBe(true);
    const json = toJson(statement({ rows: [{ ...statement().rows[0], certificates: [{ leaf: LEAF, transition: "released", anchored: false }] }] }), "https://s.example");
    expect(json.pacts[0].certificates).toEqual([{ transition: "released", status: "pending", url: `https://s.example/verify?id=${LEAF}` }]);
  });
});

describe("GET /statement/<address>", () => {
  const get = (address: string, qs = "") => statementRoute(new Request(`https://studio.example/statement/${address}${qs}`), { params: Promise.resolve({ address }) });
  const pactRow = { pact_id: ID, created_at: new Date(1), updated_at: new Date(2), state: "settled", mode: "escrow", buyer: AGENT, seller: "GSELLER", cap: "1.0000000", to_seller: "1.0000000", to_buyer: "0.0000000", certificates: null };
  const answer = (pacts: object[], agents: object[] = [{ address: AGENT }]) =>
    query.mockImplementation(async (sql: string) => ({ rows: sql.includes("FROM agents") ? agents : pacts }));

  it("is a CSV download by default, covering the principal's agents", async () => {
    answer([pactRow]);
    const res = await get(BUYER);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toContain("pactwright-statement-GBBD47IF.csv");
    expect(res.headers.get("x-statement-rows")).toBe("1");
    expect(await res.text()).toContain(`https://studio.example/pact/${ID}`);
    expect(query.mock.calls.at(-1)![1]![0]).toEqual([BUYER, AGENT]);
  });

  it("is JSON on request", async () => {
    answer([pactRow]);
    const res = await get(BUYER, "?format=json");
    expect(res.headers.get("content-type")).toContain("application/json");
    expect((await res.json()).pacts[0]).toMatchObject({ pactId: ID, paidToSellerUsdc: "1.0000000", certificates: [] });
  });

  it("answers an account with no pacts with an empty, valid file", async () => {
    answer([], []);
    const res = await get(BUYER);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(CSV_COLUMNS.join(",") + "\r\n");
  });

  it("says so in a header when the statement is cut off", async () => {
    answer(Array.from({ length: STATEMENT_LIMIT + 1 }, (_, i) => ({ ...pactRow, pact_id: i.toString(16).padStart(64, "0") })));
    const res = await get(BUYER);
    expect(res.headers.get("x-statement-truncated")).toContain(String(STATEMENT_LIMIT));
    expect(res.headers.get("x-statement-rows")).toBe(String(STATEMENT_LIMIT));
  });

  it("refuses a bad address or format without reading anything, and answers 503 when the index is down", async () => {
    expect((await get("nope")).status).toBe(400);
    expect((await get(BUYER, "?format=xlsx")).status).toBe(400);
    expect(query).not.toHaveBeenCalled();
    query.mockRejectedValue(new Error("down"));
    const down = await get(BUYER);
    expect(down.status).toBe(503);
    expect(down.headers.get("retry-after")).toBe("60");
  });
});
