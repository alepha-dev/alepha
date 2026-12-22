import type { Page, Route } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * `prefetch` on Lore's three hover surfaces and its one visible one. What is
 * asserted is the network: the page's chunk is requested before the click, and
 * the click then requests no code at all.
 */
const scripts = (page: Page) => {
  const seen: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "script") {
      seen.push(request.url());
    }
  });
  return seen;
};

/**
 * Every script request from here on, and when the last one started or
 * ended, so a spec can wait for the code a prefetch fetches to have arrived,
 * whenever the prefetch started (#Q5836).
 */
const scriptTraffic = (page: Page) => {
  const pending = new Set<unknown>();
  let last = Date.now();
  const settle = (request: { resourceType: () => string }) => {
    if (request.resourceType() !== "script") return;
    pending.delete(request);
    last = Date.now();
  };
  page.on("request", (request) => {
    if (request.resourceType() !== "script") return;
    pending.add(request);
    last = Date.now();
  });
  page.on("requestfinished", settle);
  page.on("requestfailed", settle);
  return {
    /**
     * Resolves once no script is in flight and none started or ended for
     * `quietMs`: a prefetch that starts late still counts.
     */
    settled: async (quietMs = 750) => {
      await expect
        .poll(() => pending.size === 0 && Date.now() - last >= quietMs, {
          timeout: 15_000,
        })
        .toBe(true);
    },
  };
};

const setup = async (page: Page, name: string) => {
  const stamp = Date.now();
  await registerAndVerify(page, `${name}-${stamp}@example.com`, "GoodPassw0rd");
  const { id: projectId, slug } = await createProjectViaWizard(
    page,
    `${name}${stamp}`.slice(0, 24),
    {},
  );
  const { shortId } = await apiPost<{ shortId: number }>(page, "createQuest", {
    projectId,
    title: "A quest to hover",
    description: "Seeded so the table has a row",
    area: "Main",
    priority: "low",
    objectives: [],
    attachments: [],
  });
  return { projectId, slug, shortId };
};

