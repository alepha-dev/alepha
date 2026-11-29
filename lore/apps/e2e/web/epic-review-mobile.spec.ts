import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * An epic's Review tab on a phone (#Q4577, feedback #P2577), driven at
 * 393x663: the Safari iOS viewport the report was filed from.
 *
 * An open question whose context held a long string with no space (a URL's
 * query string) widened its card past the screen: the open item is a grid,
 * and an `auto` track grows to its widest unbreakable content. The tab
 * scrolled sideways and the title and context were cut at the right edge.
 * Now a long token wraps, a code block scrolls inside its card, and the
 * decision log and the reviews fit as well.
 *
 * An e2e because the claim is a width: jsdom has no layout.
 */

/**
 * One JSON call through the page's own session, failing loudly.
 */
const call = async <T>(page: Page, path: string, body: unknown): Promise<T> =>
  (await page.evaluate(
    async ({ path, body }) => {
      const r = await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
      return r.json();
    },
    { path, body },
  )) as T;

const token =
  "Qf=2048&PO=737&PO=694&PO=739&PO=7754&PO=7755&PO=7756&PO=7757&PO=7758";

test.describe("Epic Review tab on a phone", () => {
  test("at 393x663 a long unbroken token wraps instead of widening the tab", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const t = Date.now();
    await registerAndVerify(page, `erm${t}@example.com`, "GoodPassw0rd");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `ERM${t}`.slice(0, 20),
    );
    await setCapability(page, projectId, "plan", { options: { epics: true } });

    const epic = await call<{ id: number; number: number }>(
      page,
      `/api/createEpic/${projectId}`,
      { title: "Endgame chain" },
    );
    await call(page, `/api/createEpicReview/${epic.id}`, {
      summary: `Read from ${token}`,
      items: [
        {
          kind: "question",
          title: `Which step of the chain? ${token}`,
          context: `The link is ${token}, inline \`${token}\`.\n\n\`\`\`\n${token}${token}\n\`\`\``,
          suggestions: [{ label: `Split ${token}`, cost: "a rebuild" }],
          recommended: 0,
        },
        { kind: "decision", title: `Decided ${token}` },
        { kind: "change", title: `Changed ${token}` },
      ],
    });

    await page.setViewportSize({ width: 393, height: 663 });
    await page.goto(`/${slug}/epics/${epic.number}?tab=review`);
    await page.waitForLoadState("networkidle");

    const card = page.getByTestId("epic-review-question-1");
    await expect(card).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("epic-review-log-2")).toBeVisible();

    const measured = await card.evaluate((el) => {
      const tab = el.closest(".overflow-auto")!;
      const edge = tab.getBoundingClientRect().right;
      const pre = el.querySelector("pre")!;
      return {
        // The tab does not scroll sideways.
        tabScroll: tab.scrollWidth - tab.clientWidth,
        // Nothing outside a code block reaches past the tab's right edge.
        past: [...tab.querySelectorAll("*")]
          .filter(
            (it) =>
              !it.closest("pre") && it.getBoundingClientRect().right > edge + 1,
          )
          .map((it) => `${it.tagName}.${it.className}`),
        // The code block keeps its line and scrolls inside the card.
        pre: pre.getBoundingClientRect().right <= edge,
      };
    });
    expect(measured.tabScroll).toBe(0);
    expect(measured.past).toEqual([]);
    expect(measured.pre).toBe(true);

    // The text is all there, wrapped rather than cut.
    await expect(page.getByTestId("epic-review-title-1")).toContainText(token);
    await expect(page.getByTestId("epic-review-context-1")).toContainText(
      "The link is",
    );
  });
});
