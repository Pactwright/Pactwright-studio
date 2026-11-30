/**
 * ADR-021: `/release`. An empty board, an unreadable database and an unreadable chain are three different
 * things to tell a visitor, and none of them may look like the others.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: vi.fn() }));
vi.mock("@/lib/release-chain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/release-chain")>();
  return { ...actual, currentLedger: vi.fn() };
});

import ReleasePage from "@/app/release/page";
import { db } from "@/lib/db";
import { BOARD_LIMIT, readBoard, sortBoard, type BoardPact } from "@/lib/release-board";
import { currentLedger } from "@/lib/release-chain";

const query = vi.fn();
const ENV_KEYS = ["STELLAR_NETWORK", "STELLAR_RPC_URL", "PACT_CONTRACT_ID", "RECEIPT_ANCHOR_ID"] as const;

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(db).mockReturnValue({ query } as unknown as ReturnType<typeof db>);
  process.env.STELLAR_NETWORK = "testnet";
  process.env.STELLAR_RPC_URL = "https://rpc.example";
  process.env.PACT_CONTRACT_ID = "CPACT";
  process.env.RECEIPT_ANCHOR_ID = "CANCHOR";
});

let n = 0;
function row(over: Partial<BoardPact> = {}): BoardPact {
  n += 1;
  return {
    pact_id: n.toString(16).padStart(64, "0"),
    mode: "escrow",
    state: "funded",
    metered: false,
    silence: "refund",
    verdict_deadline: 1_000,
    settle_deadline: 2_000,
    cap: "1.0000000",
    buyer: "GBUYER",
    seller: "GSELLER",
    created_at: new Date(Date.UTC(2026, 9, 29)),
    ...over,
  };
}

const ledgerAt = (sequence: number) =>
  vi.mocked(currentLedger).mockResolvedValue({ ok: true, ledger: { sequence, secondsPerLedger: 5, measured: false } });
const page = async () => renderToStaticMarkup(await ReleasePage());
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

describe("sortBoard", () => {
  it("splits by the contract's rule, longest-waiting and soonest-opening first", () => {
    const denied = row({ state: "denied" });
    const old = row({ verdict_deadline: 100, settle_deadline: 200 });
    const recent = row({ verdict_deadline: 1_400, settle_deadline: 3_000 });
    const soon = row({ verdict_deadline: 1_600, settle_deadline: 3_000 });
    const later = row({ verdict_deadline: 9_000, settle_deadline: 9_500 });
    const noDeadlines = row({ verdict_deadline: null, settle_deadline: null });

    const { open, pending, unsorted } = sortBoard([later, soon, recent, old, denied, noDeadlines], 1_500);
    expect(open.map((r) => r.pact.pact_id)).toEqual([denied.pact_id, old.pact_id, recent.pact_id]);
    expect(open.map((r) => r.rule)).toEqual(["denied", "deadline", "silence"]);
    expect(pending.map((r) => r.pact.pact_id)).toEqual([soon.pact_id, later.pact_id]);
    expect(unsorted).toEqual([noDeadlines]);
  });

  it("without a ledger, lists only a DENY as releasable and leaves the rest unsorted, not hidden", () => {
    const denied = row({ state: "denied" });
    const funded = row();
    const { open, pending, unsorted } = sortBoard([denied, funded], null);
    expect(open.map((r) => r.pact.pact_id)).toEqual([denied.pact_id]);
    expect(pending).toEqual([]);
    expect(unsorted).toEqual([funded]);
  });
});

describe("readBoard", () => {
  it("is unavailable when the database throws, and does not ask the chain", async () => {
    query.mockRejectedValue(new Error("connection refused"));
    expect(await readBoard()).toEqual({ kind: "unavailable" });
    expect(currentLedger).not.toHaveBeenCalled();
  });

  it("does not spend an RPC call to report an empty board", async () => {
    query.mockResolvedValue({ rows: [] });
    expect(await readBoard()).toMatchObject({ kind: "board", total: 0 });
    expect(currentLedger).not.toHaveBeenCalled();
  });

  it("asks only for escrow pacts that still hold money, and marks a truncated read", async () => {
    query.mockResolvedValue({ rows: Array.from({ length: BOARD_LIMIT + 1 }, () => row()) });
    ledgerAt(1_500);
    const view = await readBoard();
    expect(query.mock.calls[0][0]).toMatch(/mode = 'escrow' AND state IN \('funded', 'allowed', 'denied'\)/);
    expect(view).toMatchObject({ kind: "board", total: BOARD_LIMIT, truncated: true });
  });

  it("carries the reason when the chain is not configured", async () => {
    for (const k of ENV_KEYS) delete process.env[k];
    query.mockResolvedValue({ rows: [row()] });
    const view = await readBoard();
    expect(view.kind === "board" && view.ledger).toEqual({ ok: false, gap: "not-connected" });
    const html = await page();
    expect(text(html)).toContain("This Studio isn't connected to a Stellar RPC");
    expect(html).not.toContain("STELLAR_RPC_URL");
  });
});

describe("/release page", () => {
  it("empty: says there is nothing in escrow and where to look instead", async () => {
    query.mockResolvedValue({ rows: [] });
    const html = await page();
    expect(html).toContain('data-testid="board-empty"');
    expect(text(html)).toContain("nothing to release");
    expect(html).toContain('href="/pacts"');
    expect(html).not.toContain("<table");
  });

  it("database down: an alert that says no money is at risk, not an empty board", async () => {
    query.mockRejectedValue(new Error("connection refused"));
    const html = await page();
    expect(html).toContain('data-testid="board-unavailable"');
    expect(html).toContain('role="alert"');
    expect(text(html)).toContain("No money is at risk");
    expect(html).not.toContain("board-empty");
  });

  it("lists releasable pacts with the reason and how long they have waited, linking to each pact", async () => {
    const stuck = row({ verdict_deadline: 5_454_104, settle_deadline: 5_454_464 });
    query.mockResolvedValue({ rows: [stuck] });
    ledgerAt(6_006_072);
    const html = await page();
    const words = text(html);
    expect(html).toContain('data-testid="board-open"');
    expect(html).toContain(`href="/pact/${stuck.pact_id}"`);
    expect(words).toContain("1 pact holds money in escrow");
    expect(words).toContain("Seller never settled");
    expect(words).toContain("about 32 days");
    expect(html).not.toContain("board-pending");
  });

  it("nothing releasable yet: names the next ledger something opens at", async () => {
    query.mockResolvedValue({ rows: [row({ verdict_deadline: 2_219, settle_deadline: 9_000 })] });
    ledgerAt(1_500);
    const html = await page();
    expect(html).toContain('data-testid="board-none-open"');
    expect(text(html)).toContain("The next pact opens at ledger 2,220, in about 1 hour.");
    expect(html).toContain('data-testid="board-pending"');
  });

  it("chain unreadable: still lists every pact with its deadlines, and says why it can't sort them", async () => {
    const funded = row();
    const denied = row({ state: "denied" });
    query.mockResolvedValue({ rows: [funded, denied] });
    vi.mocked(currentLedger).mockResolvedValue({ ok: false, reason: "Stellar RPC did not answer within 6 s" });
    const html = await page();
    const words = text(html);
    expect(html).toContain('data-testid="board-no-ledger"');
    expect(words).toContain("The Stellar RPC didn't answer just now");
    expect(words).not.toContain("6 s");
    expect(words).toContain("Can't sort without the ledger");
    expect(html).toContain(`href="/pact/${funded.pact_id}"`);
    expect(words).toContain("verdict by ledger 1000");
    expect(html).toContain(`href="/pact/${denied.pact_id}"`);
    expect(words).toContain("Verifier denied");
  });
});
