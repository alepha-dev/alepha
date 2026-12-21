import { expect, test } from "./_fixtures.ts";
import {
  apiPath,
  apiPost,
  createProjectViaWizard,
  newUserContext,
  openAccount,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * The project board: shared rather than per user, at the project root, and
 * empty until somebody fills it.
 *
 * ⚠️ There used to be a second board, per user, on the landing page, and this
 * file opened with its tests. The landing page is a table of projects now
 * (`HomeBoard`, covered by `home.spec.ts`), so those went with it. What
 * survives here is the board that still exists.
 *
 * Four things here cannot be covered anywhere else.
 *
 * **The route move.** `/:projectSlug` renders the board and `/activity` still
 * renders the feed. It is the change most likely to break something at a
 * distance, and only a real navigation proves it.
 *
 * **The empty state as the landing page.** Nothing seeds a project board, so
 * this is what most projects show on their first visit and possibly forever.
 *
 * **The add path.** With no seeder it is the ONLY way a board ever has
 * anything on it, so it is the one flow that must work end to end.
 *
 * **A member without the write permission gets no controls.** Under
 * `project:update` that is most real members, not a corner case.
 */
test.describe("Project dashboard", () => {
  test("lands on the board, adds a card, and survives a reload", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const t = Date.now();
    await registerAndVerify(page, `pdash${t}@example.com`, "GoodPassw0rd");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `PB${t}`.slice(0, 20),
    );

    const parked = await apiPost<{ id: number }>(page, "createQuest", {
      projectId,
      title: `Parked${t}`,
      description: "seeded",
      area: "Main",
      priority: "medium",
      objectives: [],
      attachments: [],
    });
    // ⚠️ HELD, so the card's number is 1 rather than 0. A zero would also be
    // what a card that never resolved shows in a world where the value
    // defaulted, so it proves less than it looks like it does; a 1 can only
    // come from a real read.
    const holdUrl = (await apiPath(page, "holdQuest")).replace(
      ":id",
      String(parked.id),
    );
    await page.evaluate(async (url) => {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ reason: "waiting on the client" }),
      });
      if (!r.ok) throw new Error(`hold ${r.status} ${await r.text()}`);
    }, holdUrl);

    await test.step("the project root renders the board, not the feed", async () => {
      await page.goto(`/${slug}`);
      await page.waitForLoadState("networkidle");

      // ⚠️ The URL must not move. The board owns `/` by BEING the page at
      // `/`; a redirect there is the shape #156 was about.
      expect(new URL(page.url()).pathname).toBe(`/${slug}`);
      await expect(page.getByTestId("dashboard-card").first()).toBeVisible({
        timeout: 15_000,
      });
    });

    await test.step("a project with no stored card gets the computed board", async () => {
      // Nothing seeds and nothing is written (#E77, #Q2652): the held quest
      // fills the "needs you" slot of a board computed on this load, and
      // the empty state is only for a project where every slot is empty.
      await expect(page.getByTestId("dashboard-empty")).toHaveCount(0);
      const held = page.locator(
        '[data-testid="dashboard-card"][data-slot="needsYou"]',
      );
      // The merged "needs you" list (#Q2656), naming the held quest.
      await expect(held).toHaveAttribute("data-metric", "needsYou");
      await expect(held.getByText(`Parked${t}`)).toBeVisible({
        timeout: 15_000,
      });
      // Not stored yet: no card menu, but Edit and Add card are offered as on
      // any board, and the first of them stores it (#Q3675).
      await expect(page.getByLabel("Card options")).toHaveCount(0);
      await expect(page.getByTestId("dashboard-header")).toHaveAttribute(
        "data-computed",
        "true",
      );
      await expect(page.getByTestId("dashboard-add")).toBeVisible();
      await expect(page.getByTestId("dashboard-edit")).toBeVisible();
    });

    await test.step("Activity is still there, one path down", async () => {
      await page.goto(`/${slug}/activity`);
      await page.waitForLoadState("networkidle");
      expect(new URL(page.url()).pathname).toBe(`/${slug}/activity`);
      await expect(page.getByTestId("dashboard-empty")).toHaveCount(0);
    });

    await test.step("Edit stores the computed board, and Add extends it", async () => {
      await page.goto(`/${slug}`);
      await page.waitForLoadState("networkidle");
      const computed = await page.getByTestId("dashboard-card").count();
      expect(computed).toBeGreaterThan(0);

      // ⚠️ Armed BEFORE the click: Lore batches through `/api/_batch`, so a
      // DOM assertion afterwards passes before the write is even sent.
      const copied = page.waitForResponse(
        (r) => r.url().includes("/api/") && r.request().method() === "POST",
        { timeout: 15_000 },
      );
      // No Customize step (#Q3675): Edit on the computed board stores it.
      await page.getByTestId("dashboard-edit").click();
      expect((await copied).ok()).toBe(true);

      // Edit mode opens on the copied tiles (#Q2660).
      await expect(page.getByTestId("dashboard-edit")).toHaveAttribute(
        "aria-pressed",
        "true",
        { timeout: 15_000 },
      );
      await page.getByTestId("dashboard-add").click();
      await expect(page.getByTestId("dashboard-catalogue")).toBeVisible({
        timeout: 10_000,
      });
      await page
        .locator(
          '[data-testid="dashboard-catalogue-row"][data-metric="heldQuests"]',
        )
        .click();
      const saved = page.waitForResponse(
        (r) => r.url().includes("/api/") && r.request().method() === "POST",
        { timeout: 15_000 },
      );
      await page.getByTestId("dashboard-catalogue-save").click();
      expect((await saved).ok()).toBe(true);

      // ⚠️ Base UI leaves `pointer-events: none` on the body after a drawer
      // closes, so the next interaction can be swallowed. A reload is the
      // assertion this step wants anyway.
      await page.reload();
      await page.waitForLoadState("networkidle");

      await expect(page.getByTestId("dashboard-card")).toHaveCount(
        computed + 1,
        { timeout: 15_000 },
      );
      const held = page.locator('[data-metric="heldQuests"]');
      // With its NUMBER, not just its frame: a card that renders and never
      // resolves is the failure a count alone would miss.
      await expect(held.getByText("1", { exact: true })).toBeVisible({
        timeout: 15_000,
      });
      await expect(page.getByTestId("dashboard-header")).not.toHaveAttribute(
        "data-computed",
        "true",
      );
    });

    await test.step("a board taller than the window scrolls under the wheel", async () => {
      // ⚠️ A full-width route sits in an `overflow-hidden` wrapper, so the
      // board must scroll itself; without it the lower tiles were clipped
      // with no scrollbar. The wheel, not `scrollIntoView`: a script can
      // scroll an `overflow-hidden` box, a reader cannot.
      await page.setViewportSize({ width: 1280, height: 360 });
      const board = page.getByTestId("dashboard-page");
      await board.hover();
      await page.mouse.wheel(0, 600);
      await expect
        .poll(() => board.evaluate((node) => node.scrollTop))
        .toBeGreaterThan(0);
      await page.setViewportSize({ width: 1280, height: 720 });
    });

    await test.step("Reset to default brings the computed board back", async () => {
      await page.getByTestId("dashboard-menu").click();
      await page.getByTestId("dashboard-reset").click();
      await page
        .getByRole("button", { name: "Reset to default" })
        .last()
        .click();

      await expect(page.getByTestId("dashboard-header")).toHaveAttribute(
        "data-computed",
        "true",
        { timeout: 15_000 },
      );
      await expect(page.locator('[data-metric="heldQuests"]')).toHaveCount(0);
    });
  });

  /**
   * Several dashboards per project (#E127, #Q3300): the selector on the left
   * of the header switches by navigating, and creates, renames and deletes
   * one. Only a real navigation proves the URL is the dashboard's, which is
   * what makes a pasted link open the same board for somebody else.
   */
  test("switches, creates, renames and deletes dashboards from the selector", async ({
    page,
  }) => {
    test.setTimeout(150_000);

    const t = Date.now();
    await registerAndVerify(page, `pdsel${t}@example.com`, "GoodPassw0rd");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `PDS${t}`.slice(0, 20),
    );
    // A held quest, so the first dashboard's computed board is not empty and
    // the page has its header bar.
    const parked = await apiPost<{ id: number }>(page, "createQuest", {
      projectId,
      title: `Held${t}`,
      description: "seeded",
      area: "Main",
      priority: "medium",
      objectives: [],
      attachments: [],
    });
    const holdUrl = (await apiPath(page, "holdQuest")).replace(
      ":id",
      String(parked.id),
    );
    await page.evaluate(async (url) => {
      const r = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ reason: "waiting" }),
      });
      if (!r.ok) throw new Error(`hold ${r.status} ${await r.text()}`);
    }, holdUrl);

    const items = page.getByTestId("dashboard-selector-item");

    await test.step("the first dashboard nobody named reads Dashboard", async () => {
      await page.goto(`/${slug}`);
      await page.waitForLoadState("networkidle");
      await expect(page.getByTestId("dashboard-selector-current")).toHaveText(
        "Dashboard",
        { timeout: 15_000 },
      );
    });

    await test.step("a new dashboard opens empty, at its own URL", async () => {
      await page.getByTestId("dashboard-selector").click();
      await page.getByTestId("dashboard-create").click();
      await page.getByRole("textbox").fill("Apps");
      await page.getByRole("button", { name: "Create" }).click();
      await expect(page).toHaveURL(new RegExp(`/${slug}/dashboards/apps$`), {
        timeout: 15_000,
      });
      // Empty, and only the first is computed, but the bar stays: the project
      // has two dashboards and this is the way back.
      await expect(page.getByTestId("dashboard-empty")).toBeVisible();
      await expect(page.getByTestId("dashboard-selector-current")).toHaveText(
        "Apps",
      );
      await expect(page.getByTestId("dashboard-header")).not.toHaveAttribute(
        "data-computed",
        "true",
      );
    });

    await test.step("a card added here lands on this dashboard, and a reload keeps it", async () => {
      await page.getByTestId("dashboard-add").first().click();
      await page
        .locator(
          '[data-testid="dashboard-catalogue-row"][data-metric="heldQuests"]',
        )
        .click();
      const saved = page.waitForResponse(
        (r) => r.url().includes("/api/") && r.request().method() === "POST",
        { timeout: 15_000 },
      );
      await page.getByTestId("dashboard-catalogue-save").click();
      expect((await saved).ok()).toBe(true);
      await expect(page.getByTestId("dashboard-card")).toHaveCount(1, {
        timeout: 15_000,
      });

      await page.reload();
      await page.waitForLoadState("networkidle");
      await expect(page.getByTestId("dashboard-card")).toHaveCount(1, {
        timeout: 15_000,
      });
      await expect(page.getByTestId("dashboard-selector-current")).toHaveText(
        "Apps",
      );
    });

    await test.step("the selector switches back to the first, at the project root", async () => {
      await page.getByTestId("dashboard-selector").click();
      await expect(items).toHaveCount(2);
      await items.filter({ hasText: "Dashboard" }).click();
      await expect(page).toHaveURL(new RegExp(`/${slug}/?$`), {
        timeout: 15_000,
      });
      // The first is still computed: the card added to Apps is not here.
      await expect(page.getByTestId("dashboard-header")).toHaveAttribute(
        "data-computed",
        "true",
        { timeout: 15_000 },
      );
    });

    await test.step("a rename moves the link, and the old one is gone", async () => {
      await page.goto(`/${slug}/dashboards/apps`);
      await page.waitForLoadState("networkidle");
      await page.getByTestId("dashboard-selector").click();
      await page.getByTestId("dashboard-rename").click();
      await page.getByRole("textbox").fill("Shop");
      await page.getByRole("button", { name: "Rename" }).click();
      await expect(page).toHaveURL(new RegExp(`/${slug}/dashboards/shop$`), {
        timeout: 15_000,
      });
      await expect(page.getByTestId("dashboard-card")).toHaveCount(1);

      await page.goto(`/${slug}/dashboards/apps`);
      await page.waitForLoadState("networkidle");
      await expect(page.getByText("Page not found")).toBeVisible({
        timeout: 15_000,
      });
    });

    await test.step("a delete names its cards and lands on the first", async () => {
      await page.goto(`/${slug}/dashboards/shop`);
      await page.waitForLoadState("networkidle");
      await page.getByTestId("dashboard-selector").click();
      await page.getByTestId("dashboard-delete").click();
      await expect(
        page.getByText(
          "Its card is deleted with it, for everyone in the project.",
        ),
      ).toBeVisible();
      await page.getByRole("button", { name: "Delete dashboard" }).click();
      await expect(page).toHaveURL(new RegExp(`/${slug}/?$`), {
        timeout: 15_000,
      });
      await page.getByTestId("dashboard-selector").click();
      await expect(items).toHaveCount(1);
      // The last one cannot be deleted, so it is not offered.
      await expect(page.getByTestId("dashboard-delete")).toHaveCount(0);
    });
  });

  /**
   * ⚠️ The common case, not the corner one. `project:update` is what curates
   * the board, and `ProjectRankPresets.CONTRIBUTOR` does not carry it - so
   * this is what most members see.
   */
  test("a member without project:update gets a board and no controls", async ({
    page,
    browser,
    baseURL,
  }) => {
    test.setTimeout(150_000);

    const t = Date.now();
    await registerAndVerify(page, `pbowner${t}@example.com`, "GoodPassw0rd");
    const projectTitle = `PBR${t}`.slice(0, 20);
    const {
      id: projectId,
      organizationId,
      slug,
    } = await createProjectViaWizard(page, projectTitle);

    const reader = await newUserContext(browser, baseURL!, "pbreader");
    try {
      // Member: the built-in rank, which covers what the Contributor preset
      // did before #Q3661, and holds no `project:update`.
      const contributorKey = "member";
      await test.step("the owner fills the board and invites a reader", async () => {
        await page.goto(`/${slug}`);
        await page.waitForLoadState("networkidle");
        await page.getByTestId("dashboard-add").click();
        await page
          .locator(
            '[data-testid="dashboard-catalogue-row"][data-metric="heldQuests"]',
          )
          .click();
        const saved = page.waitForResponse(
          (r) => r.url().includes("/api/") && r.request().method() === "POST",
          { timeout: 15_000 },
        );
        await page.getByTestId("dashboard-catalogue-save").click();
        expect((await saved).ok()).toBe(true);
        await expect(page.getByTestId("dashboard-card")).toHaveCount(1, {
          timeout: 15_000,
        });

        // A second dashboard, for the pasted link below (#Q3300).
        const appsUrl = (await apiPath(page, "createProjectDashboard")).replace(
          ":projectId",
          String(projectId),
        );
        await page.evaluate(async (url) => {
          const r = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify({ name: "Apps" }),
          });
          if (!r.ok) throw new Error(`create ${r.status} ${await r.text()}`);
        }, appsUrl);

        await page.goto(`/${slug}/settings/members`);
        await page.waitForLoadState("domcontentloaded");
        await page.getByRole("button", { name: /^invite$/i }).click();
        await page.getByPlaceholder("user@example.com").fill(reader.email);
        const created = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" && r.url().endsWith("/invitations"),
          { timeout: 15_000 },
        );
        await page.getByRole("button", { name: /send invitation/i }).click();
        expect((await created).ok()).toBe(true);
      });

      await test.step("the reader joins and is put on the Member rank", async () => {
        await openAccount(reader.page, "invitations");
        await reader.page.waitForLoadState("domcontentloaded");
        const accepted = reader.page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            /\/api\/invitations\/[^/]+\/accept$/.test(r.url()),
          { timeout: 15_000 },
        );
        await reader.page.getByRole("button", { name: /^accept$/i }).click();
        expect((await accepted).ok()).toBe(true);

        // ⚠️ The rank is assigned through the module's REST route rather than
        // the members page's picker. Driving a Base UI select here would test
        // the picker, which `members.spec.ts` owns; what this spec is about
        // is what the BOARD does for somebody holding that rank.
        // Both URLs come from the action registry rather than being written
        // out here: an `$action` path is no more typecheck-protected than a
        // `$page` name, so a hand-written one rots silently.
        const usersUrl = (await apiPath(page, "getProjectUsers")).replace(
          ":id",
          String(projectId),
        );
        const assignUrl = (
          await apiPath(page, "assignOrganizationRank")
        ).replace(":organizationId", organizationId);

        const assigned = await page.evaluate(
          async ({ usersUrl, assignUrl, email, key }) => {
            const users = (await fetch(usersUrl, {
              credentials: "include",
            }).then((r) => r.json())) as Array<{ id: string; email?: string }>;
            const found = users.find((it) => it.email === email);
            if (!found) return { ok: false, reason: "member not found" };
            const put = await fetch(assignUrl.replace(":userId", found.id), {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              credentials: "include",
              body: JSON.stringify({ key }),
            });
            return { ok: put.ok, reason: await put.text() };
          },
          { usersUrl, assignUrl, email: reader.email, key: contributorKey },
        );
        expect(assigned.ok, assigned.reason).toBe(true);
      });

      await test.step("the reader sees the board and none of the controls", async () => {
        await reader.page.goto(`/${slug}`);
        await reader.page.waitForLoadState("networkidle");

        // The card and its number are there: reading is `project:read`, the
        // floor every rank holds.
        await expect(reader.page.getByTestId("dashboard-card")).toHaveCount(1, {
          timeout: 15_000,
        });

        // ⚠️ ABSENT, not disabled. `toHaveCount(0)` and never
        // `toBeDisabled()`: a greyed kebab advertises a board this reader
        // cannot curate, which is exactly what the empty state says once
        // instead.
        await expect(reader.page.getByTestId("dashboard-add")).toHaveCount(0);
        await expect(reader.page.getByTestId("dashboard-menu")).toHaveCount(0);
        await expect(reader.page.getByTestId("dashboard-edit")).toHaveCount(0);
        await expect(
          reader.page.getByRole("button", { name: /card options/i }),
        ).toHaveCount(0);
        await expect(
          reader.page.locator(
            '[data-testid="dashboard-card"][draggable="true"]',
          ),
        ).toHaveCount(0);
      });

      await test.step("the reader lists the dashboards and creates none", async () => {
        await reader.page.getByTestId("dashboard-selector").click();
        await expect(
          reader.page.getByTestId("dashboard-selector-item"),
        ).toHaveCount(2);
        await expect(reader.page.getByTestId("dashboard-create")).toHaveCount(
          0,
        );
        await expect(reader.page.getByTestId("dashboard-rename")).toHaveCount(
          0,
        );
        await expect(reader.page.getByTestId("dashboard-delete")).toHaveCount(
          0,
        );
        await reader.page.keyboard.press("Escape");
      });

      await test.step("a pasted link opens the same dashboard for the reader", async () => {
        await reader.page.goto(`/${slug}/dashboards/apps`);
        await reader.page.waitForLoadState("networkidle");
        await expect(
          reader.page.getByTestId("dashboard-selector-current"),
        ).toHaveText("Apps", { timeout: 15_000 });
        await expect(reader.page.getByTestId("dashboard-empty")).toBeVisible();
        await expect(reader.page.getByTestId("dashboard-add")).toHaveCount(0);
      });
    } finally {
      await reader.ctx.close();
    }
  });

  /**
   * The two metrics whose scope is neither a project nor an app.
   *
   * ⚠️ **This is the shape that shipped broken.** `epicProgress` and
   * `releaseProgress` point at a single row of another table, so the Add-card
   * panel has to ask a question it asks nowhere else - and nothing exercised
   * it. The resolvers were specced to death in
   * `test/dashboard-resolve.spec.ts`, and the panel was specced on
   * `heldQuests`, whose scope a project board FORCES so the step never
   * renders. Both metrics therefore reached production with a scope step that
   * drew nothing and a Save button that could never enable, while every unit
   * spec stayed green.
   *
   * So the assertion is the whole path - catalogue, picker, save, resolved
   * value - and never the pieces.
   *
   * The epic figure is 50 on purpose. Zero is also what a card that renders
   * and never resolves shows, and 100 is what the wrong denominator gives
   * (`EpicProgressService` counts shelved INSIDE `total`, so the card
   * subtracts); only 50 can come from a real read done right.
   */
  test("adds an epic card and a release card, each scoped to one row", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const t = Date.now();
    await registerAndVerify(page, `escope${t}@example.com`, "GoodPassw0rd");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `EP${t}`.slice(0, 20),
      { options: { plan: ["epics", "releases"] } },
    );

    const post = async <T>(path: string, body: unknown): Promise<T> =>
      (await page.evaluate(
        async ({ path, body }) => {
          const r = await fetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "include",
            body: JSON.stringify(body),
          });
          if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
          return r.json();
        },
        { path, body },
      )) as T;

    const epic = await post<{ id: number }>(`/api/createEpic/${projectId}`, {
      title: `Scoped${t}`,
    });
    const release = await post<{ id: number }>(
      `/api/createRelease/${projectId}`,
      { tag: "1.0.0" },
    );
    await post(`/api/updateEpic/${epic.id}`, { releaseId: release.id });

    const made: Array<{ id: number }> = [];
    for (const title of [`A${t}`, `B${t}`]) {
      made.push(
        await apiPost<{ id: number }>(page, "createQuest", {
          projectId,
          title,
          description: "seeded",
          area: "Main",
          priority: "medium",
          objectives: [],
          attachments: [],
        }),
      );
    }
    // ⚠️ Both attached while the epic is a DRAFT, then it is marked ready: a
    // quest is acceptable only inside a ready or in-progress epic, and the
    // first accept below is what starts it and freezes its quest set
    // (#Q2223). Accepting while a draft is refused as not ready.
    for (const quest of made) {
      await post(`/api/attachQuest/${epic.id}`, { questId: quest.id });
    }
    await post(`/api/setEpicStatus/${epic.id}`, { status: "ready" });

    // One of the two done → 1/2.
    await page.evaluate(async (id) => {
      const r = await fetch(`/api/acceptQuest/${id}`, {
        method: "POST",
        credentials: "include",
      });
      if (!r.ok) throw new Error(`accept ${r.status}`);
    }, made[0].id);
    await post(`/api/completeQuest/${made[0].id}`, {});

    const addCard = async (metric: string, scopeTestId: string) => {
      await page.goto(`/${slug}`);
      await page.waitForLoadState("networkidle");
      // A computed board is stored by Edit (#Q3675); a stored board offers
      // Add card in and out of edit mode, and adding one turns it on; an
      // empty one carries Add itself.
      const header = page.getByTestId("dashboard-header");
      if ((await header.getAttribute("data-computed")) === "true") {
        await page.getByTestId("dashboard-edit").click();
        await expect(page.getByTestId("dashboard-edit")).toHaveAttribute(
          "aria-pressed",
          "true",
          { timeout: 15_000 },
        );
      }
      await page.getByTestId("dashboard-add").click();
      await expect(page.getByTestId("dashboard-catalogue")).toBeVisible({
        timeout: 10_000,
      });
      await page
        .locator(
          `[data-testid="dashboard-catalogue-row"][data-metric="${metric}"]`,
        )
        .click();

      // The step that rendered nothing. Asserted as a visible, clickable row
      // before anything is clicked, because "Save stayed disabled" is the
      // symptom and an empty picker is the cause.
      const target = page.getByTestId(scopeTestId).first();
      await expect(target).toBeVisible({ timeout: 10_000 });
      await target.click();

      // ⚠️ Armed BEFORE the click. Lore batches through `/api/_batch`, so a
      // DOM assertion afterwards passes before the save is sent.
      const saved = page.waitForResponse(
        (r) => r.url().includes("/api/") && r.request().method() === "POST",
        { timeout: 15_000 },
      );
      await page.getByTestId("dashboard-catalogue-save").click();
      expect((await saved).ok()).toBe(true);
    };

    await test.step("an epic card is scoped to one epic and resolves", async () => {
      await addCard("epicProgress", "dashboard-scope-epic");

      // Reloaded rather than asserted in place: Base UI leaves
      // `pointer-events: none` on the body after a drawer closes.
      await page.reload();
      await page.waitForLoadState("networkidle");

      const card = page.locator('[data-metric="epicProgress"]');
      await expect(card).toHaveCount(1, { timeout: 15_000 });
      await expect(card).toContainText("50", { timeout: 15_000 });
    });

    await test.step("a release card is scoped to one release and resolves", async () => {
      await addCard("releaseProgress", "dashboard-scope-release");

      await page.reload();
      await page.waitForLoadState("networkidle");

      const card = page.locator('[data-metric="releaseProgress"]');
      await expect(card).toHaveCount(1, { timeout: 15_000 });
      // The release holds the epic, so it counts the same two quests. ⚠️ NO
      // subtraction on this side - `ReleaseContentService.progressOf` already
      // counts shelved outside `total` - and 50 is the same figure either
      // way here, which is why the epic card above is the one that pins it.
      await expect(card).toContainText("50", { timeout: 15_000 });
    });
  });

  test("a Bot card joins the tiles of a computed board and says its age", async ({
    page,
  }) => {
    const t = Date.now();
    await registerAndVerify(page, `botcard${t}@example.com`, "GoodPassw0rd");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `BC${t}`.slice(0, 20),
    );
    await apiPost(page, "createQuest", {
      projectId,
      title: `Open${t}`,
      description: "seeded",
      area: "Main",
      priority: "medium",
      objectives: [],
      attachments: [],
    });

    await page.goto(`/${slug}`);
    await expect(page.getByTestId("dashboard-header")).toHaveAttribute(
      "data-computed",
      "true",
      { timeout: 15_000 },
    );
    const tiles = page.getByTestId("dashboard-card");
    await expect(tiles.first()).toBeVisible({ timeout: 15_000 });

    // Written the way an agent or the CLI writes one (#Q5928).
    const path = (await apiPath(page, "addProjectDashboardCard")).replace(
      ":projectId",
      String(projectId),
    );
    const status = await page.evaluate(async (url) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          metric: "card",
          scope: { kind: "projects" },
          filters: {
            card: {
              v: 1,
              title: "CI this week",
              blocks: [
                {
                  type: "stat",
                  label: "Median run",
                  value: 14,
                  source: { tool: "ci_run_list" },
                },
              ],
            },
          },
        }),
      });
      return response.status;
    }, path);
    expect(status).toBe(200);

    await page.reload();
    await expect(page.getByTestId("dashboard-header")).not.toHaveAttribute(
      "data-computed",
      "true",
      { timeout: 15_000 },
    );
    const card = page.locator('[data-metric="card"]');
    await expect(card).toContainText("CI this week", { timeout: 15_000 });
    await expect(card).toContainText("Median run");
    await expect(card.getByTestId("tile-card-age")).toContainText(
      "Not verified by Lore",
    );
    // The board's own tiles were kept (#Q5930).
    expect(await tiles.count()).toBeGreaterThan(1);
  });
});
