/**
 * ADR-024: the keepers. What is pinned: the key rules (never a raw key on pubnet), when the contract is
 * extended or restored, that nothing is released without the chain confirming it, that a refused sponsor
 * falls back to the keeper's own key, and that a run is bounded. The on-chain path was run on a local
 * network: TTL extended from ~30 to ~60 days, a due pact released, and a second pass did nothing.
 */
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { keeperKey, needsExtension, releaseDue, RELEASES_PER_RUN, TTL_THRESHOLD_LEDGERS, ttlThreshold } from "@/lib/keeper";
import type { BoardPact } from "@/lib/release-board";
import type { ChainConfig } from "@/lib/chain";

const KEY = Keypair.random();
const CONFIG = { rpcUrl: "https://rpc.example", networkPassphrase: "Test SDF Network ; September 2015", pactContractId: "CPACT", receiptAnchorId: "C2", refundVaultIds: [] } as ChainConfig;
const NOW = 10_000;

let n = 0;
function duePact(over: Partial<BoardPact> = {}): BoardPact {
  n += 1;
  return {
    pact_id: n.toString(16).padStart(64, "0"),
    mode: "escrow",
    state: "funded",
    metered: false,
    silence: "refund",
    verdict_deadline: NOW - 200,
    settle_deadline: NOW - 100,
    cap: "1.0000000",
    buyer: "GB",
    seller: "GS",
    created_at: new Date(0),
    ...over,
  };
}
const SPONSOR_ENV = { FACILITATOR_URL: "https://f.example", FACILITATOR_API_KEY: "k".repeat(32) } as unknown as NodeJS.ProcessEnv;

describe("keeperKey", () => {
  it("uses KEEPER_SECRET, falls back to the anchorer's key, and refuses a raw key on pubnet", () => {
    const anchorer = Keypair.random();
    expect(keeperKey({ KEEPER_SECRET: KEY.secret(), ANCHORER_SECRET: anchorer.secret() } as unknown as NodeJS.ProcessEnv)).toMatchObject({ ok: true });
    const fallback = keeperKey({ ANCHORER_SECRET: anchorer.secret() } as unknown as NodeJS.ProcessEnv);
    expect(fallback.ok && fallback.key.publicKey()).toBe(anchorer.publicKey());
    expect(keeperKey({ STELLAR_NETWORK: "pubnet", KEEPER_SECRET: KEY.secret() } as unknown as NodeJS.ProcessEnv)).toEqual({ ok: false, reason: "a raw keeper key is refused on pubnet" });
    expect(keeperKey({} as NodeJS.ProcessEnv)).toMatchObject({ ok: false });
    expect(keeperKey({ KEEPER_SECRET: "nope" } as unknown as NodeJS.ProcessEnv)).toEqual({ ok: false, reason: "KEEPER_SECRET is not a valid secret key" });
  });
});

describe("needsExtension", () => {
  const entry = (remaining: number | null) => ({ entry: "instance" as const, liveUntil: remaining == null ? null : NOW + remaining, remaining });

  it("leaves a contract with more than the threshold alone", () => {
    expect(needsExtension([entry(TTL_THRESHOLD_LEDGERS + 1), { ...entry(TTL_THRESHOLD_LEDGERS + 5), entry: "code" }])).toEqual({ extend: false, restore: false });
  });

  it("extends when either entry drops under the threshold", () => {
    expect(needsExtension([entry(TTL_THRESHOLD_LEDGERS + 1), { ...entry(TTL_THRESHOLD_LEDGERS - 1), entry: "code" }])).toEqual({ extend: true, restore: false });
  });

  it("restores and then extends once an entry is archived", () => {
    expect(needsExtension([entry(-5), { ...entry(100), entry: "code" }])).toEqual({ extend: true, restore: true });
  });

  it("takes an operator's threshold, ignoring one that is not a positive integer", () => {
    expect(ttlThreshold({ KEEPER_TTL_THRESHOLD_LEDGERS: "5000" } as unknown as NodeJS.ProcessEnv)).toBe(5000);
    expect(ttlThreshold({ KEEPER_TTL_THRESHOLD_LEDGERS: "-1" } as unknown as NodeJS.ProcessEnv)).toBe(TTL_THRESHOLD_LEDGERS);
    expect(ttlThreshold({ KEEPER_TTL_THRESHOLD_LEDGERS: "abc" } as unknown as NodeJS.ProcessEnv)).toBe(TTL_THRESHOLD_LEDGERS);
  });
});

