/** `pnpm db:unseed` deletes by ids read out of `seed.sql`: this pins that it reads all of them, and only ids. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { seededKeys, seededRoots } from "../../../../migrations/unseed.mjs";

const sql = readFileSync(new URL("../../../../migrations/seed.sql", import.meta.url), "utf8");

describe("the ids db:unseed deletes", () => {
  it("finds every seeded pact, as whole pact ids", () => {
    const pacts: string[] = seededKeys(sql, "pacts");
    expect(pacts).toHaveLength(20);
    for (const id of pacts) expect(id).toMatch(/^[0-9a-f]{64}$/);
  });

  it("finds every seeded account, as whole addresses", () => {
    for (const [table, count] of [["sellers", 5], ["agents", 6]] as const) {
      const keys: string[] = seededKeys(sql, table);
      expect(keys, table).toHaveLength(count);
      for (const key of keys) expect(key).toMatch(/^G[A-Z2-7]{55}$/);
    }
  });

  it("matches batches by root, so a real batch with a seeded id is left alone", () => {
    for (const root of seededRoots(sql)) expect(root).toMatch(/^[0-9a-f]{64}$/);
    expect(seededRoots(sql).length).toBeGreaterThanOrEqual(3);
  });
});
