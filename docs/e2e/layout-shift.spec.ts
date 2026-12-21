import { expect, type Page, test } from "@playwright/test";

/**
 * The layout shift a hard load of a doc page causes, summed the way the
 * site's `ui.layout-shift` rule sums it: every shift without recent input.
 * The prerendered page has to paint at its final layout: the "On this page"
 * rail, the sidebar's stored width and the status bar must not move the
 * content once React has hydrated.
 */
const loadShift = async (page: Page, path: string): Promise<number> => {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(500);
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        let total = 0;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries() as (PerformanceEntry & {
            value: number;
            hadRecentInput: boolean;
          })[]) {
            if (!entry.hadRecentInput) total += entry.value;
          }
        }).observe({ type: "layout-shift", buffered: true });
        setTimeout(() => resolve(total), 200);
      }),
  );
};

const PAGES = [
  "/docs/guides-frontend-routing",
  "/lore/docs/agents-assistant",
  "/bay/docs/guides-backups",
];

test.describe("Layout shift on doc pages", () => {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1600, height: 900 },
  ]) {
    test(`a hard load does not shift at ${viewport.width}px`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      for (const path of PAGES) {
        expect(await loadShift(page, path), path).toBeLessThan(0.02);
      }
    });
  }

  test("a stored sidebar width is painted before hydration", async ({
    page,
  }) => {
    await page.addInitScript(() =>
      localStorage.setItem("alepha-docs-sidebar-width", "400"),
    );
    for (const path of PAGES) {
      expect(await loadShift(page, path), path).toBeLessThan(0.02);
    }
    const sidebar = page.getByRole("navigation", {
      name: "Documentation explorer",
    });
    expect((await sidebar.boundingBox())?.width).toBe(400);
  });
});
