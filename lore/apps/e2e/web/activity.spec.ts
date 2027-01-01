import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * The Activity page, at `/activity`.
 *
 * ⚠️ It held the project root until #Q2104 and does not any more - the
 * dashboard does. What that first half of this spec is for is unchanged
 * though: which component a route renders is a unit concern, but "the page at
 * this path is the feed, and the URL does not move under the reader" is a
 * claim about the real router and the real project layout.
 * `web/dashboard.spec.ts` pins the root's own destination from the other
 * side.
 *
 * Since the page became a `DataTable` over scoped `audits` rows, the last
 * step also pins the half that no unit test can: that a filter is answered by
 * the SERVER. The unit specs can only assert that the query was built; only a
 * real request proves it was honoured.
 */
test.describe("Activity", () => {
  test("lives at /activity, and reports what moved", async ({ page }) => {
    test.setTimeout(120_000);

    const t = Date.now();
    const email = `activity${t}@example.com`;
    const password = "GoodPassw0rd";

    await registerAndVerify(page, email, password);
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `AC${t}`.slice(0, 20),
    );

    const questTitle = `Filed${t}`;
    await apiPost(page, "createQuest", {
      projectId,
      title: questTitle,
      description: "seeded",
      area: "Main",
      priority: "medium",
      objectives: [],
      attachments: [],
    });

    await test.step("Activity is at /activity, and the URL does not move", async () => {
      await page.goto(`/${slug}/activity`);
      await page.waitForLoadState("networkidle");

      // ⚠️ Activity moved off the project root when the dashboard took it
      // (#Q2104), exactly as the quest list moved off it when Activity did.
      // The URL must not move either way: this page RENDERS at `/activity`
      // and nothing redirects to or from it. A redirect is the shape #156 was
      // about, and a per-project landing setting is the one feedback #2066
      // removed.
      expect(new URL(page.url()).pathname).toBe(`/${slug}/activity`);
      // The BREADCRUMB leaf, not a heading. The page had an `<h1>` reading
      // Activity until feedback #2090; it was removed precisely because this
      // crumb already says the word, and no sibling list page carries one.
      // Asserting here keeps the step proving what it always proved - which
      // page rendered at the root - from the surface that survived.
      await expect(
        page
          .getByRole("navigation", { name: "breadcrumb" })
          .getByText("Activity"),
      ).toBeVisible({ timeout: 15_000 });
    });

    await test.step("the quest that was just filed shows up", async () => {
      // `includeOwn` is true on this page, unlike over MCP: on your own
      // project you are the actor, and with it off this assertion would be
      // the empty state.
      await expect(page.getByText(questTitle)).toBeVisible({
        timeout: 15_000,
      });
    });

    await test.step("the quest list is still reachable, at /quests", async () => {
      await page.goto(`/${slug}/quests`);
      await page.waitForLoadState("networkidle");
      await expect(
        page.locator("[data-testid=quests-table]").getByText(questTitle),
      ).toHaveCount(1, { timeout: 15_000 });
    });

    await test.step("the dashboard's history icon goes back to Activity (#Q6830)", async () => {
      // Not a sidebar row: the Dashboard's is the one lit on the page.
      await page.goto(`/${slug}`);
      await page.waitForLoadState("networkidle");
      await expect(page.locator(`a[href="/${slug}/activity"]`)).toHaveCount(1);
      await page.getByTestId("dashboard-activity").click();
      await page.waitForURL(`**/${slug}/activity`, { timeout: 15_000 });
      // The breadcrumb leaf again, for the reason given on the first step.
      await expect(
        page
          .getByRole("navigation", { name: "breadcrumb" })
          .getByText("Activity"),
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        page
          .locator('[data-slot="sidebar"]')
          .getByRole("link", { name: "Dashboard" }),
      ).toHaveAttribute("data-active");
    });

    await test.step("the bar stays on one line on a phone, the dashboard's name readable (#Q6830)", async () => {
      const before = page.viewportSize()!;
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`/${slug}`);
      await expect(page.getByTestId("dashboard-activity")).toBeVisible();
      const bar = (await page.getByTestId("dashboard-header").boundingBox())!;
      expect(bar.height).toBeLessThan(56);
      const name = page.getByTestId("dashboard-selector-current");
      expect((await name.boundingBox())!.width).toBeGreaterThan(30);
      await page.setViewportSize(before);
      await page.goto(`/${slug}/activity`);
      await page.waitForLoadState("networkidle");
    });

    await test.step("Back to project returns to Activity, and the palette lists it (#Q6830)", async () => {
      await page.goto(`/${slug}/settings`);
      await page.waitForLoadState("networkidle");
      await page.getByTestId("settings-back-to-project").click();
      await page.waitForURL(`**/${slug}/activity`, { timeout: 15_000 });

      await page.goto(`/${slug}`);
      await page.waitForLoadState("networkidle");
      await page.keyboard.press("ControlOrMeta+k");
      const input = page.getByPlaceholder(/search/i).last();
      await expect(input).toBeVisible({ timeout: 10_000 });
      await input.fill("Activity");
      await page
        .getByRole("dialog")
        .getByRole("option", { name: /^Activity/ })
        .first()
        .click();
      await page.waitForURL(`**/${slug}/activity`, { timeout: 15_000 });
    });

    await test.step("a resource filter re-queries the server and narrows the table", async () => {
      await page.goto(`/${slug}/activity`);
      await page.waitForLoadState("networkidle");
      await expect(page.getByText(questTitle)).toBeVisible({ timeout: 15_000 });

      // Every filter on this page is an indexed column, so picking one is a
      // ROUND TRIP and not a client-side narrowing of rows already fetched.
      // That is the whole difference between this table and the feed it
      // replaced, and it is what this step exists to pin: arming the wait
      // before the click is what makes it an assertion about the request
      // rather than about the DOM settling.
      const request = page.waitForResponse(
        (response) =>
          response.url().includes("/api/") && response.status() === 200,
        { timeout: 15_000 },
      );

      // Added from the Filter menu, which opens its list.
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitem", { name: /^Resource/ }).click();
      await page.getByRole("option", { name: "Folio", exact: true }).click();
      await request;

      // Nothing wrote a folio in this project, so the quest row must go: a
      // filter that left it there would be narrowing nothing.
      await expect(page.getByText(questTitle)).toHaveCount(0, {
        timeout: 15_000,
      });
    });
  });
});
