import { expect, test } from "./_fixtures.ts";
import {
  createProjectViaWizard,
  registerAndVerify,
  setCapability,
} from "./_helpers.ts";

/**
 * Switching project from a sub-page (#Q3548). The project layout's loader
 * writes the next project's atoms before the page under it has loaded, so
 * the page being left used to re-render over the next project's data: from
 * `/a/quests`, project B's rail icon and sidebar with "Quests" highlighted,
 * then B's dashboard a beat later. The shell now shows a skeleton until the
 * next page is ready.
 *
 * Every API call is held for a moment once the switch starts, which is what
 * makes the window wide enough to watch.
 */
test.describe("Project switch", () => {
  test("from /quests, another project's rail icon is marked at once and shows a skeleton, never the old page", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const t = Date.now();
    await registerAndVerify(page, `switch${t}@example.com`, "SwitchTest123!");
    const alpha = `Alpha${t}`.slice(0, 20);
    const beta = `Beta${t}`.slice(0, 20);
    const a = await createProjectViaWizard(page, alpha);
    const b = await createProjectViaWizard(page, beta);

    await page.goto(`/${a.slug}/quests`);
    await page.waitForLoadState("networkidle");

    // Every frame from the click on: is the old page on screen while the rail
    // already names the next project?
    await page.evaluate((next) => {
      const w = window as unknown as { __stale: string[] };
      w.__stale = [];
      const tick = () => {
        const active = document.querySelector(
          '[data-testid="project-rail-item"][aria-current="page"]',
        );
        // Visible only: a Plate's folder tabs are a nav of links too.
        const quests = [
          ...document.querySelectorAll<HTMLElement>(
            'nav a[aria-current="page"][href$="/quests"]',
          ),
        ].some((link) => link.checkVisibility());
        if (active?.getAttribute("aria-label") === next && quests) {
          w.__stale.push(location.pathname);
        }
        requestAnimationFrame(tick);
      };
      tick();
    }, beta);

    await page.route("**/api/**", async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await route.continue();
    });

    await page
      .getByTestId("project-rail-item")
      .and(page.getByLabel(beta))
      .click();
    await expect(page.getByTestId("project-page-skeleton")).toBeVisible();
    // The icon clicked is the current one before its project has loaded.
    await expect(
      page.getByTestId("project-rail-item").and(page.getByLabel(beta)),
    ).toHaveAttribute("aria-current", "page");
    expect(new URL(page.url()).pathname).toBe(`/${a.slug}/quests`);
    await page.waitForURL((url) => url.pathname === `/${b.slug}`);
    await expect(page.getByTestId("project-page-skeleton")).toHaveCount(0);

    const stale = await page.evaluate(
      () => (window as unknown as { __stale: string[] }).__stale,
    );
    expect(stale).toEqual([]);
  });

  /**
   * The same switch, on the network and frame by frame (#Q3823, #Q3824). No
   * API call is held here: the batch a request rides in is the subject.
   */
  test("from /quests, the slug and the shell go in one request, and the quests page neither comes back nor reads the next project", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const t = Date.now();
    await registerAndVerify(page, `trips${t}@example.com`, "SwitchTest123!");
    const alpha = `Gamma${t}`.slice(0, 20);
    const beta = `Delta${t}`.slice(0, 20);
    const a = await createProjectViaWizard(page, alpha);
    const b = await createProjectViaWizard(page, beta);

    // The page's own first read, answered before the click. The table shows a
    // placeholder until its saved state arrives and reads its rows only then,
    // and on a slow host "networkidle" comes in between: the click then met
    // that read, of the project being left, in the switch's batch (#Q6415).
    const firstRead = page.waitForResponse((response) => {
      const url = new URL(response.url());
      const actions = url.searchParams.get("actions")?.split(",") ?? [];
      return (
        url.pathname === `/api/getQuests/${a.id}` ||
        actions.includes("getQuests")
      );
    });
    await page.goto(`/${a.slug}/quests`);
    await firstRead;
    await expect(page.getByTestId("quests-table")).toBeVisible();
    await page.waitForLoadState("networkidle");

    // Every frame from the click on: is the quests page on screen again? It
    // unmounts at the click, and the frame the navigation ends on used to
    // show it once more, over the next project's quests.
    await page.evaluate(() => {
      const w = window as unknown as { __back: string[]; __clicked: boolean };
      w.__back = [];
      w.__clicked = false;
      document.addEventListener("click", () => (w.__clicked = true), {
        capture: true,
        once: true,
      });
      let gone = false;
      const tick = () => {
        const table = document.querySelector<HTMLElement>(
          '[data-testid="quests-table"]',
        );
        const visible = !!table?.checkVisibility();
        if (w.__clicked && !visible) gone = true;
        if (gone && visible) w.__back.push(location.pathname);
        requestAnimationFrame(tick);
      };
      tick();
    });

    const requests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/")) {
        requests.push(url.pathname + url.search);
      }
    });

    await page
      .getByTestId("project-rail-item")
      .and(page.getByLabel(beta))
      .click();
    await page.waitForURL((url) => url.pathname === `/${b.slug}`);
    await expect(page.getByTestId("project-page-skeleton")).toHaveCount(0);
    await page.waitForLoadState("networkidle");

    // One round trip for the slug and the shell: the rail's row gave the
    // reads the id and the capabilities they need.
    const actionsOf = (request: string) =>
      new URLSearchParams(request.split("?")[1] ?? "").get("actions") ?? "";
    const shell = requests.filter((it) =>
      actionsOf(it).split(",").includes("getReleaseRefs"),
    );
    expect(shell).toHaveLength(1);
    expect(actionsOf(shell[0]).split(",")).toContain("getProjectBySlug");
    // The dashboard the project opens on rides the same batch, rather than
    // a second round trip once the slug has answered (#Q5151).
    expect(actionsOf(shell[0]).split(",")).toContain("getProjectDashboard");
    expect(requests.filter((it) => it.includes("/by-slug/"))).toEqual([]);

    // The page being left read nothing in the project being opened.
    expect(
      requests.filter((it) => actionsOf(it).split(",").includes("getQuests")),
    ).toEqual([]);

    const back = await page.evaluate(
      () => (window as unknown as { __back: string[] }).__back,
    );
    expect(back).toEqual([]);
  });

  /**
   * The rail's row is a hint (#Q3824): a capability switched since it was
   * read, in another tab here, makes it disagree with what the slug answers.
   */
  test("a rail row behind the project's capabilities is not trusted: the shell is read again from the answer", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const t = Date.now();
    await registerAndVerify(page, `stale${t}@example.com`, "SwitchTest123!");
    const a = await createProjectViaWizard(page, `Sigma${t}`.slice(0, 20));
    const beta = `Omega${t}`.slice(0, 20);
    const b = await createProjectViaWizard(page, beta);

    await page.goto(`/${a.slug}/quests`);
    await expect(page.getByTestId("quests-table")).toBeVisible();
    await page.waitForLoadState("networkidle");

    // Behind the page's back: the row the rail holds still says Ship is off.
    await setCapability(page, b.id, "ship");

    const shell: string[][] = [];
    const apps: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      const actions = (url.searchParams.get("actions") ?? "").split(",");
      if (actions.includes("getReleaseRefs")) shell.push(actions);
      if (/^\/api\/projects\/\d+\/apps$/.test(url.pathname)) {
        apps.push(url.pathname);
      }
    });

    await page
      .getByTestId("project-rail-item")
      .and(page.getByLabel(beta))
      .click();
    await page.waitForURL((url) => url.pathname === `/${b.slug}`);
    await page.waitForLoadState("networkidle");

    // Started from the row, with the slug read and without Ship's reads, then
    // again from the answer, with them.
    expect(shell).toHaveLength(2);
    expect(shell[0]).toContain("getProjectBySlug");
    expect(shell[0]).not.toContain("countOpenProjectErrors");
    expect(shell[1]).toContain("countOpenProjectErrors");
    // The deployed copies are a side read (#Q5153): their own request, once
    // the project is written, never an entry of the shell's batch.
    expect(shell.flat()).not.toContain("listApps");
    expect(apps).toEqual([`/api/projects/${b.id}/apps`]);
  });
});