describe("releaseDue", () => {
  const key = { ok: true as const, key: KEY };

  it("releases only what the chain confirms, and reports the rest", async () => {
    const [a, b, c] = [duePact(), duePact(), duePact()];
    const viaKeeper = vi.fn(async () => ({ txHash: "ab".repeat(32) }));
    const simulate = vi.fn(async (id: string) => (id === a.pact_id ? "releasable" : id === b.pact_id ? "closed" : "not-releasable") as never);
    const run = await releaseDue(CONFIG, key, NOW, {} as NodeJS.ProcessEnv, { load: async () => [a, b, c], simulate, viaKeeper });
    expect(run.records).toEqual([
      { pactId: a.pact_id, outcome: "released", via: "keeper", txHash: "ab".repeat(32) },
      { pactId: b.pact_id, outcome: "already-closed" },
      { pactId: c.pact_id, outcome: "not-releasable" },
    ]);
    expect(viaKeeper).toHaveBeenCalledOnce();
  });

  it("ignores pacts still inside their deadlines, and closed ones", async () => {
    const pending = duePact({ verdict_deadline: NOW + 50, settle_deadline: NOW + 100 });
    const closed = duePact({ state: "settled" });
    const simulate = vi.fn();
    const run = await releaseDue(CONFIG, key, NOW, {} as NodeJS.ProcessEnv, { load: async () => [pending, closed], simulate });
    expect(run).toMatchObject({ due: 0, attempted: 0, records: [] });
    expect(simulate).not.toHaveBeenCalled();
  });

  it("uses the sponsor when there is one, and falls back to the keeper key when it refuses", async () => {
    const [a, b] = [duePact(), duePact()];
    const viaSponsor = vi.fn(async (id: string) => (id === a.pact_id ? { kind: "submitted", txHash: "aa".repeat(32), feeStroops: null } : { kind: "sponsor-refused", status: 429, reason: "fee ceiling", retryAfterSeconds: null }) as never);
    const viaKeeper = vi.fn(async () => ({ txHash: "bb".repeat(32) }));
    const run = await releaseDue(CONFIG, key, NOW, SPONSOR_ENV, { load: async () => [a, b], simulate: async () => "releasable", viaSponsor, viaKeeper });
    expect(run.records.map((r) => [r.outcome, r.via])).toEqual([
      ["released", "sponsor"],
      ["released", "keeper"],
    ]);
  });

  it("says why it did nothing when there is neither a sponsor nor a key", async () => {
    const run = await releaseDue(CONFIG, { ok: false, reason: "no KEEPER_SECRET or ANCHORER_SECRET to pay fees with" }, NOW, {} as NodeJS.ProcessEnv, { load: async () => [duePact()], simulate: vi.fn() });
    expect(run).toMatchObject({ due: 1, attempted: 0, deferred: 1, skipped: "no sponsor, and no KEEPER_SECRET or ANCHORER_SECRET to pay fees with" });
  });

  it("does at most RELEASES_PER_RUN a pass and defers the rest", async () => {
    const many = Array.from({ length: RELEASES_PER_RUN + 3 }, () => duePact());
    const viaKeeper = vi.fn(async () => ({ txHash: "cc".repeat(32) }));
    const run = await releaseDue(CONFIG, key, NOW, {} as NodeJS.ProcessEnv, { load: async () => many, simulate: async () => "releasable", viaKeeper });
    expect(run).toMatchObject({ due: RELEASES_PER_RUN + 3, attempted: RELEASES_PER_RUN, deferred: 3 });
    expect(viaKeeper).toHaveBeenCalledTimes(RELEASES_PER_RUN);
  });

  it("records a failed send and carries on with the next pact", async () => {
    const [a, b] = [duePact(), duePact()];
    const viaKeeper = vi.fn().mockRejectedValueOnce(new Error("release rejected: tx_insufficient_fee")).mockResolvedValueOnce({ txHash: "dd".repeat(32) });
    const run = await releaseDue(CONFIG, key, NOW, {} as NodeJS.ProcessEnv, { load: async () => [a, b], simulate: async () => "releasable", viaKeeper });
    expect(run.records.map((r) => r.outcome)).toEqual(["failed", "released"]);
    expect(run.records[0]!.reason).toContain("tx_insufficient_fee");
  });
});
