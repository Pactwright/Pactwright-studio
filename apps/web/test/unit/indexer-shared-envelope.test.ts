/**
 * S-42, studio#171: two pacts with the same condition and the same delivered files have the same envelope hash.
 *
 * `verdicts` used to have that hash as its key, so the second pact's verdict was skipped without a message
 * and its receipt was built without the hash. These tests index both pacts to the end and compare each
 * receipt with the leaf the contract's formula gives. The second half covers the repair script's choices;
 * its queries run against a real Postgres, not here.
 */
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: vi.fn() }));

vi.mock("@/lib/chain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chain")>();
  return { ...actual, server: vi.fn(), contractEvents: vi.fn() };
});

import { ANCHOR_LOCK_KEY } from "@/lib/anchorer";
import { contractEvents, server, type RawEvent } from "@/lib/chain";
import { db } from "@/lib/db";
import { computeReceiptLeaf } from "@/lib/verify";
import { ANCHOR_LOCK_KEY as REPAIR_LOCK_KEY, report, sortReceipts, verdictFromEvent } from "../../../../migrations/repair-verdicts.mjs";
import { persistEvents, sync } from "../../lib/indexer";
import { decodePactEvent } from "../../lib/indexer/sources";
import { FakeChain, FakePostgres, config, openedEvent, wireFakeIndexing } from "./fake-postgres";

const pactOne = "11".repeat(32);
const pactTwo = "22".repeat(32);
const sharedHash = "ab".repeat(32);
const otherHash = "cd".repeat(32);

const event = (name: string, pactId: string, ledger: number, txHash: string, value: Record<string, unknown>): RawEvent => ({
  contractId: "CPACT",
  ledger,
  txHash,
  id: `led-${ledger}-${txHash}`,
  topics: ["pact", name],
  value: { pact_id: Buffer.from(pactId, "hex"), ...value },
});
const verdictEvent = (pactId: string, ledger: number, txHash: string, hash = sharedHash, verdict = 1, amount = 10_000_000n) =>
  event("verdict", pactId, ledger, txHash, { verdict, amount, envelope_hash: Buffer.from(hash, "hex") });
const settledEvent = (pactId: string, ledger: number, txHash: string) => event("settled", pactId, ledger, txHash, { to_seller: 10_000_000n, to_buyer: 0n });
const releasedEvent = (pactId: string, ledger: number, txHash: string) => event("released", pactId, ledger, txHash, { reason: 1, to_buyer: 10_000_000n });

let pg: FakePostgres;
let chain: FakeChain;
let errors: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  pg = new FakePostgres();
  chain = new FakeChain();
  wireFakeIndexing(vi.mocked(db), vi.mocked(server), vi.mocked(contractEvents), pg, chain);
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => errors.mockRestore());

const receiptOf = (pactId: string) => [...pg.receiptInputs].filter(([, r]) => r.pact_id === pactId);

describe("two pacts that share an envelope hash", () => {
  it("each keep their verdict, and each get a receipt with the hash in it", async () => {
    chain.events = [
      openedEvent(pactOne, 1100, "open-1"),
      openedEvent(pactTwo, 1101, "open-2"),
      verdictEvent(pactOne, 1200, "verdict-1"),
      verdictEvent(pactTwo, 1201, "verdict-2"),
      settledEvent(pactOne, 1300, "settle-1"),
      settledEvent(pactTwo, 1301, "settle-2"),
    ];
    await sync(config);

    expect([...pg.verdicts.keys()]).toEqual([`${pactOne}|delivery`, `${pactTwo}|delivery`]);
    for (const [pactId, ledger] of [[pactOne, 1300], [pactTwo, 1301]] as const) {
      const leaf = computeReceiptLeaf({ pactId, transition: "settled", toSeller: "10000000", toBuyer: "0", envelopeHash: sharedHash, ledger });
      expect(receiptOf(pactId)).toEqual([[leaf, { pact_id: pactId, envelope_hash: sharedHash }]]);
    }
    expect(errors).not.toHaveBeenCalled();
  });

  it("works for a denied pact that is released, too", async () => {
    chain.events = [
      openedEvent(pactOne, 1100, "open-1"),
      openedEvent(pactTwo, 1101, "open-2"),
      verdictEvent(pactOne, 1200, "verdict-1", sharedHash, 2, 0n),
      verdictEvent(pactTwo, 1201, "verdict-2", sharedHash, 2, 0n),
      releasedEvent(pactTwo, 1301, "release-2"),
    ];
    await sync(config);

    const leaf = computeReceiptLeaf({ pactId: pactTwo, transition: "released", toSeller: "0", toBuyer: "10000000", envelopeHash: sharedHash, ledger: 1301 });
    expect(receiptOf(pactTwo).map(([l]) => l)).toEqual([leaf]);
  });
});

