import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * Reports.
 *
 * ⚠️ This file exists because nothing rendered the pages. `capabilities.spec.ts`
 * visits `/reports` and asserts the Quests TAB is offered, then stops - so
 * every chart on the page behind it was unexercised, and a component that
 * throws on mount would have passed the whole gate. The convention is one
 * spec per feature; Reports had none.
 */
test.describe("Reports", () => {
  /**
   * Flow (#Q5974): its charts mount, a quest nobody finished is open, and a
   * ranking's row narrows the page.
   */
  test("Flow draws its charts and narrows to an area", async ({ page }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(
      page,
      `reportsflow${t}@example.com`,
      "ReportsT123!",
    );
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `RF${t}`.slice(0, 20),
    );
    for (const area of ["core", "ui"]) {
      await apiPost(page, "createQuest", {
        projectId,
        title: `Flow ${area} ${t}`,
        description: "Seeded for the flow tab",
        area,
        priority: "medium",
        objectives: [],
        attachments: [],
      });
    }

    await page.goto(`/${slug}/reports/flow?range=7d`);

    await expect(page.getByText("Completed and created")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.locator(".recharts-surface").first()).toBeVisible();
    // Nobody accepted them: they are behind the list's own switch.
    const toDo = page.getByText("To do", { exact: true });
    await toDo.click();
    await expect(page.getByText(`Flow ui ${t}`)).toBeVisible();

    await page.goto(`/${slug}/reports/flow?range=7d&area=core`);
    await toDo.click();
    await expect(page.getByText(`Flow core ${t}`)).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText(`Flow ui ${t}`)).toHaveCount(0);
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
  });

  /**
   * The addresses the tabs had before (#E255), and the period they carried.
   */
  test("old report links land on the tab that replaced them", async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(page, `reportsold${t}@example.com`, "ReportsT123!");
    const { slug } = await createProjectViaWizard(page, `RO${t}`.slice(0, 20));

    for (const [old, tab] of [
      ["quests", "flow"],
      ["backlog", "flow"],
      ["planning", "releases"],
    ]) {
      await page.goto(`/${slug}/reports/${old}?range=7d`);
      await expect(page).toHaveURL(
        new RegExp(`/${slug}/reports/${tab}\\?range=7d`),
        { timeout: 20_000 },
      );
    }
  });

  /**
   * Overview (#Q5981): the first tab, with the tiles of the capabilities on.
   */
  test("Overview is the first tab, and a tile opens the tab behind it", async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(
      page,
      `reportsover${t}@example.com`,
      "ReportsT123!",
    );
    const { slug } = await createProjectViaWizard(page, `RS${t}`.slice(0, 20));

    await page.goto(`/${slug}/reports?range=7d`);

    await expect(
      page.getByTestId("reports-tabs").getByRole("link").first(),
    ).toHaveText("Overview", { timeout: 20_000 });
    await expect(page.getByText("Nothing needs a look")).toBeVisible();
    await expect(page.getByText("Deploys")).toHaveCount(0);

    await page.getByRole("link", { name: /^Completed: / }).click();
    await expect(page).toHaveURL(/\/reports\/flow\?.*range=7d/);
  });

  /**
   * Releases (#Q5975), on an open release with one quest to do.
   */
  test("Releases reads the open release", async ({ page }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(page, `reportsrel${t}@example.com`, "ReportsT123!");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `RR${t}`.slice(0, 20),
    );
    const release = await page.evaluate(
      async ({ projectId }) => {
        const r = await fetch(`/api/createRelease/${projectId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ tag: "1.0.0" }),
        });
        if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
        return (await r.json()) as { id: number };
      },
      { projectId },
    );
    await apiPost(page, "createQuest", {
      projectId,
      title: `Rel${t}`,
      description: "Seeded for the open release",
      area: "core",
      priority: "medium",
      releaseId: release.id,
      objectives: [],
      attachments: [],
    });

    await page.goto(`/${slug}/reports/releases`);

    await expect(page.getByText("Release 1.0.0").first()).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("0 of 1 quests done")).toBeVisible();
    await expect(page.getByText("Something went wrong")).toHaveCount(0);
  });

  /**
   * The tabs of the other capabilities, on a project with nothing in them.
   */
  test("every capability brings its tab, empty or not", async ({ page }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(page, `reportsall${t}@example.com`, "ReportsT123!");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `RA${t}`.slice(0, 20),
    );
    await setCapability(page, projectId, "plan", {
      options: { feedback: true },
    });
    for (const key of ["remember", "ship", "prompts"] as const) {
      await setCapability(page, projectId, key);
    }

    for (const [tab, title] of [
      ["feedback", "From received to shipped"],
      ["agents", "Failed jobs"],
      ["delivery", "Errors opened and fixed"],
      ["folios", "To tidy"],
    ]) {
      await page.goto(`/${slug}/reports/${tab}`);
      await expect(page.getByText(title!, { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText("Something went wrong")).toHaveCount(0);
    }
  });

  /**
   * The toolbar (#Q5973). The state lives in the URL, so a link is
   * shareable, a reload keeps it, and moving between tabs carries it.
   */
  test("the toolbar round-trips through the URL and across tabs", async ({
    page,
  }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    await registerAndVerify(page, `reportsbar${t}@example.com`, "ReportsB123!");
    const { slug } = await createProjectViaWizard(page, `RB${t}`.slice(0, 20));

    await page.goto(`/${slug}/reports?range=7d&compare=false&priority=nope`);
    const bar = page.getByTestId("reports-toolbar");
    await expect(bar).toBeVisible({ timeout: 20_000 });
    await expect(bar.getByText("Last 7 days")).toBeVisible();

    await page
      .getByTestId("reports-tabs")
      .getByRole("link", { name: "Flow" })
      .click();
    await expect(page).toHaveURL(/\/reports\/flow\?.*range=7d/);
    await expect(page).toHaveURL(/compare=false/);

    await expect(
      bar.getByRole("switch", { name: "Compare" }),
    ).not.toBeChecked();

    await page.reload();
    await expect(bar.getByText("Last 7 days")).toBeVisible({ timeout: 20_000 });

    // The write path: picking a value is what moves the URL, and it keeps the
    // rest of the query.
    await bar.getByRole("combobox", { name: "Period" }).click();
    await page.getByRole("option", { name: "Last 90 days" }).click();
    await expect(page).toHaveURL(/range=90d/);
    await expect(page).toHaveURL(/compare=false/);
    await expect(bar.getByText("Last 90 days")).toBeVisible();
  });
});
