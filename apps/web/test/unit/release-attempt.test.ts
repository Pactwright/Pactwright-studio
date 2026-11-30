/**
 * ADR-021: the one function behind the release button and `POST /api/pacts/{id}/release`. What is pinned:
 * cheap refusals come before any network call, nothing reaches the sponsor without a clean simulation, a
 * pact is locked while a submit lands, and each outcome has one status and one sentence.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/pacts", () => ({ getPactById: vi.fn() }));
vi.mock("@/lib/release-chain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/release-chain")>();
  return { ...actual, currentLedger: vi.fn() };
});

import { getPactById } from "@/lib/pacts";
import { currentLedger, type BuildRelease } from "@/lib/release-chain";
import { attemptRelease, CLIENT_WINDOW, explainOutcome, PACT_LOCK_MS, statusOf, type ReleaseOutcome } from "@/lib/release-attempt";
import { clientKey, releaseResponse } from "@/lib/release-http";
import { Throttle } from "@/lib/throttle";

const ID = "a8".repeat(32);
const ENV = {
  STELLAR_NETWORK: "testnet",
  STELLAR_RPC_URL: "https://rpc.example",
  PACT_CONTRACT_ID: "CPACT",
  RECEIPT_ANCHOR_ID: "CANCHOR",
  FACILITATOR_URL: "https://facilitator.example",
  FACILITATOR_API_KEY: "k".repeat(32),
} as unknown as NodeJS.ProcessEnv;

const releasable: BuildRelease = async () => ({
  simulation: { minResourceFee: "100", transactionData: { build: () => ({ ext: () => ({ switch: () => 0 }) }) as never } },
  built: { toXDR: () => "XDR" },
});
const failsWith =
  (code: number): BuildRelease =>
  async () => ({ simulation: { error: `HostError: Error(Contract, #${code})` } });

const submitted = () => vi.fn(async () => Response.json({ success: true, transaction: "f".repeat(64) }));

let clock = 1_000_000;
let throttle: Throttle;

beforeEach(() => {
  vi.clearAllMocks();
  clock = 1_000_000;
  throttle = new Throttle(() => clock);
});

describe("attemptRelease", () => {
  it("refuses a bad id before anything else", async () => {
    const build = vi.fn(releasable);
    expect(await attemptRelease("not-a-pact", "c", { throttle, build, env: ENV })).toEqual({ kind: "bad-id" });
    expect(build).not.toHaveBeenCalled();
  });

  it("simulates, then submits through the sponsor", async () => {
    const fetchImpl = submitted();
    const outcome = await attemptRelease(ID.toUpperCase(), "c", { throttle, build: releasable, fetchImpl: fetchImpl as never, env: ENV });
    expect(outcome).toEqual({ kind: "submitted", txHash: "f".repeat(64), feeStroops: null });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("locks the pact after a submit, so a second press can't spend another fee", async () => {
    const fetchImpl = submitted();
    await attemptRelease(ID, "c1", { throttle, build: releasable, fetchImpl: fetchImpl as never, env: ENV });
    const again = await attemptRelease(ID, "c2", { throttle, build: releasable, fetchImpl: fetchImpl as never, env: ENV });
    expect(again).toEqual({ kind: "throttled", retryAfterSeconds: PACT_LOCK_MS / 1000, reason: "pact" });
    expect(fetchImpl).toHaveBeenCalledOnce();

    clock += PACT_LOCK_MS;
    expect((await attemptRelease(ID, "c2", { throttle, build: failsWith(4), env: ENV })).kind).toBe("closed-on-chain");
  });

  it("limits one client to a window of attempts across pacts", async () => {
    for (let i = 0; i < CLIENT_WINDOW.limit; i++) {
      await attemptRelease(String(i).padStart(64, "0"), "same", { throttle, build: failsWith(10), env: ENV });
    }
    const outcome = await attemptRelease(ID, "same", { throttle, build: releasable, env: ENV });
    expect(outcome).toMatchObject({ kind: "throttled", reason: "client" });
  });

  it("never reaches the sponsor when simulation fails, and leaves the pact unlocked", async () => {
    const fetchImpl = submitted();
    expect(await attemptRelease(ID, "c", { throttle, build: failsWith(3), fetchImpl: fetchImpl as never, env: ENV })).toEqual({ kind: "unknown-pact" });
    expect(await attemptRelease(ID, "c", { throttle, build: failsWith(4), fetchImpl: fetchImpl as never, env: ENV })).toEqual({ kind: "closed-on-chain" });
    expect(await attemptRelease(ID, "c", { throttle, build: failsWith(15), fetchImpl: fetchImpl as never, env: ENV })).toEqual({ kind: "rejected", code: 15 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("says until when, from the index and the chain, when the contract says not yet", async () => {
    vi.mocked(getPactById).mockResolvedValue({
      pact: { mode: "escrow", state: "funded", metered: false, silence: "refund", verdict_deadline: 900, settle_deadline: 2000 } as never,
      events: [],
    });
    vi.mocked(currentLedger).mockResolvedValue({ ok: true, ledger: { sequence: 800, secondsPerLedger: 5, measured: false } });
    expect(await attemptRelease(ID, "c", { throttle, build: failsWith(10), env: ENV })).toEqual({
      kind: "not-releasable",
      opensAtLedger: 901,
      currentLedger: 800,
    });
  });

  it("still answers 'not yet' when neither the index nor the ledger can be read", async () => {
    vi.mocked(getPactById).mockRejectedValue(new Error("db down"));
    vi.mocked(currentLedger).mockResolvedValue({ ok: false, reason: "rpc down" });
    expect(await attemptRelease(ID, "c", { throttle, build: failsWith(10), env: ENV })).toEqual({
      kind: "not-releasable",
      opensAtLedger: null,
      currentLedger: null,
    });
  });

  it("reports the chain unreachable when it is not configured or does not answer", async () => {
    expect(await attemptRelease(ID, "c", { throttle, build: releasable, env: {} as NodeJS.ProcessEnv })).toMatchObject({ kind: "chain-unreachable" });
    const down: BuildRelease = async () => {
      throw new Error("ECONNRESET");
    };
    expect(await attemptRelease(ID, "c", { throttle, build: down, env: ENV })).toEqual({ kind: "chain-unreachable", reason: "ECONNRESET" });
  });

  it("hands back the CLI command when there is no sponsor", async () => {
    const env = { ...ENV, FACILITATOR_API_KEY: "" } as NodeJS.ProcessEnv;
    const outcome = await attemptRelease(ID, "c", { throttle, build: releasable, env });
    expect(outcome.kind).toBe("no-sponsor");
    if (outcome.kind === "no-sponsor") expect(outcome.command).toContain(`release --pact_id ${ID}`);
  });

  it("unlocks after a sponsor refusal, so the visitor can retry", async () => {
    const refusing = vi.fn(async () => Response.json({ success: false, errorReason: "fee_ceiling" }, { status: 402 }));
    expect(await attemptRelease(ID, "c", { throttle, build: releasable, fetchImpl: refusing as never, env: ENV })).toMatchObject({
      kind: "sponsor-refused",
      status: 402,
      reason: "fee_ceiling",
    });
    expect(throttle.locked(`pact:${ID}`)).toEqual({ ok: true });
  });

  it("keeps the lock when the sponsor's answer was lost, because it may have sent", async () => {
    const lost = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await attemptRelease(ID, "c", { throttle, build: releasable, fetchImpl: lost as never, env: ENV })).toMatchObject({
      kind: "sponsor-unreachable",
    });
    expect(throttle.locked(`pact:${ID}`).ok).toBe(false);
  });
});

const ALL: ReleaseOutcome[] = [
  { kind: "submitted", txHash: "f".repeat(64), feeStroops: 1 },
  { kind: "bad-id" },
  { kind: "throttled", retryAfterSeconds: 9, reason: "client" },
  { kind: "throttled", retryAfterSeconds: 9, reason: "pact" },
  { kind: "unknown-pact" },
  { kind: "closed-on-chain" },
  { kind: "not-releasable", opensAtLedger: 901, currentLedger: 800 },
  { kind: "not-releasable", opensAtLedger: null, currentLedger: null },
  { kind: "rejected", code: 15 },
  { kind: "chain-unreachable", reason: "x" },
  { kind: "no-sponsor", command: "stellar contract invoke …" },
  { kind: "sponsor-refused", status: 429, reason: "slow down", retryAfterSeconds: 60 },
  { kind: "sponsor-unreachable", reason: "x" },
];

describe("statusOf and explainOutcome", () => {
  it("gives every outcome a status and a sentence that leaks no internal reason", () => {
    for (const outcome of ALL) {
      expect(statusOf(outcome)).toBeGreaterThanOrEqual(200);
      const sentence = explainOutcome(outcome);
      expect(sentence.length).toBeGreaterThan(20);
      expect(sentence).not.toMatch(/ECONN|undefined|\[object/);
    }
  });

  it("names the ledger a 'not yet' opens at", () => {
    expect(explainOutcome(ALL[6])).toContain("ledger 901");
    expect(explainOutcome(ALL[6])).toContain("at 800");
  });
});

describe("releaseResponse and clientKey", () => {
  it("answers a submission with the transaction", async () => {
    const res = releaseResponse(ID.toUpperCase(), ALL[0]);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "submitted", pactId: ID, transaction: "f".repeat(64), feeStroops: 1 });
  });

  it("sets Retry-After on a throttle and on a sponsor refusal that names one", async () => {
    expect(releaseResponse(ID, ALL[2]).headers.get("retry-after")).toBe("9");
    expect(releaseResponse(ID, ALL[11]).headers.get("retry-after")).toBe("60");
    expect(releaseResponse(ID, ALL[4]).headers.get("retry-after")).toBeNull();
  });

  it("adds the machine-readable details a caller needs", async () => {
    expect(await releaseResponse(ID, ALL[6]).json()).toMatchObject({ reason: "not-releasable", opensAtLedger: 901, currentLedger: 800 });
    expect(await releaseResponse(ID, ALL[10]).json()).toMatchObject({ reason: "no-sponsor", command: expect.stringContaining("stellar") });
    expect(await releaseResponse(ID, ALL[8]).json()).toMatchObject({ reason: "rejected", code: 15 });
  });

  it("keys clients by the first forwarded address", () => {
    const req = (h: Record<string, string>) => new Request("http://x", { headers: h });
    expect(clientKey(req({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }))).toBe("203.0.113.9");
    expect(clientKey(req({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientKey(req({}))).toBe("anonymous");
  });
});

describe("Throttle", () => {
  it("admits up to the limit, then names when to come back", () => {
    const t = new Throttle(() => clock);
    const w = { limit: 2, ms: 10_000 };
    expect(t.admit("k", w)).toEqual({ ok: true });
    clock += 4_000;
    expect(t.admit("k", w)).toEqual({ ok: true });
    expect(t.admit("k", w)).toEqual({ ok: false, retryAfterSeconds: 6 });
    clock += 6_000;
    expect(t.admit("k", w)).toEqual({ ok: true });
  });
});
