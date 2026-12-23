import { expect, test } from "./_fixtures.ts";
import { signInAsAdmin } from "./_helpers.ts";

/**
 * Admin analytics page (`/admin/analytics`).
 *
 * Smoke: the overview draws a card per dataset Lore describes, a card opens
 * its page, and Explore answers a question of one's own.
 *
 * The admin account is auto-promoted on first login because `_fixtures.ts`
 * passes `ADMIN_EMAIL` to each worker's server, the same pattern as
 * `admin-user-detail.spec.ts`.
 */
test.describe("admin analytics", () => {
  test("opens on a card per dataset, and a card opens its page", async ({
    page,
  }) => {
    // The account is created once per worker by `_fixtures.ts`; this only signs in.
    await signInAsAdmin(page);
    await page.goto("/admin/analytics");
    await page.waitForLoadState("domcontentloaded");

    const tabs = page.getByRole("navigation", { name: "Analytics" });
    await expect(tabs.getByRole("link")).toHaveText(
      [
        "Overview",
        "Activity",
        "Agent calls",
        "Visitors",
        "Uptime",
        "Errors",
        "Requests",
        "Page speed",
        "Machines",
      ],
      { timeout: 15_000 },
    );

    // More tabs than fit scroll in their row, and push nothing off the page.
    await page.setViewportSize({ width: 1000, height: 800 });
    await expect(page.getByRole("link", { name: "Explore" })).toBeInViewport({
      ratio: 1,
    });

    await tabs.getByRole("link", { name: "Visitors" }).click();
    await expect(page).toHaveURL(/view=sigil_pageviews/);
    await expect(page.getByRole("heading", { name: "Country" })).toBeVisible({
      timeout: 15_000,
    });

    await page.goBack();
    await expect(page).toHaveURL(/\/admin\/analytics$/);
  });

  test("answers a question written in Explore", async ({ page }) => {
    await signInAsAdmin(page);
    await page.goto("/admin/analytics?view=explore");
    await page.waitForLoadState("domcontentloaded");

    await page
      .getByRole("button", { name: "Dataset: Activity" })
      .click({ timeout: 15_000 });
    await page.getByRole("menuitemradio", { name: "Agent calls" }).click();
    await expect(page).toHaveURL(/dataset=mcp_calls/);
    await expect(
      page.getByRole("heading", { name: "Calls by tool" }),
    ).toBeVisible({ timeout: 15_000 });
  });
});
