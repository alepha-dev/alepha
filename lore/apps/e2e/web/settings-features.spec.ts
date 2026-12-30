import { expect, test } from "./_fixtures.ts";
import { createProjectViaWizard, registerAndVerify } from "./_helpers.ts";

/**
 * The three capability pages, from the only side that matters: a switch here
 * has to change what the sidebar offers, and survive a reload.
 *
 * ⚠️ **Every switch on these pages is optimistic.** `aria-checked` flips the
 * instant the click fires and proves nothing about what was stored, and the
 * client batches calls in a ~10ms window, so navigating right after a click
 * cancels a request that has not been sent. Both cases below therefore arm
 * `waitForResponse` BEFORE the click, or reload and look again.
 *
 * The Quality case that used to live here is gone with the switch it drove:
 * Quality joined the Ship baseline, then moved to Build (#E162), and is
 * Reports' own `quality` option since #Q4217.
 */
test.describe("Project settings — capabilities", () => {
  test("an option toggled off leaves the sidebar, and stays off across a reload", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const ts = Date.now();
    await registerAndVerify(page, `feat${ts}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(
      page,
      `Camp${ts}`.slice(0, 20),
      { options: { plan: ["releases"] } },
    );

    const sidebarReleases = page.locator(`a[href="/${slug}/releases"]`);
    await expect(sidebarReleases).toBeVisible();

    await page.goto(`/${slug}/settings/capabilities`);
    await page.waitForLoadState("networkidle");

    // By its own label: General > Capabilities carries every master and the
    // options that add a sidebar entry, so one page holds a dozen switches.
    const releases = page.getByRole("switch", { name: /^releases$/i });
    await expect(releases).toHaveAttribute("aria-checked", "true");

    const off = page.waitForResponse((res) =>
      res.url().includes("/capabilities/plan"),
    );
    await releases.click();
    expect((await off).ok()).toBe(true);

    await page.getByTestId("settings-back-to-project").click();
    await page.waitForLoadState("networkidle");
    await expect(sidebarReleases).toHaveCount(0);

    await page.goto(`/${slug}/settings/capabilities`);
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("switch", { name: /^releases$/i }),
    ).toHaveAttribute("aria-checked", "false", { timeout: 10_000 });

    const on = page.waitForResponse((res) =>
      res.url().includes("/capabilities/plan"),
    );
    await page.getByRole("switch", { name: /^releases$/i }).click();
    expect((await on).ok()).toBe(true);

    await page.getByTestId("settings-back-to-project").click();
    await page.waitForLoadState("networkidle");
    await expect(sidebarReleases).toBeVisible();
  });

  test("the master goes off, and the whole capability leaves with it", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const ts = Date.now();
    await registerAndVerify(page, `master${ts}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(
      page,
      `Mast${ts}`.slice(0, 20),
    );

    const sidebarFolios = page.locator(`a[href="/${slug}/folios"]`);
    await expect(sidebarFolios).toBeVisible();

    // Visit Folios so Project mode remembers it before turning Remember off.
    await sidebarFolios.click();
    await page.waitForURL(`**/${slug}/folios`, { timeout: 15_000 });

    await page.getByTestId("project-settings-button").click();
    await page.waitForURL(`**/${slug}/settings`, { timeout: 15_000 });
    await page.goto(`/${slug}/settings/capabilities`);
    await page.waitForLoadState("networkidle");

    const master = page.getByRole("switch", {
      name: "Remember",
    });
    await expect(master).toHaveAttribute("aria-checked", "true");

    const saved = page.waitForResponse((res) =>
      res.url().includes("/capabilities/remember"),
    );
    await master.click();
    expect((await saved).ok()).toBe(true);

    // The entry goes from Project mode's sidebar, and so does any capability
    // settings section. General stays listed (#Q2565). Back to project falls
    // back to the dashboard instead of 404ing on the disabled /folios URL.
    await expect(
      page.locator(
        `a[href="/${slug}/settings/knowledge"]:not([data-testid="project-settings-button"])`,
      ),
    ).toHaveCount(0);
    await page.getByTestId("settings-back-to-project").click();
    await page.waitForURL(new RegExp(`/${slug}$`), { timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    await expect(sidebarFolios).toHaveCount(0);

    await page.goto(`/${slug}/settings/capabilities`);
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("switch", { name: "Remember" }),
    ).toHaveAttribute("aria-checked", "false", { timeout: 10_000 });

    // And back. Nothing was deleted, so the folios are where they were.
    const back = page.waitForResponse((res) =>
      res.url().includes("/capabilities/remember"),
    );
    await page.getByRole("switch", { name: "Remember" }).click();
    expect((await back).ok()).toBe(true);
    await page.getByTestId("settings-back-to-project").click();
    await page.waitForLoadState("networkidle");
    await expect(sidebarFolios).toBeVisible();
  });

  test("Settings sidebar mode: cog, Back to project, no footer group, collapsed rail, phone and no-switch block (#Q5603)", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const ts = Date.now();
    await registerAndVerify(page, `setmode${ts}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(
      page,
      `Setm${ts}`.slice(0, 20),
      { capabilities: ["plan", "remember", "chat"] },
    );

    const sidebar = page.locator('[data-slot="sidebar"]').first();
    const cog = sidebar.getByTestId("project-settings-button");

    // Project mode: no Settings group in the sidebar footer, cog unpressed in project block.
    await expect(sidebar.locator('[data-slot="sidebar-footer"]')).toHaveCount(
      0,
    );
    await expect(cog).toBeVisible();
    await expect(cog).not.toHaveAttribute("aria-current", "page");

    // Visit a Project page other than dashboard so Back to project remembers it.
    await page.goto(`/${slug}/quests`);
    await page.waitForLoadState("networkidle");

    // Click cog: enters Settings mode on General, cog pressed, no switch segment selected.
    await cog.click();
    await page.waitForURL(`**/${slug}/settings`, { timeout: 15_000 });
    await expect(cog).toHaveAttribute("aria-current", "page");
    await expect(
      sidebar.locator(
        '[data-testid="project-mode-switch"] [aria-current="page"]',
      ),
    ).toHaveCount(0);
    await expect(sidebar.getByTestId("settings-back-to-project")).toBeVisible();
    await expect(
      sidebar.locator(
        `a[href="/${slug}/settings"]:not([data-testid="project-settings-button"])`,
      ),
    ).toHaveAttribute("aria-current", "page");

    // Switch to Members section, then Back to project -> returns to /quests (not settings).
    await sidebar
      .locator(
        `a[href="/${slug}/settings/members"]:not([data-testid="project-settings-button"])`,
      )
      .click();
    await page.waitForURL(`**/${slug}/settings/members`, { timeout: 15_000 });
    await expect(
      sidebar.locator(
        `a[href="/${slug}/settings/members"]:not([data-testid="project-settings-button"])`,
      ),
    ).toHaveAttribute("aria-current", "page");

    await sidebar.getByTestId("settings-back-to-project").click();
    await page.waitForURL(`**/${slug}/quests`, { timeout: 15_000 });
    await expect(cog).not.toHaveAttribute("aria-current", "page");

    // Clicking the cog again opens the Settings root, never the last
    // Settings page (#Q5881).
    await expect(cog).toHaveAttribute("href", `/${slug}/settings`);
    await cog.click();
    await page.waitForURL(`**/${slug}/settings`, { timeout: 15_000 });
    await expect(cog).toHaveAttribute("aria-current", "page");

    // Clicking the Chat segment leaves Settings mode.
    await sidebar
      .getByTestId("project-mode-switch")
      .getByRole("link", { name: /^Chat/ })
      .click();
    await page.waitForURL(`**/${slug}/chat**`, { timeout: 15_000 });
    await expect(cog).not.toHaveAttribute("aria-current", "page");
    await expect(sidebar.locator('[data-slot="sidebar-footer"]')).toHaveCount(
      0,
    );

    // Command palette still lists Settings sections in Project/Chat modes.
    await page.keyboard.press("Control+k");
    const search = page.getByPlaceholder(/search/i);
    await expect(search).toBeVisible({ timeout: 5_000 });
    await search.fill("Members");
    await expect(
      page.getByRole("option", { name: /members/i }).first(),
    ).toBeVisible({ timeout: 5_000 });
    await page.keyboard.press("Escape");

    // Collapsed icon rail: cog sits under mode icons and enters Settings.
    await page.goto(`/${slug}/quests`);
    await page.waitForLoadState("networkidle");
    // The project shell folds by its edge on desktop (#Q5882), and still on
    // Ctrl+B; the topbar button is a phone's only.
    await page.keyboard.press("Control+b");
    await expect(cog).toBeVisible();
    await cog.click();
    await page.waitForURL(`**/${slug}/settings`, { timeout: 15_000 });
    await expect(cog).toHaveAttribute("aria-current", "page");
    await expect(sidebar.getByTestId("settings-back-to-project")).toBeVisible();
    await page.keyboard.press("Control+b");

    // Disable Chat and Prompts (on in a new project, #Q6651): no mode switch
    // -> one-row block (icon, name, cog), Back to project exits.
    await page.goto(`/${slug}/settings/capabilities`);
    await page.waitForLoadState("networkidle");
    for (const [key, name] of [
      ["chat", "Chat"],
      ["prompts", "Prompts"],
    ] as const) {
      const saved = page.waitForResponse((res) =>
        res.url().includes(`/capabilities/${key}`),
      );
      await page.getByRole("switch", { name, exact: true }).click();
      expect((await saved).ok(), key).toBe(true);
    }
    await expect(sidebar.getByTestId("project-mode-switch")).toHaveCount(0);
    await expect(cog).toHaveAttribute("aria-current", "page");
    await expect(sidebar.getByTestId("settings-back-to-project")).toBeVisible();
    await sidebar.getByTestId("settings-back-to-project").click();
    await page.waitForURL(`**/${slug}/quests`, { timeout: 15_000 });
    await expect(sidebar.getByTestId("project-mode-switch")).toHaveCount(0);

    // Phone viewport: cog sits beside project dropdown inside project-block and switches sheet to Settings.
    await page.setViewportSize({ width: 375, height: 812 });
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    const sheet = page.locator('[data-slot="sidebar"][data-mobile="true"]');
    await expect(sheet).toBeVisible();
    const mobileCog = sheet.getByTestId("project-settings-button");
    await expect(mobileCog).toBeVisible();
    await mobileCog.click();
    await page.waitForURL(`**/${slug}/settings`, { timeout: 15_000 });
    await expect(sheet.getByTestId("settings-back-to-project")).toBeVisible();
    await sheet
      .locator(
        `a[href="/${slug}/settings/members"]:not([data-testid="project-settings-button"])`,
      )
      .click();
    await page.waitForURL(`**/${slug}/settings/members`, { timeout: 15_000 });
  });

  test("Phone: a mode tap swaps the sheet's nav and keeps the sheet open (#Q5824)", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const ts = Date.now();
    await registerAndVerify(page, `phmode${ts}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(
      page,
      `Phm${ts}`.slice(0, 20),
      { capabilities: ["plan", "remember", "chat"] },
    );

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/${slug}/quests`);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Menu", exact: true }).click();
    const sheet = page.locator('[data-slot="sidebar"][data-mobile="true"]');
    await expect(sheet).toBeVisible();

    const modes = sheet.getByTestId("project-mode-switch");
    await modes.getByRole("link", { name: /^Chat/ }).click();
    await page.waitForURL(`**/${slug}/chat**`, { timeout: 15_000 });
    await expect(sheet).toBeVisible();
    await expect(modes.getByRole("link", { name: /^Chat/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    // The sheet now shows Chat's nav: Project's entries left it.
    await expect(
      sheet.getByRole("link", { name: "Folios", exact: true }),
    ).toHaveCount(0);

    await modes.getByRole("link", { name: /^Project/ }).click();
    await page.waitForURL((url) => !url.pathname.startsWith(`/${slug}/chat`), {
      timeout: 15_000,
    });
    await expect(sheet).toBeVisible();
    await expect(modes.getByRole("link", { name: /^Project/ })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(
      sheet.getByRole("link", { name: "Folios", exact: true }),
    ).toBeVisible();

    // A nav entry still closes the sheet: only the mode links keep it.
    await sheet.getByRole("link", { name: "Folios", exact: true }).click();
    await page.waitForURL(`**/${slug}/folios`, { timeout: 15_000 });
    await expect(sheet).toBeHidden();
  });
});
