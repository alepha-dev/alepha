import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * A stored board's first load (#Q6323): its tiles are drawn before their
 * values, and on a phone a tile is as tall as what it holds. No tile on
 * screen may move when a value arrives.
 */
const BOARDS = {
  Six: [
    "recentlyShipped",
    "completedPerWeek",
    "activeQuests",
    "activityFeed",
    "epicsInFlight",
    "heldQuests",
  ],
  // Shorter than the screen, its list last: the rows have room to stretch.
  Three: ["activeQuests", "heldQuests", "recentlyShipped"],
};

/**
 * The board's values come one card at a time, a second after the page: the
 * worst case, which a fast local server never shows.
 */
const dripValues = (page: Page) =>
  page.addInitScript(() => {
    const original = window.fetch;
    const wait = (ms: number) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    const dripped = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const response = await original(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!url.includes("/dashboard/values")) return response;
      const text = await response.text();
      const events = text.split("\n\n").flatMap((event) => {
        const data = /^data: ?(.*)$/m.exec(event)?.[1];
        const parsed = data && JSON.parse(data);
        if (!parsed?.values) return [event];
        return parsed.values.map((value: unknown) =>
          event.replace(data!, () =>
            JSON.stringify({ ...parsed, values: [value] }),
          ),
        );
      });
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        async start(controller) {
          await wait(1_000);
          for (const event of events) {
            controller.enqueue(encoder.encode(`${event}\n\n`));
            await wait(100);
          }
          controller.close();
        },
      });
      return new Response(body, {
        status: response.status,
        headers: response.headers,
      });
    };
    window.fetch = Object.assign(dripped, original);
  });

const post = async <T>(page: Page, path: string, body: unknown): Promise<T> =>
  (await page.evaluate(
    async ({ path, body }) => {
      const response = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (!response.ok) {
        throw new Error(`${path} ${response.status} ${await response.text()}`);
      }
      return response.json();
    },
    { path, body },
  )) as T;

const recordShifts = (page: Page) =>
  page.addInitScript(() => {
    const held = window as unknown as { shifted: number };
    held.shifted = 0;
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        held.shifted += (entry as unknown as { value: number }).value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  });

const shifted = (page: Page) =>
  page.evaluate(() => (window as unknown as { shifted: number }).shifted);

test("a stored board loads without moving a tile, on a phone and on a desktop", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const t = Date.now();
  await registerAndVerify(page, `pload${t}@example.com`, "GoodPassw0rd");
  const { id: projectId, slug } = await createProjectViaWizard(
    page,
    `PL${t}`.slice(0, 20),
  );

  for (let index = 0; index < 12; index += 1) {
    const quest = await apiPost<{ id: number }>(page, "createQuest", {
      projectId,
      title: `Quest number ${index}`,
      description: "",
      area: "Main",
      priority: "medium",
      objectives: [],
      attachments: [],
    });
    await post(page, `/api/acceptQuest/${quest.id}`, {});
    if (index % 2) {
      await post(page, `/api/completeQuest/${quest.id}`, {});
    }
  }
  await dripValues(page);
  await recordShifts(page);

  const cards = page.getByTestId("dashboard-card");
  const waiting = page.getByTestId("dashboard-waiting-tile");
  for (const [name, metrics] of Object.entries(BOARDS)) {
    // A dashboard of its own: the first one starts from the computed tiles.
    const board = await post<{ id: number; slug: string }>(
      page,
      `/api/projects/${projectId}/dashboards`,
      { name },
    );
    for (const metric of metrics) {
      await post(
        page,
        `/api/projects/${projectId}/dashboard/cards?dashboardId=${board.id}`,
        { metric, scope: { kind: "projects", projectIds: [projectId] } },
      );
    }
    const list = metrics.indexOf("recentlyShipped");
    const figure = metrics.indexOf("activeQuests");

    for (const [width, height] of [
      [360, 740],
      [390, 844],
      [412, 915],
      [1280, 800],
    ] as const) {
      const phone = width < 640;
      await test.step(`${name}, ${width} px wide`, async () => {
        await page.setViewportSize({ width, height });
        await page.goto(`/${slug}/dashboards/${board.slug}`);
        await expect(page.getByTestId("tile-loading").first()).toBeVisible();
        await expect(cards.filter({ visible: true })).toHaveCount(
          phone ? 1 : metrics.length,
        );
        await expect(waiting.filter({ visible: true })).toHaveCount(
          phone ? Math.min(3, metrics.length - 1) : 0,
        );

        await expect(cards.filter({ visible: true })).toHaveCount(
          metrics.length,
        );
        await expect(page.getByTestId("tile-loading")).toHaveCount(0);
        await expect(waiting).toHaveCount(0);
        // Two frames: the observer reports a shift after the paint it is in.
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        expect(await shifted(page)).toBeLessThan(0.05);

        if (phone) {
          // Sized by their content (#Q6096): a list is taller than a figure.
          const tall = await cards.nth(list).boundingBox();
          const short = await cards.nth(figure).boundingBox();
          expect(tall!.height).toBeGreaterThan(short!.height);
        }
      });
    }
  }
});
