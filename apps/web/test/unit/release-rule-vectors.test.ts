/**
 * Studio's copy of the contract's release rule (`lib/release.ts`) against what the contract actually does.
 *
 * `test/fixtures/release_rule.json` is copied from Pactwright-contracts `test-vectors/release_rule.json`,
 * which the contract's own test suite writes by calling `release` in each scenario (XC-18). If the rule
 * here and the contract ever disagree, the pact page and the keeper are telling people something false.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { releaseWindow, type ReleaseInput } from "@/lib/release";

const FILE = join(dirname(fileURLToPath(import.meta.url)), "../fixtures/release_rule.json");
const vectors = JSON.parse(readFileSync(FILE, "utf8")) as {
  version: number;
  cases: {
    name: string;
    input: { state: string; metered: boolean; silence: "refund" | "pay"; verdict_deadline: number; settle_deadline: number; ledger: number };
    output: "released" | "not_releasable" | "invalid_state";
  }[];
};

/** What the TypeScript rule must say for each answer the contract gave. */
const EXPECTED: Record<string, string> = { released: "open", not_releasable: "pending", invalid_state: "closed" };

/**
 * The sha256 of the copied file, as committed in Pactwright-contracts. Updating the copy means updating
 * this too, which makes the copy a deliberate act rather than an accidental edit.
 */
const PINNED_SHA256 = "0ee1cee3b645a8997c2750a7fe358b8f7f7aa2f5638a166bf83466cdacd1b5f2";

describe("release rule vectors from the contract (XC-18)", () => {
  it("is the file the contract wrote, unchanged", () => {
    expect(createHash("sha256").update(readFileSync(FILE)).digest("hex")).toBe(PINNED_SHA256);
    expect(vectors.version).toBe(1);
    expect(vectors.cases.length).toBeGreaterThanOrEqual(50);
  });

  it.each(vectors.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const pact: ReleaseInput = {
      mode: "escrow",
      state: c.input.state as ReleaseInput["state"],
      metered: c.input.metered,
      silence: c.input.silence,
      verdict_deadline: c.input.verdict_deadline,
      settle_deadline: c.input.settle_deadline,
    };
    expect(releaseWindow(pact, c.input.ledger).kind).toBe(EXPECTED[c.output]);
  });
});
