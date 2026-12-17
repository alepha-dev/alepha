import { expect, test } from "@playwright/test";

/**
 * The changelog carries the most recent published Lore releases (#Q3638),
 * open, with a scope filter over them.
 *
 * ⚠️ Written against no particular release. CI builds the page from the real
 * history and a build without `LORE_API_KEY` from the sample, so a test that
 * named a quest or counted ten releases would pass on one and fail on the
 * other. Each test reads what the page shows and checks how the page treats
 * it.
 */
/**
 * The namespaces a change's scope names: `analytics,ui/admin` is in
 * `analytics` and `ui`, which is how the page groups it.
 */
const namespacesOf = (scope: string): string[] =>
  scope.split(",").map((part) => part.trim().split("/")[0]);

test.describe("Changelog", () => {
  test("shows the most recent releases, ten at most, the latest open", async ({
    page,
  }) => {
    await page.goto("/changelog");

    const releases = page.locator("article");
    const count = await releases.count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(10);

    // The newest release is open: its changes are on the page without
    // anything being clicked first.
    await expect(releases.first().locator("li").first()).toBeVisible();

    // Older releases are reachable rather than dropped.
    await expect(
      page.getByRole("link", { name: "Older releases on GitHub" }),
    ).toHaveAttribute("href", "https://github.com/alepha-dev/alepha/releases");
  });

  test("a scope button filters the timeline and writes the URL", async ({
    page,
  }) => {
    await page.goto("/changelog");
    const before = await page.locator("article li").count();
    const latest = await page.locator("article h2").first().textContent();
    // The latest release may hold Bay changes only (1.2.1 held one, #Q5129):
    // then the filter has nothing to take out of it. And with no Bay change,
    // the release opened below is an older one, not comparable.
    const outsideBay = (
      await page.locator("article li > span:first-child").allTextContents()
    ).some((scope) => !namespacesOf(scope).includes("bay"));

    await page.getByRole("radio", { name: "Bay" }).click();
    await expect(page).toHaveURL(/\?scope=bay$/);
    await expect(page.getByRole("radio", { name: "Bay" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // A scope leaves every release shut, the latest too (#Q4618): opening
    // them all at once was a render of hundreds of rows.
    await expect(page.locator("article li")).toHaveCount(0);
    for (const trigger of await page
      .locator('article [data-slot="collapsible-trigger"]')
      .all()) {
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
    }

    // Opened, every change left is Bay's, and something was filtered out.
    await page
      .locator('article [data-slot="collapsible-trigger"]')
      .first()
      .click();
    await expect(page.locator("article li").first()).toBeVisible();
    const scopes = await page
      .locator("article li > span:first-child")
      .allTextContents();
    expect(scopes.length).toBeGreaterThan(0);
    for (const scope of scopes) {
      expect(namespacesOf(scope)).toContain("bay");
    }
    const opened = await page.locator("article h2").first().textContent();
    if (outsideBay && opened === latest) {
      expect(scopes.length).toBeLessThan(before);
    }

    // All puts it back, and takes the param out of the URL with it.
    await page.getByRole("radio", { name: "All" }).click();
    await expect(page).not.toHaveURL(/scope=/);
    await expect(page.locator("article li")).toHaveCount(before);
  });

  test("?scope= accepts a raw scope token, and says so when nothing matches", async ({
    page,
  }) => {
    // Take a real scope off the page rather than naming one, and one no button
    // names: `cli`, `ui`, `lore` and `bay` are groups, read more widely. The
    // latest release alone may name none (1.2.1 was one Bay change, #Q5129),
    // so every release on the page is opened and read.
    await page.goto("/changelog");
    for (const trigger of await page
      .locator('article [data-slot="collapsible-trigger"]')
      .all()) {
      if ((await trigger.getAttribute("aria-expanded")) === "false") {
        await trigger.click();
      }
    }
    const groups = new Set(["framework", "cli", "ui", "lore", "bay"]);
    const token = (
      await page.locator("article li > span:first-child").allTextContents()
    )
      .flatMap(namespacesOf)
      .find((namespace) => !groups.has(namespace));
    test.skip(
      !token,
      "no release on the page names a scope outside the groups",
    );

    await page.goto(`/changelog?scope=${token}`);
    // The filter applies after hydration: wait for the button it shows.
    await expect(page.getByRole("radio", { name: token! })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // Shut under a scope: open the first release to read its changes.
    await page
      .locator('article [data-slot="collapsible-trigger"]')
      .first()
      .click();
    await expect(page.locator("article li").first()).toBeVisible();
    const shown = await page
      .locator("article li > span:first-child")
      .allTextContents();
    expect(shown.length).toBeGreaterThan(0);
    for (const each of shown) {
      expect(each.split(/[,/]/).map((part) => part.trim())).toContain(token!);
    }

    await page.goto("/changelog?scope=no-such-scope");
    await expect(page.locator("article")).toHaveCount(0);
    await expect(
      page.getByText(/No change in the last 10 releases/),
    ).toBeVisible();
  });

  /**
   * Ten open releases made a page 92,000 px tall (#Q4011): the older ones are
   * shut to their header and change count, and the index above the timeline
   * reaches any of them in one click, opening it.
   */
  test("shuts the older releases, and the index opens the one it jumps to", async ({
    page,
  }) => {
    await page.goto("/changelog");
    const releases = page.locator("article");
    test.skip((await releases.count()) < 2, "one release only in this build");

    const second = releases.nth(1);
    await expect(
      second.locator('[data-slot="collapsible-trigger"]'),
    ).toContainText(/\d+ changes?/);
    await expect(second.locator("li").first()).toBeHidden();

    const version = (await second.locator("h2").textContent())!.trim();
    await page
      .getByRole("navigation", { name: "Releases" })
      .getByRole("link", { name: version, exact: true })
      .click();
    await expect(page).toHaveURL(new RegExp(`#version-${version.slice(1)}$`));
    await expect(second.locator("li").first()).toBeVisible();

    // And a click on a header shuts it again.
    await second.locator('[data-slot="collapsible-trigger"]').click();
    await expect(second.locator("li").first()).toBeHidden();
  });

  /**
   * A Lore area is shown as the module path it names: `alepha/orm` is `orm`,
   * `@alepha/ui` is `ui`. With the package prefix left on, every framework
   * change would fall outside the `cli` and `ui` filters.
   */
  test("scopes are shown without the package prefix", async ({ page }) => {
    await page.goto("/changelog");
    const scopes = await page
      .locator("article li > span:first-child")
      .allTextContents();
    expect(scopes.length).toBeGreaterThan(0);
    for (const scope of scopes) {
      expect(scope).not.toMatch(/^@?alepha\//);
    }
  });
});
