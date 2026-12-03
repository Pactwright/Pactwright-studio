/**
 * ADR-026: Studio's own pact id and condition hash, checked against the contracts' vectors, so an
 * exact-refund pact is only shown when its id is what the contract would compute.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { conditionHashOf, pactIdOf } from "@/lib/pact-id";

const fixture = (name: string, sha: string) => {
  const raw = readFileSync(join(__dirname, "..", "fixtures", name));
  // A fixture edited by hand, instead of copied from pactwright-contracts/test-vectors, fails here.
  expect(createHash("sha256").update(raw).digest("hex"), `${name} differs from the contracts' copy`).toBe(sha);
  return JSON.parse(raw.toString("utf8")) as { cases: { name: string; input: Record<string, unknown>; output: string }[] };
};

describe("pact id and condition hash match the contracts' vectors", () => {
  it.each(fixture("pact_id.json", "50d63f8728f96461b7a62e3c5ea0b65f562f945881c73db9f73024890e599159").cases)("pact id: $name", (c) => {
    const i = c.input as { buyer: string; seller: string; nonce: string; condition_hash: string };
    expect(pactIdOf(i.buyer, i.seller, BigInt(i.nonce), i.condition_hash)).toBe(c.output);
  });

  it.each(fixture("condition_hash.json", "6661bae9d9d5a29724ffba4e16920cb8e8c8aba37f7299045f02079d4e72e67f").cases)("condition hash: $name", (c) => {
    expect(conditionHashOf(c.input.condition)).toBe(c.output);
  });

  it("refuses a nonce outside u64", () => {
    expect(() => pactIdOf("GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR", "GCATS5YOVB6ROX2WUNKGNQ2MP3GMXDMKSG2O4N5CLX3A6W4PZGZZI55U", -1n, "11".repeat(32))).toThrow(/u64/);
  });
});