describe("a verdict that arrives again", () => {
  const index = (...raw: RawEvent[]) => persistEvents(raw.map((r) => decodePactEvent(r)!));

  it("changes nothing when it is the same event", async () => {
    await index(openedEvent(pactOne, 1100, "open-1"), verdictEvent(pactOne, 1200, "verdict-1"));
    const before = JSON.stringify([...pg.verdicts]);
    await index(verdictEvent(pactOne, 1200, "verdict-1"));

    expect(JSON.stringify([...pg.verdicts])).toBe(before);
    expect(errors).not.toHaveBeenCalled();
  });

  it("says nothing when another event repeats the same verdict", async () => {
    await index(openedEvent(pactOne, 1100, "open-1"), verdictEvent(pactOne, 1200, "verdict-1"), verdictEvent(pactOne, 1201, "verdict-again"));
    expect(pg.verdicts.size).toBe(1);
    expect(errors).not.toHaveBeenCalled();
  });

  it("keeps the first verdict and logs an error when another event says something else", async () => {
    await index(openedEvent(pactOne, 1100, "open-1"), verdictEvent(pactOne, 1200, "verdict-1"), verdictEvent(pactOne, 1201, "verdict-other", otherHash, 2, 0n));

    expect([...pg.verdicts.values()]).toEqual([expect.objectContaining({ envelope_hash: sharedHash, verdict: "ALLOW" })]);
    expect(errors).toHaveBeenCalledTimes(1);
    const message = String(errors.mock.calls[0]?.[0]);
    for (const part of [pactOne, "verdict-other", sharedHash, otherHash]) expect(message).toContain(part);
  });
});

describe("the test database", () => {
  it("has the key the migrations give the real table", () => {
    const sql = readFileSync(new URL("../../../../migrations/011_verdicts_by_pact.sql", import.meta.url), "utf8");
    expect(sql).toContain("alter table verdicts drop constraint verdicts_pkey;");
    expect(sql).toContain("alter table verdicts add primary key (pact_id, milestone);");
  });

  it("refuses what the real one refuses", async () => {
    const insert = (conflict: string) => pg.query(`INSERT INTO verdicts (…) VALUES (…) ${conflict}`, [sharedHash, pactOne, "ALLOW", "1.0000000"]);
    await expect(insert("")).rejects.toThrow("verdicts_pact_id_fkey");
    pg.pacts.set(pactOne, { pact_id: pactOne, state: "funded", cap: "1.0000000", to_seller: "0.0000000", to_buyer: "0.0000000" });
    await expect(insert("ON CONFLICT (envelope_hash) DO NOTHING")).rejects.toThrow("no unique or exclusion constraint");
    expect((await insert("")).rowCount).toBe(1);
    await expect(insert("")).rejects.toThrow("verdicts_pkey");
    expect((await insert("ON CONFLICT (pact_id, milestone) DO NOTHING")).rowCount).toBe(0);
  });
});

describe("the repair script", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    leaf: "0a".repeat(32), pact_id: pactTwo, transition: "settled", ledger: 1301, batch_id: null, to_seller: "10000000", to_buyer: "0", envelope_hash: sharedHash, ...over,
  });
  const rightLeaf = computeReceiptLeaf({ pactId: pactTwo, transition: "settled", toSeller: "10000000", toBuyer: "0", envelopeHash: sharedHash, ledger: 1301 });

  it("reads a verdict event the way the indexer does", () => {
    const decoded = decodePactEvent(verdictEvent(pactTwo, 1201, "verdict-2", sharedHash, 2, 0n))!;
    expect(verdictFromEvent(decoded.data)).toEqual({ envelopeHash: sharedHash, verdict: decoded.verdict, amountStroops: decoded.amount });
  });

  it("rebuilds a pending receipt only", () => {
    const planned = "0b".repeat(32);
    const sorted = sortReceipts(
      [row(), row({ leaf: planned }), row({ leaf: "0c".repeat(32), batch_id: "4" }), row({ leaf: "0d".repeat(32), ledger: null })],
      new Set([planned]),
    );
    expect(sorted.pending.map((r: { leaf: string; rightLeaf?: string }) => [r.leaf, r.rightLeaf])).toEqual([["0a".repeat(32), rightLeaf]]);
    expect(sorted.beingAnchored.map((r: { leaf: string }) => r.leaf)).toEqual([planned]);
    expect(sorted.anchored.map((r: { leaf: string; batchId?: string }) => [r.leaf, r.batchId])).toEqual([["0c".repeat(32), "4"]]);
    expect(sorted.unreadable.map((r: { leaf: string }) => r.leaf)).toEqual(["0d".repeat(32)]);
  });

  it("says that nothing was changed unless it was told to", () => {
    const found = { verdicts: [], receipts: sortReceipts([row({ batch_id: "4" })], new Set<string>()) };
    expect(report(found, false).at(-1)).toMatch(/^Nothing was changed\. Add --apply/);
    expect(report(found, false).join("\n")).toContain(`should have been ${rightLeaf}`);
    expect(report(found, true).at(-1)).toBe("Done.");
  });

  it("waits for the same lock an anchoring run holds", () => {
    expect(REPAIR_LOCK_KEY).toBe(ANCHOR_LOCK_KEY);
  });
});
