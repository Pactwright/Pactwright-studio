/**
 * ADR-021: Studio's copy of the contract's `release` rule must agree with `lifecycle.rs` at every boundary,
 * because the page tells a person "you can" or "not yet" from it before asking the chain.
 *
 * The contract (pactwright-contracts/contracts/pact/src/lifecycle.rs::release):
 *   Denied                                                    → release (reason Denied)
 *   (Funded ∨ Allowed) ∧ now > settle_deadline                → release (reason Deadline)
 *   Funded ∧ ¬metered ∧ silence = Refund ∧ now > verdict_deadline → release (reason Silence)
 *   otherwise                                                 → NotReleasable
 */
import { describe, expect, it } from "vitest";
import {
  approxDuration,
  readDeadline,
  releaseCommand,
  releaseWindow,
  ruleReason,
  type ReleaseInput,
} from "@/lib/release";

const V = 1_000;
const S = 2_000;

function pact(over: Partial<ReleaseInput> = {}): ReleaseInput {
  return {
    mode: "escrow",
    state: "funded",
    metered: false,
    silence: "refund",
    verdict_deadline: V,
    settle_deadline: S,
    ...over,
  };
}

describe("releaseWindow mirrors the contract's release rule", () => {
  it("never applies to exact-refund pacts: there is no escrow", () => {
    expect(releaseWindow(pact({ mode: "exact-refund" }), 10 * S)).toEqual({ kind: "not-escrow" });
  });

  it.each(["settled", "released", "refunded", "paid"] as const)("is closed once the pact is %s", (state) => {
    expect(releaseWindow(pact({ state }), 10 * S)).toEqual({ kind: "closed" });
  });

  it("opens at once on a DENY, whatever the ledger", () => {
    expect(releaseWindow(pact({ state: "denied" }), 0)).toEqual({ kind: "open", rule: "denied", since: null });
  });

  describe("silence = refund, not metered", () => {
    it("is pending on the verifier up to and including the verdict deadline", () => {
      expect(releaseWindow(pact(), V)).toEqual({ kind: "pending", rule: "silence", opensAt: V + 1, holder: "verifier" });
    });

    it("opens one ledger after the verdict deadline (strict >)", () => {
      expect(releaseWindow(pact(), V + 1)).toEqual({ kind: "open", rule: "silence", since: V + 1 });
    });

    it("reports the deadline rule once the settle deadline has passed too, as the contract checks it first", () => {
      expect(releaseWindow(pact(), S + 1)).toEqual({ kind: "open", rule: "deadline", since: S + 1 });
    });
  });

  describe("silence = pay", () => {
    it("waits on the verifier, then the seller, until the settle deadline", () => {
      expect(releaseWindow(pact({ silence: "pay" }), V)).toMatchObject({ kind: "pending", holder: "verifier", opensAt: S + 1 });
      expect(releaseWindow(pact({ silence: "pay" }), V + 1)).toMatchObject({ kind: "pending", holder: "seller", opensAt: S + 1 });
      expect(releaseWindow(pact({ silence: "pay" }), S)).toMatchObject({ kind: "pending", rule: "deadline" });
    });

    it("opens one ledger after the settle deadline", () => {
      expect(releaseWindow(pact({ silence: "pay" }), S + 1)).toEqual({ kind: "open", rule: "deadline", since: S + 1 });
    });
  });

  it("never releases a metered pact on silence: only the settle deadline frees it", () => {
    expect(releaseWindow(pact({ metered: true }), V + 1)).toEqual({ kind: "pending", rule: "deadline", opensAt: S + 1, holder: "seller" });
    expect(releaseWindow(pact({ metered: true }), S + 1)).toEqual({ kind: "open", rule: "deadline", since: S + 1 });
  });

  it("holds an Allowed pact for the seller until the settle deadline, then opens", () => {
    expect(releaseWindow(pact({ state: "allowed" }), S)).toEqual({ kind: "pending", rule: "deadline", opensAt: S + 1, holder: "seller" });
    expect(releaseWindow(pact({ state: "allowed" }), S + 1)).toEqual({ kind: "open", rule: "deadline", since: S + 1 });
  });

  it("says unknown rather than guessing when the index has no deadlines", () => {
    expect(releaseWindow(pact({ settle_deadline: null }), S + 1)).toEqual({ kind: "unknown" });
    expect(releaseWindow(pact({ verdict_deadline: null }), V + 1)).toEqual({ kind: "unknown" });
  });

  it("does not need a verdict deadline for an Allowed pact", () => {
    expect(releaseWindow(pact({ state: "allowed", verdict_deadline: null }), S + 1)).toMatchObject({ kind: "open" });
  });
});

describe("readDeadline turns ledgers into words without claiming precision", () => {
  it("knows nothing about time without a current ledger", () => {
    expect(readDeadline(V, null)).toEqual({ ledger: V, passed: false, ledgersAway: 0, approx: null });
  });

  it("marks a deadline passed only after its ledger, as the contract does", () => {
    expect(readDeadline(V, V).passed).toBe(false);
    expect(readDeadline(V, V + 1).passed).toBe(true);
  });

  it("measures distance in both directions with the given close rate", () => {
    expect(readDeadline(V, V - 720, 5)).toMatchObject({ ledgersAway: 720, approx: "about 1 hour" });
    expect(readDeadline(5_454_464, 6_006_072, 5)).toMatchObject({ passed: true, approx: "about 32 days" });
  });
});

describe("approxDuration", () => {
  it.each([
    [0, "under a minute"],
    [59, "under a minute"],
    [60, "about 1 minute"],
    [90 * 60, "about 2 hours"],
    [47 * 3600, "about 47 hours"],
    [48 * 3600, "about 2 days"],
    [729 * 86400, "about 729 days"],
    [2680 * 86400, "about 7 years"],
    [-1, "an unknown time"],
    [Number.NaN, "an unknown time"],
  ])("%s s reads as %s", (seconds, words) => {
    expect(approxDuration(seconds)).toBe(words);
  });
});

describe("words for people", () => {
  it("gives every rule a reason that says where the money goes", () => {
    for (const rule of ["denied", "silence", "deadline"] as const) expect(ruleReason(rule)).toMatch(/buyer/);
  });

  it("builds the self-serve CLI command for the right contract, network and pact", () => {
    const cmd = releaseCommand("CPACT", "ab".repeat(32), "testnet");
    expect(cmd).toContain("--id CPACT");
    expect(cmd).toContain("--network testnet");
    expect(cmd).toContain(`release --pact_id ${"ab".repeat(32)}`);

    const local = releaseCommand("CPACT", "ab".repeat(32), { rpcUrl: "http://127.0.0.1:8000/rpc", passphrase: "Standalone Network ; February 2017" });
    expect(local).toContain('--rpc-url http://127.0.0.1:8000/rpc --network-passphrase "Standalone Network ; February 2017"');
    expect(local).not.toContain("--network testnet");
  });
});
