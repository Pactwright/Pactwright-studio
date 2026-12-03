import { expect, test } from "@playwright/test";

/**
 * The seller doctor in a browser. CI has no public seller to check, so these cover what needs no network:
 * the form, and the refusals that happen before any request. Live checks were run by hand (ROADMAP S-27).
 */
test.describe("Seller doctor", () => {
  const check = async (page: import("@playwright/test").Page, url: string) => {
    await page.goto("/doctor");
    await page.fill("#doctor-url", url);
    await page.getByRole("button", { name: "Check it" }).click();
  };

  test("refuses a private address with a sentence, before fetching anything", async ({ page }) => {
    await check(page, "https://169.254.169.254/latest/meta-data");
    await expect(page.getByTestId("doctor-refused")).toContainText("private or local network");
  });

  test("refuses plain http", async ({ page }) => {
    await check(page, "http://seller.example/translate");
    await expect(page.getByTestId("doctor-refused")).toContainText("Only https://");
  });

  test("keeps what was typed after a refusal, so it can be corrected", async ({ page }) => {
    await check(page, "https://localhost/x");
    await expect(page.getByTestId("doctor-refused")).toBeVisible();
    await expect(page.locator("#doctor-url")).toHaveValue("https://localhost/x");
  });

  test("the seller dashboard links to it", async ({ page }) => {
    await page.goto("/merchant");
    await expect(page.getByRole("link", { name: /seller doctor/ })).toHaveAttribute("href", "/doctor");
  });
});
