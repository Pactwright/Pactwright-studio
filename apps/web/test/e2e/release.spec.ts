import { expect, test } from "@playwright/test";

/**
 * ADR-021: the release board and the pact page's deadline clock, as a visitor meets them.
 *
 * This suite runs the way CI does: a seeded database and no Stellar RPC. That is the degraded mode, and it
 * is the one worth pinning in a browser — every open pact must still be listed with its deadlines, nothing
 * may claim a deadline has passed, and no button that moves money may appear. The states that need a chain
 * (releasable, closed on-chain, sponsor refused) are covered against stand-ins in `test/unit/release-*.test.ts`.
 *
 * Seed: denied escrow pacts `1c78d040…` and `3944c335…`; funded escrow pact `15d0df21…`.
 */
const DENIED = "1c78d04042f3f8680dce12a0730f1fc18d302417fbaf33e016930cc24138bff6";
const FUNDED = "15d0df2116b8214d573471de4ea4ece49f8b98c327c471165a3f2c4d643d4736";
const SETTLED = "1111111111111111111111111111111111111111111111111111111111111111";
const offline = !process.env.STELLAR_RPC_URL;

test.describe("Release board (ADR-021)", () => {
  test("lists a denied pact as returnable whatever the ledger, and links to it", async ({ page }) => {
    await page.goto("/release");

    await expect(page.locator("h1")).toContainText("Release board");
    const open = page.getByTestId("board-open");
    await expect(open.locator(`a[href="/pact/${DENIED}"]`)).toBeVisible();
    await expect(open).toContainText("Verifier denied");
  });

  test("without a Stellar RPC, says so and still lists every open pact with its deadlines", async ({ page }) => {
    test.skip(!offline, "this Studio is connected to an RPC");
    await page.goto("/release");

    await expect(page.getByTestId("board-no-ledger")).toContainText("isn't connected to a Stellar RPC");
    const unsorted = page.getByTestId("board-unsorted");
    await expect(unsorted.locator(`a[href="/pact/${FUNDED}"]`)).toBeVisible();
    await expect(unsorted).toContainText("verdict by ledger");
    // Nothing on the page may name configuration.
    await expect(page.locator("body")).not.toContainText("STELLAR_RPC_URL");
  });

  test("works without JavaScript", async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto("/release");
    await expect(page.getByTestId("board-open")).toBeVisible();
    await context.close();
  });
});

test.describe("Deadline clock on the pact page (ADR-021)", () => {
  test("a closed pact says where the money went and offers nothing", async ({ page }) => {
    await page.goto(`/pact/${SETTLED}`);

    const clock = page.getByTestId("release-clock");
    await expect(clock.getByTestId("clock-closed")).toContainText("the money has moved");
    await expect(clock.getByRole("button")).toHaveCount(0);
  });

  test("without a Stellar RPC, shows exact ledgers, claims nothing about time, and offers no button", async ({ page }) => {
    test.skip(!offline, "this Studio is connected to an RPC");
    await page.goto(`/pact/${FUNDED}`);

    const clock = page.getByTestId("release-clock");
    await expect(clock.getByTestId("clock-no-ledger")).toBeVisible();
    await expect(clock.locator(".deadline").first()).toContainText("Not known whether it has passed");
    await expect(clock.getByTestId("clock-cant-tell")).toContainText("Nothing has been lost");
    await expect(clock.getByRole("button")).toHaveCount(0);
    await expect(clock.getByTestId("release-form")).toHaveCount(0);
  });
});

test.describe("POST /api/pacts/{id}/release (ADR-021)", () => {
  test("refuses a bad id with a sentence and a reason", async ({ request }) => {
    const res = await request.post("/api/pacts/not-a-pact/release");
    expect(res.status()).toBe(400);
    expect(await res.json()).toMatchObject({ reason: "bad-id" });
  });

  test("without a Stellar RPC, answers 503 and sends nothing", async ({ request }) => {
    test.skip(!offline, "this Studio is connected to an RPC");
    const res = await request.post(`/api/pacts/${DENIED}/release`);
    expect(res.status()).toBe(503);
    const body = await res.json();
    expect(body.reason).toBe("chain-unreachable");
    expect(JSON.stringify(body)).not.toContain("STELLAR_RPC_URL");
  });
});

test.describe("Verdict section on the pact page", () => {
  test("a pact with a recorded verdict shows the on-chain decision, and says why there is no envelope without a verifier", async ({ page }) => {
    test.skip(!!process.env.VERIFIER_URL, "this Studio is connected to a verifier");
    await page.goto(`/pact/${SETTLED}`);

    const panel = page.getByTestId("verdict-panel");
    await expect(panel).toContainText("The contract recorded ALLOW");
    await expect(panel.getByTestId("envelope-no-verifier")).toContainText("isn't connected to a verifier");
    await expect(panel.getByRole("button")).toHaveCount(0);
  });

  test("a pact with no verdict has no verdict section", async ({ page }) => {
    await page.goto(`/pact/${FUNDED}`);
    await expect(page.getByTestId("verdict-panel")).toHaveCount(0);
  });
});

test.describe("Playground (ADR-023)", () => {
  test("without a demo account it says so, offers no button, and points at what does work", async ({ page }) => {
    test.skip(!!process.env.DEMO_BUYER_SECRET, "this Studio has a demo account");
    await page.goto("/try");

    await expect(page.locator("h1")).toContainText("Try a pact");
    await expect(page.getByTestId("try-off")).toContainText("isn't set up on this Studio");
    await expect(page.getByRole("button", { name: /demo pact/ })).toHaveCount(0);
    await expect(page.getByTestId("try-off").getByRole("link", { name: "simulator" })).toHaveAttribute("href", "/#simulator");
  });

  test("the home page links to it from the simulator only when it is set up", async ({ page }) => {
    await page.goto("/");
    const simulator = page.locator("#simulator");
    if (process.env.DEMO_BUYER_SECRET) {
      await expect(simulator.getByRole("link", { name: /open a real pact/ })).toHaveAttribute("href", "/try");
    } else {
      await expect(simulator.getByRole("link", { name: /browse the real pacts/ })).toHaveAttribute("href", "/pacts");
      await expect(page.locator('a[href="/try"]')).toHaveCount(0);
    }
  });
});

test.describe("Simulator", () => {
  test("links to real pacts that ended the way the scenario does", async ({ page }) => {
    await page.goto("/");
    const simulator = page.locator("#simulator");
    for (const [tab, state] of [[/Full Delivery/, "settled"], [/Partial/, "settled"], [/Hallucinated/, "released"], [/Timeout/, "released"]] as const) {
      await simulator.getByRole("tab", { name: tab }).click();
      await expect(simulator.locator(".sim-footer")).toContainText("Example, not a real transaction: Stellar Ledger #");
      await expect(simulator.getByRole("link", { name: `See real ${state} pacts` })).toHaveAttribute("href", `/pacts?state=${state}`);
    }
    await simulator.getByRole("link", { name: "See real released pacts" }).click();
    await expect(page).toHaveURL(/\/pacts\?state=released$/);
    await expect(page.locator('a[href^="/pact/"]').first()).toBeVisible();
  });
});
