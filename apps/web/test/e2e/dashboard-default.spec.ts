import { test, expect } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

/**
 * The newest pact is usually still in escrow, so opening the dashboards on its accounts showed a visitor
 * nothing but 0.00 USDC. With no account asked for, both open on one where a seller has been paid.
 */
test.describe("Dashboards with no account asked for", () => {
  // Opened in the hook: a parallel worker can run these hooks more than once.
  let pool: Pool;
  const pactId = randomBytes(32).toString("hex");
  const buyer = Keypair.random().publicKey();
  const seller = Keypair.random().publicKey();

  test.beforeAll(async () => {
    pool = new Pool({ connectionString: process.env.DATABASE_URL });
    await pool.query(
      `INSERT INTO pacts (pact_id, mode, buyer, seller, resource_url, cap, condition_hash, condition, metered, silence, state,
                          verdict_deadline, settle_deadline, to_seller, to_buyer, created_at)
       VALUES ($1, 'escrow', $2, $3, '', 1, $4, '{}'::jsonb, false, 'refund', 'funded', 60000000, 60001000, 0, 0, now() + interval '1 minute')`,
      [pactId, buyer, seller, "e".repeat(64)],
    );
  });

  test.afterAll(async () => {
    await pool.query("DELETE FROM pacts WHERE pact_id = $1", [pactId]);
    await pool.end();
  });

  for (const [path, label] of [["/merchant", "Revenue"], ["/principal", "Paid to sellers"]] as const) {
    test(`${path} opens on an account with money paid, not on the newest pact`, async ({ page }) => {
      await page.goto(path);
      const paid = page.locator(".stat").filter({ has: page.getByText(label, { exact: true }) }).locator(".value");
      await expect(paid).toHaveText(/\d+\.\d{2} USDC/);
      await expect(paid).not.toHaveText(/^0\.00 USDC$/);
    });
  }

  test("the newest accounts are still offered, and open when asked for", async ({ page }) => {
    await page.goto(`/merchant?seller=${seller}`);
    await expect(page.locator("h1")).toHaveText(seller);
    await page.goto(`/principal?principal=${buyer}`);
    await expect(page.locator("h1")).toHaveText(buyer);
    await page.goto("/merchant");
    await expect(page.locator(`nav a[href="/merchant?seller=${seller}"]`)).toBeVisible();
  });
});
