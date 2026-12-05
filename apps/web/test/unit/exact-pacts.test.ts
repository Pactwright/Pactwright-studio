/**
 * ADR-026: an exact-refund pact from the facilitator is shown only when Studio's own pact id matches and
 * Horizon confirms the transfer. A record that fails a check is skipped; an unreachable source stops the
 * pass without losing its place.
 */
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { checkTerms, stroopsToDecimal, syncExactPacts, transferMatches, type ExactPactDeps, type FacilitatorPact, type TransferFacts } from "@/lib/exact-pacts";
import { conditionHashOf, pactIdOf } from "@/lib/pact-id";

const BUYER = Keypair.random().publicKey();
const SELLER = Keypair.random().publicKey();
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const condition = { kind: "json.schema", schema: { type: "object" } };
const condHash = conditionHashOf(condition);
const TX = "ef".repeat(32);
const USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const OPTS = { network: "stellar:testnet", usdcIssuer: ISSUER } as const;

function item(cursor: number, over: Partial<FacilitatorPact> = {}, terms: Record<string, unknown> = {}): FacilitatorPact {
  const nonce = String(cursor);
  return {
    cursor,
    pactId: pactIdOf(USDC_SAC, BUYER, SELLER, BigInt(nonce), condHash),
    network: "stellar:testnet",
    payer: BUYER,
    payTo: SELLER,
    asset: USDC_SAC,
    amount: "100000",
    txHash: TX,
    pactwright: { mode: "exact-refund", condition, nonce, conditionHash: condHash, resourceUrl: "https://shop.test/fortune", ...terms },
    ...over,
  };
}
const goodFacts: TransferFacts = { successful: true, ledger: 123, transfers: [{ from: BUYER, to: SELLER, assetCode: "USDC", assetIssuer: ISSUER, amount: "0.0100000" }] };

describe("checks without the network", () => {
  it("accepts a pact whose id Studio recomputes", () => {
    const r = checkTerms(item(7), OPTS);
    expect(r).toMatchObject({ ok: true, pact: { buyer: BUYER, seller: SELLER, cap: "0.0100000", resourceUrl: "https://shop.test/fortune" } });
  });

  it.each([
    ["another network", item(1, { network: "stellar:pubnet" }), /not stellar:testnet/],
    ["an escrow pact", item(1, {}, { mode: "escrow" }), /not an exact-refund/],
    ["no payer", item(1, { payer: null }), /no payer/],
    ["an id the seller made up", item(1, { pactId: "ab".repeat(32) }), /not derived/],
    ["an id bound to another contract (ADR-027, audit H-02)", item(1, { pactId: pactIdOf("CACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQLC2U", BUYER, SELLER, 1n, condHash) }), /not derived/],
    ["a token that is not this network's USDC", item(1, { asset: "CACQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQKBIFAUCQLC2U" }), /not this network's USDC/],
    ["a condition that does not hash to the stated hash", item(1, {}, { conditionHash: "00".repeat(32) }), /does not hash/],
    ["a nonce that is not a number", item(1, {}, { nonce: "x" }), /no nonce/],
    ["a zero amount", item(1, { amount: "0" }), /positive/],
  ])("refuses %s", (_name, it_, reason) => {
    const r = checkTerms(it_, OPTS);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toMatch(reason);
  });

  it("converts stroops to the seven-decimal form", () => {
    expect(stroopsToDecimal("100000")).toBe("0.0100000");
    expect(stroopsToDecimal("12345678901")).toBe("1234.5678901");
  });
});

describe("the transfer on-chain", () => {
  const pact = (checkTerms(item(7), OPTS) as { pact: Parameters<typeof transferMatches>[1] }).pact;
  it("must move exactly the cap in USDC from the buyer to the seller, in a successful transaction", () => {
    expect(transferMatches(goodFacts, pact, ISSUER)).toBeNull();
    expect(transferMatches({ ...goodFacts, successful: false }, pact, ISSUER)).toMatch(/failed/);
    expect(transferMatches({ ...goodFacts, transfers: [{ ...goodFacts.transfers[0]!, amount: "0.0010000" }] }, pact, ISSUER)).toMatch(/no USDC transfer/);
    expect(transferMatches({ ...goodFacts, transfers: [{ ...goodFacts.transfers[0]!, assetIssuer: "GFAKE" }] }, pact, ISSUER)).toMatch(/no USDC transfer/);
    expect(transferMatches({ ...goodFacts, transfers: [{ ...goodFacts.transfers[0]!, to: BUYER, from: SELLER }] }, pact, ISSUER)).toMatch(/no USDC transfer/);
  });
});

function fakePool(cursor: number | null) {
  const calls: { sql: string; params: unknown[] }[] = [];
  return {
    calls,
    pool: {
      query: vi.fn(async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (/^SELECT last_cursor/.test(sql)) return { rows: cursor === null ? [] : [{ last_cursor: String(cursor) }] };
        return { rows: [], rowCount: 1 };
      }),
    } as never,
  };
}