test.describe("Link prefetching", () => {
  test("the sidebar fetches a page's code on hover", async ({ page }) => {
    const { slug } = await setup(page, "PrefetchNav");

    await page.goto(`/${slug}/activity`);
    await page.waitForLoadState("networkidle");

    const link = page.locator(`a[href="/${slug}/quests"]`).first();
    await expect(link).toHaveAttribute("data-prefetch", "hover");

    const seen = scripts(page);
    await link.hover();
    await expect.poll(() => seen.length).toBeGreaterThan(0);
    await page.waitForLoadState("networkidle");

    // What the hover fetched is not fetched again. The page may still load
    // chunks of its own once it renders: those are not its `lazy`.
    await link.click();
    await page.waitForURL((url) => url.pathname === `/${slug}/quests`);
    await page.waitForLoadState("networkidle");
    expect(new Set(seen).size).toBe(seen.length);
  });

  test("a Reports tab starts its query on hover, and the click paints with no request", async ({
    page,
  }) => {
    const { slug } = await setup(page, "PrefetchTab");

    await page.goto(`/${slug}/reports`);
    await expect(page.getByTestId("reports-tabs")).toBeVisible({
      timeout: 10_000,
    });
    await page.waitForLoadState("networkidle");

    const flow = await apiPath(page, "getReportsFlow");
    const reads: string[] = [];
    page.on("request", (request) => {
      const line = `${request.url()} ${request.postData()}`;
      if (line.includes(flow.split(":")[0])) {
        reads.push(line);
      }
    });

    const tab = page
      .getByTestId("reports-tabs")
      .locator(`a[href^="/${slug}/reports/flow"]`);
    await tab.hover();
    await expect.poll(() => reads.length).toBeGreaterThan(0);
    await page.waitForLoadState("networkidle");

    const before = reads.length;
    await tab.click();
    await page.waitForURL((url) => url.pathname === `/${slug}/reports/flow`);
    await expect(tab).toHaveAttribute("aria-current", "page");
    await page.waitForLoadState("networkidle");

    expect(reads.length).toBe(before);
  });

  test("a quest row fetches the quest page's code on hover", async ({
    page,
  }) => {
    const { slug, shortId } = await setup(page, "PrefetchRow");

    await page.goto(`/${slug}/quests`);
    await expect(page.getByTestId("quests-table")).toBeVisible({
      timeout: 10_000,
    });
    await page.waitForLoadState("networkidle");

    const seen = scripts(page);
    const row = page.getByTestId("quests-table").getByText("A quest to hover");
    await row.hover();
    await expect.poll(() => seen.length).toBeGreaterThan(0);
    await page.waitForLoadState("networkidle");

    const before = seen.length;
    await row.click();
    await page.waitForURL(
      (url) => url.pathname === `/${slug}/quests/${shortId}`,
    );
    await page.waitForLoadState("networkidle");
    expect(seen.length).toBe(before);
  });

  test("Home's recent projects fetch their code when visible", async ({
    page,
  }) => {
    const { slug } = await setup(page, "PrefetchHome");

    const traffic = scriptTraffic(page);
    await page.goto("/");
    await page.waitForLoadState("networkidle");

    const link = page
      .getByTestId("home-project-row")
      .locator('a[data-prefetch="visible"]');
    await expect(link).toHaveCount(1);
    await expect(link).toBeInViewport();
    // The row renders once the projects are read, which may be after the
    // page went network-idle: its visibility prefetch can start late. Wait
    // for every script it asked for to have arrived (#Q5836).
    await traffic.settled();

    // No more code from here on: the click can only work on what the row
    // already fetched. A script asked for now is held, not answered, so a
    // page whose own chunk was not prefetched never paints. Held, not
    // aborted (#Q5836): the page also loads chunks of its own once it
    // renders, which are not its `lazy`, and failing one of those sent the
    // whole page to its error screen, racing the assertion below.
    const held: Route[] = [];
    let holding = true;
    await page.route("**/*.js", (route) =>
      holding ? held.push(route) : route.continue(),
    );
    await link.click();
    await page.waitForURL((url) => url.pathname.startsWith(`/${slug}`));

    // The layout's sidebar, and what only the page itself draws: the
    // dashboard a project opens on, from its own chunk.
    await expect(page.locator('[data-slot="sidebar"]').first()).toBeVisible();
    await expect(page.getByTestId("dashboard-page")).toBeVisible();

    holding = false;
    await Promise.all(held.map((route) => route.continue()));
  });

  test("a failed chunk under a hover does not reload the page", async ({
    page,
  }) => {
    const { slug } = await setup(page, "PrefetchFail");

    await page.goto(`/${slug}/activity`);
    await page.waitForLoadState("networkidle");

    await page.evaluate(() => {
      (window as unknown as { __mark: boolean }).__mark = true;
    });
    await page.route("**/*.js", (route) => route.abort());
    await page.locator(`a[href="/${slug}/quests"]`).first().hover();
    await page.waitForTimeout(500);

    expect(
      await page.evaluate(
        () => (window as unknown as { __mark?: boolean }).__mark,
      ),
    ).toBe(true);
  });

  test("saveData fetches nothing on a hover", async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "connection", {
        value: { saveData: true },
      });
    });
    const { slug } = await setup(page, "PrefetchSave");

    const traffic = scriptTraffic(page);
    await page.goto(`/${slug}/activity`);
    await page.waitForLoadState("networkidle");
    await traffic.settled();

    const link = page.locator(`a[href="/${slug}/quests"]`).first();
    await link.hover();
    await page.waitForTimeout(500);
    await traffic.settled();

    // Not "no script since the hover": on a slow machine the page starts its
    // own lazy chunks after it went network-idle, hovered or not (#Q6120).
    // What the hover must not have fetched is the link's code, and a chunk is
    // fetched once: the same hover without `saveData` still has it to fetch.
    await page.evaluate(() => {
      (
        navigator as unknown as { connection: { saveData: boolean } }
      ).connection.saveData = false;
    });
    let fetched = false;
    page.on("response", async (response) => {
      if (response.request().resourceType() !== "script") return;
      // Only the Quests page draws the table: this is its own code.
      const code = await response.text().catch(() => "");
      fetched ||= code.includes("quests-table");
    });
    await page.mouse.move(0, 0);
    await link.hover();
    await expect.poll(() => fetched).toBe(true);
  });
});
