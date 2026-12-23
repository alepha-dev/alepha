import { expect, test } from "./fixtures.ts";

/**
 * The unit specs prove the fixtures satisfy their response schemas. They cannot
 * prove the components RENDER, and that is the gap this suite closes: every
 * failure mode found while building these pages was invisible to a green unit
 * run.
 *
 *   - a controller left out of the module answered "Action not found" and drew
 *     an empty table;
 *   - a page left out of the layout's `children` still resolved and still
 *     returned 200, but rendered outside DialogProvider, so any component
 *     calling useDialog threw on sight.
 *
 * So each spec asserts CONTENT from the fixtures, never a status code, and the
 * shell assertion is what catches the second failure: the `Pages` group label
 * only exists when the page is inside the layout.
 */
const PAGES = [
  { path: "dashboard", heading: "Admin: dashboard", content: "Users" },
  { path: "users", heading: "Admin: users", content: "ada@alepha.dev" },
  // A person is named by their name, not their email (#Q3791).
  { path: "sessions", heading: "Admin: sessions", content: "Ada Lovelace" },
  { path: "keys", heading: "Admin: API keys", content: "CI pipeline" },
  { path: "jobs", heading: "Admin: jobs", content: "digests.send-weekly" },
  { path: "files", heading: "Admin: files", content: "quarterly-report.pdf" },
  {
    path: "notifications",
    heading: "Admin: notifications",
    content: "Ada Lovelace",
  },
  { path: "parameters", heading: "Admin: parameters", content: "Limits" },
  { path: "analytics", heading: "Admin: analytics", content: "Page views" },
  { path: "payments", heading: "Admin: payments", content: "pi_showcase" },
  {
    path: "webhooks",
    heading: "Admin: webhooks",
    content: "fulfilment.example.app",
  },
  { path: "audits", heading: "Admin: audit log", content: "user:login" },
] as const;

test.describe("admin pages", () => {
  for (const page of PAGES) {
    test(`${page.path} renders inside the shell, with fixture data`, async ({
      page: browser,
    }) => {
      await browser.goto(`/pages/admin/${page.path}`);

      await expect(
        browser.getByRole("heading", { name: page.heading }),
      ).toBeVisible();

      // Proves the page is a child of the layout. A page declared but missing
      // from `children` renders on its own, without the sidebar and without
      // the providers the layout mounts.
      await expect(
        browser.locator('[data-sidebar="group-label"]').filter({
          hasText: "Pages",
        }),
      ).toBeVisible();

      await expect(browser.getByText(page.content).first()).toBeVisible();
    });
  }

  test("a job opens on its own page, and a run opens in a drawer with its logs", async ({
    page,
  }) => {
    await page.goto("/pages/admin/jobs");
    await page.getByText("digests.send-weekly").click();

    // A real page now, not a drawer over the list: the URL carries the job.
    await expect(page).toHaveURL(/\/admin\/jobs\/digests\.send-weekly/);

    // A fixture with a failed and a running row, so both states render.
    await expect(page.getByText("Failed").first()).toBeVisible();
    await expect(page.getByText("Running").first()).toBeVisible();

    // A failed run opens in the drawer, linked through ?execution=, with its
    // error in full and its log as lines.
    await page.getByText("Failed").first().click();
    await expect(page).toHaveURL(/[?&]execution=/);
    const drawer = page.getByRole("dialog");
    await expect(
      drawer.getByText("SMTP refused the connection").first(),
    ).toBeVisible();
    await expect(
      drawer.getByText("Starting digests.send-weekly"),
    ).toBeVisible();
  });

  test("a parameter opens its version history", async ({ page }) => {
    await page.goto("/pages/admin/parameters");
    await page.getByText("Limits", { exact: true }).click();

    // One version per status the panel draws differently.
    await expect(page.getByText("Current").first()).toBeVisible();
    await expect(page.getByText("Expired").first()).toBeVisible();
  });

  test("the key table shows each key's status and filters on it", async ({
    page,
  }) => {
    await page.goto("/pages/admin/keys");

    // Revoked keys are left out by default: today's view, spelled out as a
    // filter on the other three statuses.
    const table = page.getByRole("table");
    await expect(table.getByText("CI pipeline")).toBeVisible();
    for (const status of ["Active", "Expiring", "Expired"]) {
      await expect(
        table.getByRole("cell", { name: status, exact: true }).first(),
      ).toBeVisible();
    }
    await expect(table.getByText("Laptop scratch")).toHaveCount(0);

    // Add Revoked to the filter and the revoked key appears, without a revoke
    // action of its own.
    await page.getByRole("combobox").filter({ hasText: "3 values" }).click();
    await page.getByRole("option", { name: "Revoked", exact: true }).click();
    await page.keyboard.press("Escape");
    await expect(table.getByText("Laptop scratch")).toBeVisible();
    await expect(
      table.getByRole("cell", { name: "Revoked", exact: true }),
    ).toBeVisible();
  });

  test("a user row reaches its detail page", async ({ page }) => {
    await page.goto("/pages/admin/users");
    await page.getByText("ada@alepha.dev").first().click();

    // `AdminUsers` pushes a HARDCODED /admin/users/:id, which is why that
    // route is registered outside /pages. A crawl found nine dangling links
    // the first time it was not.
    await expect(page).toHaveURL(/\/admin\/users\//);
    await expect(page.getByText("ada@alepha.dev").first()).toBeVisible();
  });
});
