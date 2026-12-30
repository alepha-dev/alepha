import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import { createProjectViaWizard, registerAndVerify } from "./_helpers.ts";

/**
 * The shell topbar has to keep every one of its controls reachable at phone
 * width, and the sidebar has to be openable and closable there.
 *
 * The bar is one non-wrapping flex line. On a Lore project page it carries the
 * sidebar trigger, a separator, the breadcrumbs, the Create split button, the
 * search button and four header icons: measured at 375px, 472px of content in
 * 373px of width. Nothing was marked as the one that must survive, so the
 * 100px of overflow fell off the RIGHT end and took Pick theme, Toggle colour
 * mode and the Account menu with it — off-screen, with no horizontal scroll to
 * reach them and no menu they collapse into. The same happened at 768, where
 * the sidebar is docked and eats 255px of the width.
 *
 * ⚠️ The sidebar trigger was never the casualty: it is first in the row and
 * kept its full 32px at every width, before and after. These assert the whole
 * row rather than that one control, because "which end fell off" is an
 * accident of source order and the next control added to the bar can bring the
 * overflow back.
 */
test.describe("Mobile topbar and sidebar", () => {
  const sheet = (page: Page) =>
    page.locator('[data-slot="sidebar"][data-mobile="true"]');

  /**
   * Every header control, with its box, and whether the viewport actually
   * contains it. A control squeezed to zero or pushed past the right edge is
   * still "visible" to Playwright, so this measures instead of asking.
   */
  const headerControls = (page: Page, width: number) =>
    page.evaluate((vw) => {
      const header = document.querySelector("header")!;
      return {
        overflow: header.scrollWidth - header.clientWidth,
        controls: Array.from(header.querySelectorAll("button"))
          // ⚠️ A control the layout deliberately REMOVES is not a squeezed
          // one. Since #Q2049 the three ambient settings buttons are
          // `display: none` below `sm` (feedback #P2144), and a
          // display-none element measures 0x0 - which read as "collapsed"
          // and failed this for the opposite of the reason it exists.
          // `getClientRects()` is empty only for an element generating no
          // box at all, so a control flexed down to nothing still counts.
          .filter((b) => b.getClientRects().length > 0)
          .map((b) => {
            const r = b.getBoundingClientRect();
            return {
              label: b.getAttribute("aria-label"),
              offscreen: Math.round(r.x + r.width) > vw || r.x < 0,
              collapsed: r.width < 20 || r.height < 20,
            };
          }),
      };
    }, width);

  const openProject = async (page: Page, tag: string, title?: string) => {
    const ts = Date.now();
    await registerAndVerify(page, `${tag}${ts}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(
      page,
      title ?? `${tag}${ts}`.slice(0, 20),
      { options: { plan: ["releases"] } },
    );
    return slug;
  };

  test("no header control falls off the viewport at mobile widths", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const slug = await openProject(page, "top");

    // 767 and 768 straddle the `useIsMobile` boundary: below it the sidebar is
    // a Sheet and the whole width is the bar's, above it the sidebar is docked
    // and takes 255px away. Both have to hold.
    for (const width of [375, 767, 768]) {
      await page.setViewportSize({ width, height: 812 });
      await page.goto(`/${slug}`);
      await page.waitForLoadState("networkidle");

      const { overflow, controls } = await headerControls(page, width);
      // Below 768px Create and the sidebar are in the bar at the bottom
      // (#Q6094), which leaves this one two controls less.
      expect(controls.length).toBeGreaterThan(width < 768 ? 2 : 3);
      expect(
        controls.filter((c) => c.offscreen).map((c) => c.label),
        `controls pushed out of a ${width}px viewport`,
      ).toEqual([]);
      expect(
        controls.filter((c) => c.collapsed).map((c) => c.label),
        `controls squeezed at ${width}px`,
      ).toEqual([]);
      expect(overflow, `topbar overflow at ${width}px`).toBe(0);
    }
  });

  test("the breadcrumbs are the one thing that gives way", async ({ page }) => {
    test.setTimeout(120_000);
    // The widest title the schema takes: 24 characters, mostly `W`. Since the
    // three settings buttons moved into the account menu, an ordinary trail
    // fits the 513px bar at 768 whole, and a trail that fits cannot show that
    // it is the thing giving way.
    const slug = await openProject(
      page,
      "crm",
      `WWWWWWWWWWW${Date.now()}`.slice(0, 24),
    );

    const breadcrumbWidth = async (width: number) => {
      await page.setViewportSize({ width, height: 812 });
      await page.goto(`/${slug}`);
      await page.waitForLoadState("networkidle");
      return page.evaluate(() => {
        const bc = document.querySelector('[data-slot="breadcrumb"]');
        return bc ? Math.round(bc.getBoundingClientRect().width) : null;
      });
    };

    // Below `md` the bar at the bottom took two controls (#Q6094): the room
    // is the page's name.
    expect(await breadcrumbWidth(375)).toBeGreaterThan(0);
    // The bar gives up the project's crumb while it is under 64rem, since the
    // sidebar names the project too (#Q6660): at 768, and at 1280 where the
    // docked sidebar leaves it less than that. The page's own crumb stays, and
    // 1440 has room for the whole trail.
    const at768 = await breadcrumbWidth(768);
    expect(at768).toBeGreaterThan(0);
    const at1440 = await breadcrumbWidth(1440);
    expect(at1440).toBeGreaterThan(at768!);
  });

  test("Menu opens the sheet at 375px, and it can be closed", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const slug = await openProject(page, "sht");

    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto(`/${slug}`);
    await page.waitForLoadState("networkidle");

    const trigger = page.getByRole("button", { name: "Menu", exact: true });
    await expect(sheet(page)).toHaveCount(0);
    await trigger.click();
    await expect(sheet(page)).toBeVisible();

    // `sidebar.tsx` passes `[&>button]:hidden` to `SheetContent`, so the sheet
    // has no close button of its own, and while it is open the modal marks the
    // whole page behind it `aria-hidden` — the trigger included. Escape and the
    // overlay are therefore the only ways out, and both have to work or the
    // sidebar is a one-way door.
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);

    await trigger.click();
    await expect(sheet(page)).toBeVisible();
    // Outside the 18rem (288px) sheet.
    await page.mouse.click(340, 400);
    await expect(sheet(page)).toHaveCount(0);
  });

  /**
   * #1746, from feedback #2077 at 491x929: tapping a nav entry navigated and
   * left the sheet up, so the destination rendered behind an overlay the
   * reader had to dismiss by hand.
   *
   * ⚠️ Matched with `:not([data-closed])`, not by counting the element. Base
   * UI keeps a dismissed sheet mounted through its exit animation, so a
   * plain `toHaveCount(0)` here would be asserting the animation's timing.
   */
  test("a nav entry closes the sheet and lands on the page", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const slug = await openProject(page, "nav");

    await page.setViewportSize({ width: 491, height: 929 });
    await page.goto(`/${slug}/reports`);
    await page.waitForLoadState("networkidle");

    const openSheet = page.locator(
      '[data-slot="sidebar"][data-mobile="true"]:not([data-closed])',
    );

    await page.getByRole("button", { name: "Menu", exact: true }).click();
    await expect(openSheet).toBeVisible();

    await openSheet.locator(`a[href="/${slug}/releases"]`).click();

    await page.waitForURL(`**/${slug}/releases`, { timeout: 15_000 });
    await expect(openSheet).toHaveCount(0);
  });

  test("the bar at the bottom opens the create menu, and its room leaves with it", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const slug = await openProject(page, "bar");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/${slug}/feedback`);
    await page.waitForLoadState("networkidle");
    const bar = page.getByRole("navigation", { name: "Main" });
    await expect(bar).toBeVisible();
    const box = (await bar.boundingBox())!;
    expect(Math.round(box.y + box.height)).toBe(844);

    await bar.getByRole("button", { name: "Create" }).click();
    const item = page.getByRole("menuitem", { name: "New quest" });
    await expect(item).toBeVisible();
    // Once it has slid in, the menu is whole on the screen.
    await expect
      .poll(async () => {
        const menu = (await page.getByRole("menu").boundingBox())!;
        return menu.y >= 0 && Math.round(menu.y + menu.height) <= 844;
      })
      .toBe(true);
    await page.keyboard.press("Escape");

    await bar.getByRole("button", { name: "Quests" }).click();
    await page.waitForURL(`**/${slug}/quests`);

    // A desktop window has the sidebar instead.
    await page.setViewportSize({ width: 1280, height: 844 });
    await expect(bar).toHaveCount(0);
    await expect(page.getByTestId("project-create-menu")).toBeVisible();
  });

  /**
   * #Q6374: the logo is beside the step the header shows, whether that is a
   * section above the open page or the open page itself.
   */
  test("the project's icon in the header switches project at 375px", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    const other = await openProject(page, "one", `One${ts}`);
    const { slug } = await createProjectViaWizard(page, `Two${ts}`, {
      capabilities: ["plan", "chat"],
      options: { plan: ["releases"] },
    });
    await page.setViewportSize({ width: 375, height: 812 });

    const icon = page.getByTestId("project-switcher-icon");
    const menu = page.getByRole("menu");
    const step = page.locator('header [data-slot="breadcrumb"] li:visible');

    // A room's name is on the page's own bar: the visible step is Chat.
    await page.goto(`/${slug}/chat/general`);
    await page.waitForLoadState("networkidle");
    await expect(step).toHaveCount(1);
    await expect(step).toHaveText(/Chat$/);
    const room = page.url();
    await icon.click();
    await expect(menu).toBeVisible();
    expect(page.url()).toBe(room);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // A release's page: the step is the current page, and a tag too long for
    // the bar gives way to the logo.
    await page.goto(`/${slug}/releases/${"w".repeat(60)}`);
    await page.waitForLoadState("networkidle");
    await expect(step).toHaveCount(1);
    const box = (await icon.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(40);
    expect(box.height).toBeGreaterThanOrEqual(40);
    expect(
      await step
        .locator('[data-slot="breadcrumb-page"]')
        .evaluate((el) => el.scrollWidth > el.clientWidth),
    ).toBe(true);
    const { overflow, controls } = await headerControls(page, 375);
    expect(overflow).toBe(0);
    expect(controls.filter((c) => c.offscreen || c.collapsed)).toEqual([]);

    await icon.click();
    await menu.getByRole("menuitem", { name: `One${ts}` }).click();
    await page.waitForURL(`**/${other}`);
    await expect(menu).toHaveCount(0);
    await expect(icon).toHaveAccessibleName(`One${ts}, switch project`);

    // A desktop has the rail.
    await page.setViewportSize({ width: 1280, height: 812 });
    await expect(icon).toBeHidden();
  });

  /**
   * The desktop half of the same fix. `toggleSidebar` branches on `isMobile`
   * and the close-on-navigate has to stay behind that branch: collapsing the
   * docked rail on every click would be a new bug, not a fix.
   */
  test("the docked sidebar survives a nav click", async ({ page }) => {
    test.setTimeout(120_000);
    const slug = await openProject(page, "dsk");

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${slug}/feedback`);
    await page.waitForLoadState("networkidle");

    const rail = page.locator('[data-slot="sidebar"][data-state]').first();
    await expect(rail).toHaveAttribute("data-state", "expanded");

    await page.locator(`a[href="/${slug}/releases"]`).first().click();
    await page.waitForURL(`**/${slug}/releases`, { timeout: 15_000 });

    await expect(rail).toHaveAttribute("data-state", "expanded");
  });

  test("collapsing the desktop sidebar centers every icon tile without clipping (#Q5513)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const ts = Date.now();
    await registerAndVerify(page, `col${ts}@example.com`, "GoodPassw0rd");
    const { slug } = await createProjectViaWizard(
      page,
      `Col${ts}`.slice(0, 20),
      {
        capabilities: ["plan", "remember", "ship", "chat"],
        options: {
          plan: ["epics", "releases", "feedback"],
          ship: ["deploy", "stacks"],
        },
      },
    );

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/${slug}`);
    await page.waitForLoadState("networkidle");

    // Dark mode to visually match the reported screenshot too.
    await page.evaluate(() => document.documentElement.classList.add("dark"));

    // Folded from the edge's keyboard handle (#Q5882): the project shell has
    // no topbar button on desktop.
    const edge = page.getByRole("separator", { name: "Resize sidebar" });
    await edge.focus();
    for (let i = 0; i < 10; i++) await edge.press("ArrowLeft");
    const rail = page.locator('[data-slot="sidebar"][data-state]').first();
    await expect(rail).toHaveAttribute("data-collapsible", "icon");
    // Wait for the 200ms width transition to settle before measuring boxes.
    await page.waitForTimeout(300);

    const measurements = await page.evaluate(() => {
      const tiles = Array.from(
        // In the sidebar only: the header draws the open section's tile too
        // (#Q6660).
        document.querySelectorAll(
          '[data-slot="sidebar"] [data-slot="sidebar-nav-tile"]',
        ),
      );
      return tiles.map((tile) => {
        const tr = tile.getBoundingClientRect();
        const btn = tile.closest('[data-sidebar="menu-button"]')!;
        const br = btn.getBoundingClientRect();
        return {
          width: Math.round(tr.width),
          height: Math.round(tr.height),
          centerX: Math.round(tr.left + tr.width / 2),
          btnCenterX: Math.round(br.left + br.width / 2),
          clipped:
            tr.left < br.left - 0.5 ||
            tr.right > br.right + 0.5 ||
            tr.top < br.top - 0.5 ||
            tr.bottom > br.bottom + 0.5,
        };
      });
    });

    expect(measurements.length).toBeGreaterThanOrEqual(8);
    const centers = measurements.map((m) => m.centerX);
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    for (const m of measurements) {
      expect(m.width).toBeGreaterThanOrEqual(27);
      expect(m.height).toBeGreaterThanOrEqual(27);
      expect(Math.abs(m.centerX - m.btnCenterX)).toBeLessThanOrEqual(1);
      expect(m.clipped).toBe(false);
    }
  });
});
