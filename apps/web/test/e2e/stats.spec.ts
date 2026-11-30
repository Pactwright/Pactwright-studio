import { expect, test } from "@playwright/test";

/**
 * Network stats, the seller record, the badge and the Atom feeds, against the seeded database: the SQL
 * behind them (grouping, exact sums, medians over event ledgers) only runs for real here.
 *
 * Seed: 20 pacts; seller GBBD47IF… has sold several and is registered; 10 verdict events.
 */
const SELLER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const NO_SALES = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const SETTLED = "1111111111111111111111111111111111111111111111111111111111111111";

test.describe("Network stats", () => {
  test("counts every seeded pact and adds up to the ledger", async ({ page }) => {
    await page.goto("/stats");

    await expect(page.locator("h1")).toContainText("Network stats");
    await expect(page.getByTestId("stats-totals")).toContainText("20");
    const counts = await page.getByTestId("stats-outcomes").locator("tbody tr td:nth-child(3)").allInnerTexts();
    expect(counts.map(Number).reduce((a, b) => a + b, 0)).toBe(20);
    await expect(page.getByTestId("stats-verdicts")).toContainText("ledgers from opening");
  });

  test("an outcome row links to the ledger filtered to that state", async ({ page }) => {
    await page.goto("/stats");
    await page.getByTestId("stats-outcomes").getByRole("link", { name: "Settled" }).click();
    await expect(page).toHaveURL(/\/pacts\?state=settled/);
  });
});

test.describe("Seller record", () => {
  test("shows counts, withholds rates below the sample line, and offers the badge", async ({ page }) => {
    await page.goto(`/seller/${SELLER}`);

    await expect(page.getByTestId("seller-totals")).toContainText("closed");
    await expect(page.getByTestId("seller-unrated")).toContainText("Too few closed pacts");
    await expect(page.locator("#badge-snippet")).toHaveValue(new RegExp(`/badge/${SELLER}`));
    const badge = page.getByTestId("seller-badge");
    await expect(badge).toBeVisible();
    expect(await badge.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  });

  test("an account with no indexed sales gets an explanation, not a 404 or zeros", async ({ page }) => {
    const res = await page.goto(`/seller/${NO_SALES}`);
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("seller-empty")).toBeVisible();
  });

  test("a string that is not an address is a 404", async ({ page }) => {
    const res = await page.goto("/seller/not-an-address");
    expect(res?.status()).toBe(404);
  });

  test("the pact page links to its seller's record", async ({ page }) => {
    await page.goto(`/pact/${SETTLED}`);
    await page.getByRole("link", { name: "record", exact: true }).click();
    await expect(page).toHaveURL(/\/seller\/G[A-Z2-7]{55}$/);
  });
});

test.describe("Badge and feeds", () => {
  test("the badge is an SVG for a seller, for no sales, and for a bad address", async ({ request }) => {
    const ok = await request.get(`/badge/${SELLER}`);
    expect(ok.status()).toBe(200);
    expect(ok.headers()["content-type"]).toContain("image/svg+xml");
    expect(await ok.text()).toMatch(/\d+ pacts?/);

    expect(await (await request.get(`/badge/${NO_SALES}`)).text()).toContain("no pacts indexed");

    const bad = await request.get("/badge/nope");
    expect(bad.status()).toBe(400);
    expect(bad.headers()["content-type"]).toContain("image/svg+xml");
  });

  test("the feeds are Atom and name real pacts", async ({ request }) => {
    const all = await request.get("/feed.xml");
    expect(all.headers()["content-type"]).toContain("application/atom+xml");
    const xml = await all.text();
    expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect((xml.match(/<entry>/g) ?? []).length).toBe(20);

    const one = await request.get(`/pact/${SETTLED}/feed.xml`);
    expect(await one.text()).toContain("at ledger");

    const seller = await request.get(`/seller/${SELLER}/feed.xml`);
    expect((await seller.text()).match(/<entry>/g)?.length ?? 0).toBeGreaterThan(0);

    expect((await request.get(`/pact/${"0".repeat(64)}/feed.xml`)).status()).toBe(404);
  });

  test("every page advertises the feed for readers that look for one", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator('link[rel="alternate"][type="application/atom+xml"]')).toHaveAttribute("href", /\/feed\.xml$/);
  });
});
