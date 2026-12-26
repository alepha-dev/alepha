import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * `/folios` on a phone while the folios changed last are still on their way
 * (#Q6379): they are listed above the folders, which must not drop when they
 * arrive, and nothing may stand in their place when there are none.
 */
type Answer = "late" | "failed" | "empty";

const answerRecent = async (page: Page, answer: Answer) => {
  await page.unrouteAll();
  // The page's reads leave as one `/api/_batch`: only this one's entry changes.
  await page.route(/_batch.*listRecentFolios/, async (route) => {
    const response = await route.fetch();
    if (answer === "late") {
      await new Promise((resolve) => setTimeout(resolve, 800));
      return route.fulfill({ response });
    }
    const entries = (await response.json()) as Array<{ action: string }>;
    return route.fulfill({
      response,
      json: entries.map((entry) =>
        entry.action !== "listRecentFolios"
          ? entry
          : answer === "failed"
            ? { action: entry.action, status: 403, error: "No" }
            : { ...entry, data: [] },
      ),
    });
  });
};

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
  page.evaluate(
    () =>
      new Promise<number>((resolve) =>
        // Two frames: a shift is reported after the paint it is in.
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            resolve((window as unknown as { shifted: number }).shifted),
          ),
        ),
      ),
  );

test("the folios of a phone stay where they are when the recent ones arrive", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const t = Date.now();
  await registerAndVerify(page, `fphone${t}@example.com`, "GoodPassw0rd");
  const { id: projectId, slug } = await createProjectViaWizard(
    page,
    `FP${t}`.slice(0, 20),
  );
  const createFolio = (title: string) =>
    apiPost(page, "create", { projectId, title, content: "Body" });
  await recordShifts(page);

  const browse = page.getByTestId("folio-phone-browse");
  const recent = page.getByTestId("folio-phone-recent");
  const open = async (width: number, height: number) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/${slug}/folios`);
    await expect(browse).toBeVisible();
  };

  await test.step("one folio holds the place of one", async () => {
    await createFolio("Folio 0");
    await answerRecent(page, "late");
    await open(390, 844);
    await expect(recent).toHaveAttribute("aria-busy", "true");
    await expect(recent.locator("li")).toHaveCount(1);
    await expect(recent.getByRole("link")).toHaveCount(1);
    await expect(recent.locator("li")).toHaveCount(1);
    expect(await shifted(page)).toBeLessThan(0.05);
  });

  for (let index = 1; index < 10; index += 1) {
    await createFolio(`Folio ${index}`);
  }

  for (const [width, height] of [
    [375, 667],
    [390, 844],
  ] as const) {
    await test.step(`late, at ${width}x${height}`, async () => {
      await open(width, height);
      await expect(recent).toHaveAttribute("aria-busy", "true");
      await expect(recent.getByRole("link")).toHaveCount(4);
      await expect(recent.locator("li")).toHaveCount(4);
      expect(await shifted(page)).toBeLessThan(0.05);
    });
  }

  for (const answer of ["failed", "empty"] as const) {
    await test.step(`${answer}: no empty space`, async () => {
      await answerRecent(page, answer);
      await open(390, 844);
      await expect(page.getByRole("link", { name: "Folio 3" })).toHaveCount(1);
      await expect(recent).toHaveCount(0);
      // The folders come right under the field that opens a folio.
      const field = (await browse.getByRole("combobox").boundingBox())!;
      const first = (await browse.getByRole("link").nth(1).boundingBox())!;
      expect(first.y - (field.y + field.height)).toBeLessThan(80);
    });
  }
});
