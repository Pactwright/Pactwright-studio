/**
 * ADR-021: the pact page's deadline clock. Each test is a state a visitor can land in, and what is pinned
 * is the sentence they read and whether a button is offered — a button must appear only when the chain
 * itself confirmed the release would succeed.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/release-chain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/release-chain")>();
  return { ...actual, currentLedger: vi.fn() };
});
// The form is a client component bound to a server action; here it only has to show that it was offered.
vi.mock("@/app/pact/[id]/release-form", () => ({
  ReleaseForm: ({ amount }: { amount: string }) => createElement("form", { "data-testid": "release-form" }, `Return ${amount} USDC to the buyer`),
}));

import { ReleaseClock } from "@/components/ReleaseClock";
import { currentLedger, type BuildRelease } from "@/lib/release-chain";
import { readReleaseView, type ClockPact, type ReleaseView } from "@/lib/release-view";

const ID = "a8".repeat(32);
const BUYER = "GALU5YENJWT4COJAZZ6RTJDOKLGF7HDBFTOIVP6GIAT2YC4VZEGPJTVP";
const V = 5_454_104;
const S = 5_454_464;
const NOW = 6_006_072;

const ENV = {
  STELLAR_NETWORK: "testnet",
  STELLAR_RPC_URL: "https://rpc.example",
  PACT_CONTRACT_ID: "CPACT",
  RECEIPT_ANCHOR_ID: "CANCHOR",
} as unknown as NodeJS.ProcessEnv;
const SPONSORED = { ...ENV, FACILITATOR_URL: "https://f.example", FACILITATOR_API_KEY: "k".repeat(32) } as NodeJS.ProcessEnv;

type Pact = ClockPact & { to_seller: string; to_buyer: string };

function pact(over: Partial<Pact> = {}): Pact {
  return {
    pact_id: ID,
    mode: "escrow",
    state: "funded",
    metered: false,
    silence: "refund",
    verdict_deadline: V,
    settle_deadline: S,
    cap: "1.0000000",
    buyer: BUYER,
    to_seller: "0",
    to_buyer: "0",
    ...over,
  };
}

const releasable =
  (restores: number): BuildRelease =>
  async () => ({
    simulation: {
      minResourceFee: "118340012",
      transactionData: {
        build: () =>
          ({ ext: () => ({ switch: () => (restores ? 1 : 0), value: () => ({ archivedSorobanEntries: () => Array(restores).fill(0) }) }) }) as never,
      },
    },
    built: { toXDR: () => "XDR" },
  });
const failsWith =
  (code: number): BuildRelease =>
  async () => ({ simulation: { error: `HostError: Error(Contract, #${code})` } });

const ledgerAt = (sequence: number, measured = false) =>
  vi.mocked(currentLedger).mockResolvedValue({ ok: true, ledger: { sequence, secondsPerLedger: measured ? 5.2 : 5, measured } });

const render = (p: Pact, view: ReleaseView) => renderToStaticMarkup(createElement(ReleaseClock, { pact: p, view }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("readReleaseView gathers what the clock needs without throwing", () => {
  it("does not simulate while the pact is still inside its deadlines", async () => {
    ledgerAt(V - 100);
    const build = vi.fn(releasable(0));
    const view = await readReleaseView(pact(), { env: ENV, build });
    expect(view.window).toMatchObject({ kind: "pending", opensAt: V + 1 });
    expect(view.check).toBeNull();
    expect(build).not.toHaveBeenCalled();
  });

  it("simulates once the rule says open, and carries the chain's answer", async () => {
    ledgerAt(NOW);
    const view = await readReleaseView(pact(), { env: SPONSORED, build: releasable(3) });
    expect(view.window).toMatchObject({ kind: "open", rule: "deadline" });
    expect(view.check).toMatchObject({ kind: "releasable", restores: 3 });
    expect(view.sponsored).toBe(true);
    expect(view.command).toContain("--id CPACT");
  });

  it("reports an unconfigured network as a reason, with no ledger, window or command", async () => {
    const view = await readReleaseView(pact(), { env: {} as NodeJS.ProcessEnv });
    expect(view.ledger).toEqual({ ok: false, gap: "not-connected" });
    expect(text(render(pact(), view))).toContain("This Studio isn't connected to a Stellar RPC");
    expect(text(render(pact(), view))).not.toContain("STELLAR_RPC_URL");
    expect(view.window).toBeNull();
    expect(view.command).toBeNull();
    expect(currentLedger).not.toHaveBeenCalled();
  });

  it("still knows a DENY is releasable and a closed pact is closed when the ledger can't be read", async () => {
    vi.mocked(currentLedger).mockResolvedValue({ ok: false, reason: "Stellar RPC did not answer within 6 s" });
    expect((await readReleaseView(pact({ state: "denied" }), { env: ENV, build: releasable(0) })).window).toMatchObject({ kind: "open", rule: "denied" });
    expect((await readReleaseView(pact({ state: "settled" }), { env: ENV })).window).toEqual({ kind: "closed" });
    expect((await readReleaseView(pact(), { env: ENV })).window).toBeNull();
  });

  it("turns a simulation that throws into an unreachable check, not a failed page", async () => {
    ledgerAt(NOW);
    const build: BuildRelease = async () => {
      throw new Error("ETIMEDOUT");
    };
    const view = await readReleaseView(pact(), { env: ENV, build });
    expect(view.check).toEqual({ kind: "unreachable", reason: "ETIMEDOUT" });
  });
});

describe("ReleaseClock says where the money stands", () => {
  it("releasable and sponsored: reason, how long it has waited, restore cost, and the button", async () => {
    ledgerAt(NOW);
    const html = render(pact(), await readReleaseView(pact(), { env: SPONSORED, build: releasable(3) }));
    const words = text(html);
    expect(html).toContain('data-testid="clock-releasable"');
    expect(words).toContain("The buyer's 1.00 USDC can be returned now");
    expect(words).toContain("settle deadline passed without the seller settling");
    expect(words).toContain("since ledger 5,454,465, about 32 days ago");
    expect(words).toContain("3 of its ledger entries were archived");
    expect(words).toContain("about 11.83 XLM, paid by Studio's sponsor");
    expect(words).toContain("Passed about 32 days ago");
    expect(html).toContain('data-testid="release-form"');
  });

  it("releasable but no sponsor: the CLI command instead of a button", async () => {
    ledgerAt(NOW);
    const html = render(pact(), await readReleaseView(pact(), { env: ENV, build: releasable(0) }));
    expect(html).toContain('data-testid="release-self-serve"');
    expect(html).not.toContain('data-testid="release-form"');
    expect(text(html)).toContain(`release --pact_id ${ID}`);
    expect(text(html)).toContain("the money goes to the buyer whoever sends it");
  });

  it("still inside the verdict window: who is deciding, and when it would open", async () => {
    ledgerAt(V - 720, true);
    const html = render(pact(), await readReleaseView(pact(), { env: SPONSORED, build: releasable(0) }));
    const words = text(html);
    expect(html).toContain('data-testid="clock-pending"');
    expect(words).toContain("Nobody can return the money yet");
    expect(words).toContain("this pact's policy refunds the buyer");
    expect(words).toContain(`from ledger ${(V + 1).toLocaleString("en-US")}`);
    expect(words).toContain("closing one about every 5.2 s");
    expect(html).not.toContain("release-form");
  });

  it("allowed: the seller can still settle", async () => {
    ledgerAt(S - 10);
    const p = pact({ state: "allowed" });
    expect(text(render(p, await readReleaseView(p, { env: ENV })))).toContain("The seller can still settle what it is owed.");
  });

  it("silence = pay, verdict window over: only the seller can move it until the settle deadline", async () => {
    ledgerAt(V + 5);
    const p = pact({ silence: "pay" });
    const words = text(render(p, await readReleaseView(p, { env: ENV })));
    expect(words).toContain("The seller can still settle what it is owed.");
    expect(words).toContain(`from ledger ${(S + 1).toLocaleString("en-US")}`);
  });

  it("index behind: the chain already closed it, so no button and nothing to do", async () => {
    ledgerAt(NOW);
    const html = render(pact(), await readReleaseView(pact(), { env: SPONSORED, build: failsWith(4) }));
    expect(html).toContain('data-testid="clock-closed-on-chain"');
    expect(text(html)).toContain("Studio's copy is behind");
    expect(html).not.toContain("release-form");
  });

  it("index and chain disagree: says so instead of offering a release that would fail", async () => {
    ledgerAt(NOW);
    const html = render(pact(), await readReleaseView(pact(), { env: SPONSORED, build: failsWith(10) }));
    expect(html).toContain('data-testid="clock-chain-disagrees"');
    expect(html).not.toContain("release-form");
  });

  it("contract doesn't know the pact: points at a deployment mismatch", async () => {
    ledgerAt(NOW);
    const html = render(pact(), await readReleaseView(pact(), { env: SPONSORED, build: failsWith(3) }));
    expect(html).toContain('data-testid="clock-unknown-on-chain"');
    expect(text(html)).toContain("different deployment");
  });

  it("an unexpected contract error is named by number, with no button", async () => {
    ledgerAt(NOW);
    const html = render(pact(), await readReleaseView(pact(), { env: SPONSORED, build: failsWith(15) }));
    expect(html).toContain('data-testid="clock-rejected"');
    expect(text(html)).toContain("contract error #15");
    expect(html).not.toContain("release-form");
  });

  it("simulation unreachable: 'probably', no button, try again", async () => {
    ledgerAt(NOW);
    const down: BuildRelease = async () => {
      throw new Error("ECONNREFUSED");
    };
    const html = render(pact(), await readReleaseView(pact(), { env: SPONSORED, build: down }));
    expect(html).toContain('data-testid="clock-unconfirmed"');
    expect(text(html)).not.toContain("ECONNREFUSED");
    expect(text(html)).toContain("won't offer to send anything");
    expect(html).not.toContain("release-form");
  });

  it("RPC down: exact ledgers, no claim about passed or not, and no lost-money scare", async () => {
    vi.mocked(currentLedger).mockResolvedValue({ ok: false, reason: "Stellar RPC did not answer within 6 s" });
    const html = render(pact(), await readReleaseView(pact(), { env: SPONSORED }));
    const words = text(html);
    expect(html).toContain('data-testid="clock-no-ledger"');
    expect(words).toContain("The Stellar RPC didn't answer just now");
    expect(words).not.toContain("6 s");
    expect(words).toContain("Ledger 5,454,104");
    expect(words).toContain("Not known whether it has passed");
    expect(html).toContain('data-testid="clock-cant-tell"');
    expect(words).toContain("Nothing has been lost");
    expect(words).not.toContain("Passed");
    expect(html).not.toContain("release-form");
  });

  it("closed: says where the money went", async () => {
    ledgerAt(NOW);
    const p = pact({ state: "settled", to_seller: "0.7500000", to_buyer: "0.2500000" });
    expect(text(render(p, await readReleaseView(p, { env: ENV })))).toContain("0.75 USDC went to the seller and 0.25 USDC back to the buyer");
  });

  it("exact-refund: explains there is no escrow, and shows no deadline rows", async () => {
    ledgerAt(NOW);
    const p = pact({ mode: "exact-refund", state: "paid", verdict_deadline: null, settle_deadline: null });
    const html = render(p, await readReleaseView(p, { env: ENV }));
    expect(html).toContain('data-testid="clock-not-escrow"');
    expect(text(html)).toContain("RefundVault");
    expect(html).not.toContain("deadline-rail");
  });

  it("deadlines missing from the index: says it can't tell, rather than 'None'", async () => {
    ledgerAt(NOW);
    const p = pact({ verdict_deadline: null, settle_deadline: null });
    expect(render(p, await readReleaseView(p, { env: ENV }))).toContain('data-testid="clock-unknown"');
  });
});
