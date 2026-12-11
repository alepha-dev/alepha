import { expect, test } from "./_fixtures.ts";
import { apiPost, signInAsAdmin } from "./_helpers.ts";

/**
 * Lore's Projects tile on the admin dashboard (#Q3539), on a real Lore.
 *
 * The tile counts the instance's projects with archived ones excluded, and
 * opens the admin Projects list with the same filter, so the list's total is
 * the tile's number, whatever filter the admin left on that list last time.
 */
test.describe("admin dashboard", () => {
  test("the Projects tile leads, and its click lands on a list with the same total", async ({
    page,
  }) => {
    await signInAsAdmin(page);
    await page.goto("/admin");
    await apiPost(page, "createProject", { title: "Dashboard tile probe" });
    // A stored filter the tile's link must replace.
    await page.evaluate(() => {
      window.localStorage.setItem(
        "lore.admin.projects.filters",
        JSON.stringify({ activity: "dormant" }),
      );
    });

    await page.goto("/admin");
    const titles = page.locator('[data-slot="card-title"]');
    await expect(titles.first()).toHaveText("Projects");

    const tile = page.getByRole("link").filter({
      has: page
        .locator('[data-slot="card-title"]')
        .getByText("Projects", { exact: true }),
    });
    const value = tile.locator('[data-slot="stat-value"]');
    await expect(value).toHaveText(/^[\d,]+$/);
    const total = Number((await value.innerText()).replace(/\D/g, ""));
    expect(total).toBeGreaterThan(0);

    await tile.click();
    await expect(page).toHaveURL(/\/admin\/projects\?archived=exclude$/);
    // The boolean filter reads Yes / No (#Q3888): "Archived: No".
    await expect(page.getByRole("combobox", { name: "Archived" })).toHaveText(
      "Archived: No",
    );
    await expect(
      page.getByText(new RegExp(`·\\s*\\d+ of ${total}$`)),
    ).toBeVisible();
  });

  test("loads all four overview tiles from one getAdminOverviewStats call (#Q4966)", async ({
    page,
  }) => {
    await signInAsAdmin(page);

    const actions: string[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/api/_batch")) {
        try {
          const batch = JSON.parse(req.postData() ?? "[]") as Array<{
            action?: string;
          }>;
          for (const item of batch) {
            if (item.action) actions.push(item.action);
          }
        } catch {
          // ignore non-JSON
        }
      } else if (req.url().includes("/api/admin/overview-stats")) {
        actions.push("getAdminOverviewStats");
      } else if (req.url().includes("/api/admin/projects")) {
        actions.push("findProjects");
      } else if (req.url().includes("/api/metadata/user-stats")) {
        actions.push("getUserStats");
      } else if (req.url().includes("/api/audits")) {
        actions.push("findAudits");
      }
    });

    await page.goto("/admin");
    const titles = page.locator('[data-slot="card-title"]');
    await expect(titles).toHaveText([
      "Projects",
      "Users",
      "Connected",
      "Failed audits",
    ]);
    await expect(page.locator('[data-slot="stat-value"]').first()).toHaveText(
      /^[\d,]+$/,
    );
    await expect(page.locator('[data-slot="stat-value"]')).toHaveCount(4);

    expect(
      actions.filter((name) => name === "getAdminOverviewStats"),
    ).toHaveLength(1);
    expect(
      actions.filter((name) =>
        ["findProjects", "getUserStats", "findAudits"].includes(name),
      ),
    ).toHaveLength(0);
  });
});