describe("a pass", () => {
  it("stores what checks out, skips what does not, and moves the cursor past both", async () => {
    const { pool, calls } = fakePool(null);
    const deps: ExactPactDeps = {
      network: "stellar:testnet",
      usdcIssuer: ISSUER,
      page: vi.fn(async () => ({ items: [item(1), item(2, { pactId: "ab".repeat(32) }), item(3)], next: null })),
      transfers: vi.fn(async () => goodFacts),
    };
    const r = await syncExactPacts(deps, pool);
    expect(r).toMatchObject({ read: 3, stored: 2, skipped: [{ reason: expect.stringMatching(/not derived/) }] });
    expect(calls.filter((c) => /INSERT INTO pacts/.test(c.sql))).toHaveLength(2);
    expect(calls.find((c) => /INSERT INTO pacts/.test(c.sql))!.params[4]).toBe("0.0100000");
    expect(calls.filter((c) => /INSERT INTO pact_events/.test(c.sql))[0]!.params.slice(0, 3)).toEqual([item(1).pactId, TX, 123]);
    expect(calls.at(-1)).toMatchObject({ sql: expect.stringContaining("exact_pact_cursor"), params: [3] });
  });

  it("does not show a pact Horizon has no transaction for", async () => {
    const { pool, calls } = fakePool(0);
    const deps: ExactPactDeps = { network: "stellar:testnet", usdcIssuer: ISSUER, page: async () => ({ items: [item(1)], next: null }), transfers: async () => null };
    expect(await syncExactPacts(deps, pool)).toMatchObject({ stored: 0, skipped: [{ reason: "Horizon has no such transaction" }] });
    expect(calls.some((c) => /INSERT INTO pacts/.test(c.sql))).toBe(false);
  });

  it("stops where Horizon could not be read, so that record is tried again next time", async () => {
    const { pool, calls } = fakePool(10);
    const transfers = vi.fn(async (): Promise<TransferFacts> => goodFacts);
    transfers.mockResolvedValueOnce(goodFacts).mockRejectedValueOnce(new Error("timeout"));
    const deps: ExactPactDeps = { network: "stellar:testnet", usdcIssuer: ISSUER, page: async (after) => ({ items: [item(after + 1), item(after + 2), item(after + 3)], next: null }), transfers };
    const r = await syncExactPacts(deps, pool);
    expect(r).toMatchObject({ stored: 1, stoppedAt: { cursor: 11, reason: expect.stringContaining("Horizon") } });
    expect(calls.at(-1)!.params).toEqual([11]);
  });

  it("stops when the facilitator cannot be read, and keeps its cursor", async () => {
    const { pool, calls } = fakePool(5);
    const deps: ExactPactDeps = { network: "stellar:testnet", usdcIssuer: ISSUER, page: async () => { throw new Error("HTTP 502"); }, transfers: async () => goodFacts };
    expect(await syncExactPacts(deps, pool)).toMatchObject({ read: 0, stoppedAt: { cursor: 5 } });
    // Nothing was read, so nothing is written: the stored cursor stays at 5.
    expect(calls.some((c) => /exact_pact_cursor \(/.test(c.sql))).toBe(false);
  });
});
