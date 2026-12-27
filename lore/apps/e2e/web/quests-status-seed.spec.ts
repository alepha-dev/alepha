import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * `?status=` on the quests page — the drill-through target a dashboard card
 * links to.
 *
 * The filtering itself is the easy half. The half that needs an e2e is the
 * one #156 got wrong: the removed `?view=kanban` param seeded page state
 * from the URL through an effect that also RESTORED the param when it found
 * it missing, and `useRouterState` is a global store — so the outgoing
 * render on the way out of the page saw the next route's empty query and
 * bounced the user straight back. Every sidebar link was dead, and nothing
 * short of driving a real navigation catches that.
 *
 * So the assertions here are: the seed applies, an unknown value is ignored
 * rather than fatal, and — the point — leaving the page actually leaves it.
 *
 * The last two steps cover the other direction, added when the table's
 * filters became generically linkable: a link carries more than `?status=`,
 * and the toolbar's Share item is what writes one. Share is the ONLY write
 * side there is, which is what keeps the steps above true.
 */
test.describe("Quests — the URL seeds the filters", () => {
  test("seeds on arrival, ignores nonsense, and never traps the reader", async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);

    // Read back through `navigator.clipboard.readText` in the Share step:
    // asserting the toast alone would pass on a handler that copied the
    // wrong URL.
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);

    const t = Date.now();
    const email = `qstatus${t}@example.com`;
    const password = "GoodPassw0rd";

    await registerAndVerify(page, email, password);
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `QS${t}`.slice(0, 20),
    );

    const newTitle = `Untouched${t}`;
    const acceptedTitle = `InFlight${t}`;

    for (const title of [newTitle, acceptedTitle]) {
      const quest = await apiPost<{ id: number }>(page, "createQuest", {
        projectId,
        title,
        description: "seeded",
        area: "Main",
        priority: "medium",
        objectives: [],
        attachments: [],
      });
      if (title === acceptedTitle) {
        // GET, not POST: an `$action` with no `body` schema derives a GET
        // route, and `acceptQuest` has none.
        await page.evaluate(async (id) => {
          const r = await fetch(`/api/acceptQuest/${id}`, {
            method: "POST",
            credentials: "include",
          });
          if (!r.ok) throw new Error(`accept ${r.status}`);
        }, quest.id);
      }
    }

    /**
     * ⚠️ Every assertion below is scoped to the TABLE, never to the page.
     * An accepted quest is also listed in the questlog rail down the left of
     * this page, so a page-wide text matcher finds it whatever the filter
     * says — and that rail is precisely why a dashboard drill-through targets
     * `status=todo`.
     */
    const table = page.locator("[data-testid=quests-table]");

    await test.step("no param means no filter", async () => {
      await page.goto(`/${slug}/quests`);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText(newTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(table.getByText(acceptedTitle)).toHaveCount(1);
    });

    await test.step("an unknown status is ignored, not fatal", async () => {
      // "Ignored" means the page behaves exactly as if the param were not
      // there — not "shows nothing", and not "resets the reader's filter".
      await page.goto(`/${slug}/quests?status=not-a-status`);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText(newTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(table.getByText(acceptedTitle)).toHaveCount(1);
    });

    await test.step("?status=todo narrows the list", async () => {
      await page.goto(`/${slug}/quests?status=todo`);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText(newTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(table.getByText(acceptedTitle)).toHaveCount(0);
    });

    await test.step("the sidebar still works from a seeded URL", async () => {
      // The #156 regression, exactly: from a page whose state came out of the
      // query string, click away and stay away.
      await page.getByRole("link", { name: "Reports", exact: true }).click();
      await page.waitForURL(`**/${slug}/reports`, { timeout: 15_000 });

      // Not just "the URL changed once" — the bounce happened on the OUTGOING
      // render, so it looked like an instant return. Give it a real chance to
      // fire before believing the navigation stuck.
      await page.waitForLoadState("networkidle");
      expect(new URL(page.url()).pathname).toBe(`/${slug}/reports`);
      expect(new URL(page.url()).search).toBe("");
    });

    await test.step("the seed does not become the reader's stored filter", async () => {
      await page.goto(`/${slug}/quests`);
      await page.waitForLoadState("networkidle");
      // Two things at once. The param must not reappear in the address bar
      // (the #156 write-back), and the seed must not have been persisted as
      // though the reader had chosen it: DataTable writes filters from
      // `form:changed` / `form:submit:success`, never on mount, so arriving
      // through a link leaves the stored preference alone.
      expect(new URL(page.url()).search).toBe("");
      await expect(table.getByText(acceptedTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
    });

    await test.step("a link carries more than one filter", async () => {
      // `?status=` was hand-mapped for its own sake once. Every key of the
      // table's filter schema is read now, which is what makes a link like
      // `?status=todo&tag=needs-answer` mean something.
      await page.goto(`/${slug}/quests?status=todo&search=${newTitle}`);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText(newTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(table.getByText(acceptedTitle)).toHaveCount(0);
    });

    await test.step("Share copies a link back to the same view", async () => {
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitem", { name: "Share filters" }).click();

      const copied = await page.evaluate(() => navigator.clipboard.readText());
      const shared = new URL(copied);
      expect(shared.pathname).toBe(`/${slug}/quests`);
      expect(shared.searchParams.get("status")).toBe("todo");
      expect(shared.searchParams.get("search")).toBe(newTitle);

      // The round trip is the claim worth testing: a link nobody can open
      // back into the same list is a copy button, not a share.
      await page.goto(copied);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText(newTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(table.getByText(acceptedTitle)).toHaveCount(0);
    });

    await test.step("a saved set of filters loads after a reload", async () => {
      const filter = page.getByRole("button", { name: "Filter", exact: true });
      await page.goto(`/${slug}/quests?status=todo&search=${newTitle}`);
      await expect(table.getByText(newTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await filter.click();
      await page.getByRole("menuitem", { name: "Presets" }).click();
      await page.getByRole("menuitem", { name: "Save preset" }).click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByRole("textbox").fill("Mine to start");
      // The set is kept with the member's preferences, on the server.
      const kept = page.waitForResponse((response) =>
        /preference/i.test(response.url()),
      );
      await dialog.getByRole("textbox").press("Enter");
      expect((await kept).ok()).toBe(true);

      await page.goto(`/${slug}/quests`);
      await expect(table.getByText(acceptedTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await filter.click();
      await page.getByRole("menuitem", { name: "Presets" }).click();
      await page
        .getByRole("menuitem", { name: "Mine to start", exact: true })
        .click();
      await expect(table.getByText(acceptedTitle)).toHaveCount(0, {
        timeout: 15_000,
      });
      await expect(table.getByText(newTitle)).toHaveCount(1);
    });

    await test.step("two tabs that each save a set keep both (#Q6381)", async () => {
      const save = async (tab: Page, name: string) => {
        await tab.getByRole("button", { name: "Filter", exact: true }).click();
        await tab.getByRole("menuitem", { name: "Presets" }).click();
        await tab.getByRole("menuitem", { name: "Save preset" }).click();
        const box = tab.getByRole("alertdialog").getByRole("textbox");
        await box.fill(name);
        const kept = tab.waitForResponse((response) =>
          /preference/i.test(response.url()),
        );
        await box.press("Enter");
        expect((await kept).ok()).toBe(true);
      };
      const url = `/${slug}/quests?status=todo`;
      const other = await page.context().newPage();
      for (const tab of [page, other]) {
        await tab.goto(url);
        await expect(tab.getByText(newTitle)).toHaveCount(1, {
          timeout: 15_000,
        });
      }
      await save(page, "From the first tab");
      await save(other, "From the second tab");
      await other.close();

      await page.goto(url);
      await expect(table.getByText(newTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitem", { name: "Presets" }).click();
      for (const name of [
        "Mine to start",
        "From the first tab",
        "From the second tab",
      ]) {
        await expect(
          page.getByRole("menuitem", { name, exact: true }),
        ).toBeVisible();
      }
      await page.goto(url);
    });

    await test.step("?epic= takes several epics and the no-epic sentinel", async () => {
      // The Epic filter (#Q3270). Seeded last: a draft epic's quest is out of
      // the backlog, so the steps above never see it.
      await setCapability(page, projectId, "plan", {
        options: { epics: true },
      });
      const filedTitle = `Filed${t}`;
      const epicId = await page.evaluate(
        async ({ projectId, title }) => {
          const post = async (path: string, body: unknown) => {
            const r = await fetch(path, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify(body),
            });
            if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
            return r.json();
          };
          const epic = await post(`/api/createEpic/${projectId}`, {
            title: "Filter epic",
          });
          const quest = await post("/api/createQuest", {
            projectId,
            title,
            description: "seeded",
            area: "Main",
            priority: "medium",
            objectives: [],
            attachments: [],
          });
          await post(`/api/attachQuest/${epic.id}`, { questId: quest.id });
          return epic.id as number;
        },
        { projectId, title: filedTitle },
      );

      await page.goto(`/${slug}/quests?epic=none`);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText(newTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(table.getByText(filedTitle)).toHaveCount(0);

      await page.goto(`/${slug}/quests?epic=${epicId}`);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText(filedTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(table.getByText(newTitle)).toHaveCount(0);

      await page.goto(`/${slug}/quests?epic=none,${epicId}`);
      await page.waitForLoadState("networkidle");
      await expect(table.getByText(filedTitle)).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(table.getByText(newTitle)).toHaveCount(1);

      // And back out through Share, as one list.
      await page.getByRole("button", { name: "Filter", exact: true }).click();
      await page.getByRole("menuitem", { name: "Share filters" }).click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(new URL(copied).searchParams.get("epic")).toBe(`none,${epicId}`);
    });
  });
});
