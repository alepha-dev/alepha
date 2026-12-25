import { expect, test } from "./fixtures.ts";

/**
 * The showcase's contract is that every block page renders the real component
 * with real content. Two things can break that silently, and both have already
 * happened once during this app's construction:
 *
 *   - the data path resolving to nothing, which renders an empty table and a
 *     toast rather than a failure;
 *   - a component that hides itself when unconfigured, which renders an empty
 *     box that reads as a broken build.
 *
 * So these specs assert CONTENT, never just that a page returned 200.
 */
test.describe("shell", () => {
  test("home leads with the hero and lists both subjects in the sidebar", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(
      page.getByRole("heading", {
        name: "Blocks for complex & professional use cases.",
      }),
    ).toBeVisible();

    // The version is the build's own, read off `alepha.meta`. Asserting the
    // shape rather than a number: pinning one would fail on the next release,
    // and an empty pill is what a broken read actually looks like.
    await expect(
      page.getByRole("link", { name: /^v\S+ Changelog$/ }),
    ).toBeVisible();

    // Home sits in an unlabelled group, so these two are the only headings
    // the sidebar draws.
    const nav = page.locator('[data-sidebar="group-label"]');
    await expect(nav.filter({ hasText: "Blocks" })).toBeVisible();
    await expect(nav.filter({ hasText: "Pages" })).toBeVisible();
  });

  test("the hero's search field opens the palette with the caret in it", async ({
    page,
  }) => {
    await page.goto("/");

    // The field carries its own visible label; the top bar's magnifier is
    // named "Search". Two controls, one palette, and the names keep them
    // apart here.
    await page
      .getByRole("button", { name: /search blocks and pages/i })
      .click();

    const palette = page.getByRole("dialog");
    await expect(palette).toBeVisible();

    // Regression guard: the dialog does NOT focus the field on its own, and
    // without the caret in it the palette is mouse-only - no typing, no
    // arrows, no Enter - while still advertising ⌘K.
    const input = palette.getByPlaceholder("Search blocks and pages…");
    await expect(input).toBeFocused();

    // Keep this assertion about keyboard input and filtering, not about how
    // many fuzzy subsequences a growing navigation tree happens to contain.
    await input.fill("audit log");
    await expect(palette.getByRole("option")).toHaveCount(1);
  });

  test("the top bar's magnifier opens the palette away from home", async ({
    page,
  }) => {
    // The point of mounting the palette in the layout rather than in the hero:
    // a reader deep in `/pages/*` has no search field on the page, and this
    // button and ⌘K are the only ways in.
    await page.goto("/pages/admin/jobs");

    await page.getByRole("button", { name: "Search", exact: true }).click();

    const palette = page.getByRole("dialog");
    await expect(palette).toBeVisible();
    await expect(
      palette.getByPlaceholder("Search blocks and pages…"),
    ).toBeFocused();
  });

  test("⌘K opens the palette and Enter follows the selection", async ({
    page,
  }) => {
    await page.goto("/blocks/data-table/basic");

    // Retried: a key pressed before the page has hydrated does nothing. Never
    // while the dialog is there, since the shortcut also closes it.
    const dialog = page.getByRole("dialog");
    await expect(async () => {
      if (!(await dialog.isVisible())) {
        await page.keyboard.press("ControlOrMeta+k");
      }
      await expect(dialog).toBeVisible({ timeout: 1000 });
    }).toPass();

    await page.keyboard.type("audit");
    await page.keyboard.press("Enter");

    await expect(page).toHaveURL(/\/pages\/admin\/audits$/);
  });

  test("the top bar carries a working colour-mode control", async ({
    page,
  }) => {
    await page.goto("/");

    // Regression guard: this was `ButtonTheme`, which renders NOTHING until
    // `uiThemeListAtom` holds two entries, so the top bar silently had no
    // control at all.
    await expect(
      page.getByRole("button", { name: /toggle color mode/i }).first(),
    ).toBeVisible();
  });
});

test.describe("Showcase", () => {
  test("the props panel collapses and the viewport control narrows the preview", async ({
    page,
  }) => {
    await page.goto("/blocks/control/select");

    // The panel is open by default, so its first knob is on screen.
    await expect(page.getByLabel("How many items")).toBeVisible();

    await page.getByRole("button", { name: "Hide props" }).click();
    await expect(page.getByLabel("How many items")).toHaveCount(0);

    await page.getByRole("button", { name: "Show props" }).click();
    await expect(page.getByLabel("How many items")).toBeVisible();

    // The viewport control constrains the preview rather than the window, so
    // the proof is the preview's own box.
    const preview = page.getByTestId("showcase-preview");
    const full = (await preview.boundingBox())!.width;

    await page.getByRole("radio", { name: "Mobile" }).click();
    await expect(preview).toHaveAttribute("data-viewport", "mobile");
    const mobile = (await preview.boundingBox())!.width;

    expect(mobile).toBeLessThanOrEqual(375);
    expect(mobile).toBeLessThan(full);

    // A page with no knobs still gets the viewport control, and nothing to
    // toggle the panel with. `Segmented` is a radiogroup, not a row of
    // buttons - its segments answer to `radio`.
    await page.goto("/pages/admin/jobs");
    await expect(page.getByRole("radio", { name: "Mobile" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Hide props" })).toHaveCount(
      0,
    );
  });

  test("a simulated viewport is a real one, not a narrow div", async ({
    page,
  }) => {
    // The whole reason the preview is an iframe. Narrowing a div changes no
    // media query: Tailwind's `sm:` and `useIsMobile()` both ask the WINDOW,
    // so at 375px of preview width inside a 1280px window every component
    // still took its desktop branch. `DataTable` kept its filters inline
    // instead of folding them behind the button it has for exactly that case,
    // and every assertion about the page passed while it did.
    await page.setViewportSize({ width: 1440, height: 820 });
    await page.goto("/blocks/data-table/basic");

    await page.getByRole("radio", { name: "Mobile" }).click();

    const frame = page.frameLocator('[data-testid="showcase-frame"]');
    // Content proves the frame booted the app rather than just existing.
    await expect(frame.getByText("Ada Lovelace")).toBeVisible();

    const inner = await page.locator('[data-testid="showcase-frame"]').evaluate(
      (el) =>
        new Promise<{ width: number; isMobile: boolean; sm: boolean }>(
          (resolve) => {
            const w = (el as HTMLIFrameElement).contentWindow!;
            resolve({
              width: w.innerWidth,
              isMobile: w.matchMedia("(max-width: 767px)").matches,
              sm: w.matchMedia("(min-width: 40rem)").matches,
            });
          },
        ),
    );

    // 375 has to mean 375: padding or a border inside the frame would hand the
    // page a narrower window than the label promises.
    expect(inner.width).toBe(375);
    // `useIsMobile`'s own query, and a Tailwind breakpoint, both answering for
    // the frame rather than for the window around it.
    expect(inner.isMobile).toBe(true);
    expect(inner.sm).toBe(false);
  });

  test("a stored colour mode does not break hydration", async ({ page }) => {
    // Every page here is `static: true`, so its HTML is built with the DEFAULT
    // preference. `ButtonDark` used to pick one icon from the colour mode
    // during render, so a returning visitor's first render disagreed with the
    // prerendered HTML: React #418 on every cold load, and the prerendered
    // tree thrown away and re-rendered. It renders every icon now and lets CSS
    // reveal one, which is what `apps/docs` had already settled on.
    //
    // ⚠️ Only a visitor who has ALREADY chosen a mode saw it, which is why a
    // cold crawl with empty storage stayed green throughout.
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(String(e)));

    await page.goto("/blocks/data-table/basic");
    await page
      .getByRole("button", { name: /toggle color mode/i })
      .first()
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-color-mode", /.+/);

    errors.length = 0;
    // A different prerendered page, loaded cold with the preference stored.
    await page.goto("/blocks/buttons");
    await expect(
      page.getByRole("button", { name: /toggle color mode/i }).first(),
    ).toBeVisible();

    expect(errors.filter((e) => /#418|#423|[Hh]ydrat/.test(e))).toEqual([]);

    // And exactly one icon shows - the swap must reveal one, not hide all.
    const visible = await page
      .getByRole("button", { name: /toggle color mode/i })
      .first()
      .evaluate(
        (b) =>
          [...b.querySelectorAll("svg")].filter(
            (s) => s.getBoundingClientRect().width > 0,
          ).length,
      );
    expect(visible).toBe(1);
  });

  test("the colour-blind mode repaints the signal colours, before paint on the next load", async ({
    page,
  }) => {
    // The token values come from the kit's stylesheet under `:root.cvd`: jsdom
    // applies no stylesheet, so the swap itself is only visible here.
    const errors: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "error") errors.push(m.text());
    });
    page.on("pageerror", (e) => errors.push(String(e)));
    const token = (name: string) =>
      page.evaluate(
        (n) =>
          getComputedStyle(document.documentElement).getPropertyValue(n).trim(),
        name,
      );

    await page.goto("/blocks/buttons");
    const toggle = page
      .getByRole("button", { name: "Colour-blind mode" })
      .first();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    const before = await token("--danger");

    await toggle.click();

    await expect(page.locator("html")).toHaveClass(/(^|\s)cvd(\s|$)/);
    await expect(page.locator("html")).toHaveAttribute("data-vision", "cvd");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(await token("--danger")).not.toBe(before);
    expect((await token("--success")).toLowerCase()).toBe("#0072b2");

    errors.length = 0;
    // Cold, prerendered, with the preference stored: the boot script paints
    // it, and the CSS-revealed icon keeps hydration clean.
    await page.goto("/blocks/data-table/basic");
    await expect(page.locator("html")).toHaveAttribute("data-vision", "cvd");
    await expect(
      page.getByRole("button", { name: "Colour-blind mode" }).first(),
    ).toHaveAttribute("aria-pressed", "true");
    expect(errors.filter((e) => /#418|#423|[Hh]ydrat/.test(e))).toEqual([]);
  });

  test("a props row keeps its label off its input", async ({ page }) => {
    // `Control` in row layout gives a text input a flat 256px, and this panel's
    // rows are 293px: the label column collapsed to 9px and its text rendered
    // ON TOP of the input. Nothing that asserts content can see that - the
    // label was present, visible, and had an accessible name throughout.
    await page.goto("/blocks/toast");

    const boxes = await page.evaluate(() => {
      const input = document.querySelector<HTMLElement>(
        '.showcase-props input[name="message"]',
      );
      const label = input
        ?.closest("div[class*='grid-cols-']")
        ?.querySelector<HTMLElement>("label");
      if (!input || !label) return null;
      const i = input.getBoundingClientRect();
      const l = label.getBoundingClientRect();
      return { labelRight: l.right, labelWidth: l.width, inputLeft: i.left };
    });

    expect(boxes).not.toBeNull();
    // A label squeezed to nothing is the failure, and it overflows silently.
    expect(boxes!.labelWidth).toBeGreaterThan(40);
    expect(boxes!.labelRight).toBeLessThanOrEqual(boxes!.inputLeft);
  });

  test("only the preview scrolls, never the document", async ({ page }) => {
    // The regression this guards is one `fill` prop on `AppShell`. Without it
    // the shell's `<main>` is `flex-1 overflow-auto`, nothing bounds the
    // height, and the DOCUMENT becomes the only scroller - taking the header
    // bar and the props panel out of view with the preview.
    await page.setViewportSize({ width: 1280, height: 620 });
    await page.goto("/blocks/control/text");

    // The SCROLLER, not `showcase-preview` - that one is the width wrapper
    // inside it and never scrolls on its own.
    const scroller = page.getByTestId("showcase-scroll");
    await expect(scroller).toBeVisible();

    const overflow = await page.evaluate(() => ({
      doc:
        document.documentElement.scrollHeight -
        document.documentElement.clientHeight,
      body: document.body.scrollHeight - document.body.clientHeight,
    }));
    expect(overflow.doc).toBeLessThanOrEqual(1);
    expect(overflow.body).toBeLessThanOrEqual(1);

    // And the preview is the one that does scroll, so the content is reachable.
    const previewOverflow = await scroller.evaluate(
      (el) => el.scrollHeight - el.clientHeight,
    );
    expect(previewOverflow).toBeGreaterThan(0);

    // The header bar stays put while the preview moves under it.
    const before = await page
      .getByRole("radio", { name: "Full" })
      .boundingBox();
    await scroller.evaluate((el) => el.scrollTo(0, 300));
    await expect
      .poll(() => scroller.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
    const after = await page.getByRole("radio", { name: "Full" }).boundingBox();
    expect(after!.y).toBe(before!.y);
  });
});

test.describe("Showcase, content wider than the pane", () => {
  test("the shell keeps to the window, and the preview scrolls in its own pane", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/blocks/buttons");

    const buttons = page
      .getByTestId("showcase-preview")
      .getByRole("button", { name: /Hello knob/ });
    await page.getByLabel("Label").fill("Hello knob, longer than its column");
    await expect(buttons.first()).toBeVisible();
    // The click is what scrolled the shell sideways, once it had grown past
    // the window.
    await page.getByRole("switch", { name: "loading" }).click();
    await expect(buttons.first()).toHaveAttribute("aria-busy", "true");

    // The element that scrolled is `overflow-hidden` and shows no scrollbar,
    // so every ancestor of the page is asked for its offset.
    const shell = () =>
      page.evaluate(() => {
        const wrapper = document.querySelector("[data-slot=sidebar-wrapper]")!;
        let scrolledBy = 0;
        for (let el: Element | null = wrapper; el; el = el.parentElement) {
          scrolledBy += Math.abs(el.scrollLeft);
        }
        return {
          scrolledBy,
          overflow: wrapper.scrollWidth - wrapper.clientWidth,
        };
      });
    const whole = async () => {
      expect(await shell()).toEqual({ scrolledBy: 0, overflow: 0 });
      for (const part of [
        page.locator("[data-slot=sidebar-container]").first(),
        page.locator("[data-slot=app-shell-topbar]").getByRole("button").last(),
        page.locator(".showcase-props"),
      ]) {
        await expect(part).toBeInViewport({ ratio: 1 });
      }
    };
    await whole();

    // The end of the widest row is out of the pane, and scrolling to it moves
    // the preview alone.
    const last = buttons.nth(4);
    await expect(last).toHaveCount(1);
    await expect(last).not.toBeInViewport();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await whole();
  });

  test("a detail page keeps its actions whole on a tablet, sidebar open", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto("/pages/admin/users");
    await page.getByRole("link", { name: /@/ }).first().click();

    const action = page.getByRole("button", { name: "Delete user" });
    await expect(action).toBeVisible();
    await expect(action).toBeInViewport({ ratio: 1 });
  });

  test("a form in a narrow column draws one field per row, and two with room", async ({
    page,
  }) => {
    // Between the sidebar and the aside, the form has 144px of a 768px window.
    await page.setViewportSize({ width: 768, height: 900 });
    await page.goto("/pages/admin/users");
    await page.getByRole("link", { name: /@/ }).first().click();

    const top = async (name: string) =>
      (await page.getByLabel(name, { exact: true }).boundingBox())?.y ?? 0;
    const sameRow = async () =>
      Math.abs((await top("Username")) - (await top("Email"))) < 1;

    await expect(page.getByLabel("Username", { exact: true })).toBeVisible();
    await expect.poll(sameRow).toBe(false);

    // Room for the select's value beside its clear button and its chevron.
    const verified = page.getByLabel("Email verified", { exact: true });
    const box = await verified.boundingBox();
    expect(box?.width).toBeGreaterThan(100);

    await page.setViewportSize({ width: 1280, height: 900 });
    await expect.poll(sameRow).toBe(true);
  });
});

test.describe("DataTable", () => {
  test("the summary counts the filtered set, and stays collapsed once closed", async ({
    page,
  }) => {
    await page.goto("/blocks/data-table/addons");

    const summary = page.getByRole("region", { name: "Summary" });
    const figure = (label: string) =>
      summary
        .locator('[data-slot="data-table-stat"]')
        .filter({ has: page.locator("dt", { hasText: label }) })
        .locator("dd")
        .first();

    // Every member, across every page: more than the 20 rows on screen.
    await expect(figure("Members")).toHaveText("75");
    await expect(figure("Invited")).toHaveText("11");

    // The same filter as the rows, so the figures recount the filtered set.
    await page.getByRole("radio", { name: "Invited" }).click();
    await expect(figure("Members")).toHaveText("11");
    await expect(figure("Active")).toHaveText("0");

    const toggle = summary.getByRole("button", { name: "Summary" });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(summary.locator("dl")).toHaveCount(0);

    // The reader's choice outlives the visit, like the page size.
    await page.reload();
    await expect(
      page
        .getByRole("region", { name: "Summary" })
        .getByRole("button", { name: "Summary" }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  test("the tab band never scrolls vertically, and its tabs switch the view", async ({
    page,
  }) => {
    await page.goto("/blocks/data-table/addons");
    await expect(page.getByText("Ada Lovelace")).toBeVisible();

    // Geometry, so a jsdom spec cannot see it: `overflow-x-auto` alone makes
    // the band scroll vertically too, and a tab reaching past its bottom edge
    // drew a scrollbar wherever scrollbars are always shown.
    const band = page.locator('[data-slot="plate-folder-tabs"]');
    const overflow = await band.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      overflowY: getComputedStyle(el).overflowY,
    }));
    expect(overflow.scrollHeight).toBeLessThanOrEqual(overflow.clientHeight);
    expect(overflow.overflowY).toBe("hidden");

    const members = band.getByRole("tab", { name: "Members" });
    const archived = band.getByRole("tab", { name: "Archived" });
    await expect(members).toHaveAttribute("aria-selected", "true");
    await archived.click();
    await expect(archived).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("Ada Lovelace")).toBeHidden();
  });

  test("the help card stays open while the pointer crosses into it", async ({
    page,
  }) => {
    await page.goto("/blocks/data-table/addons");
    await expect(page.getByText("Ada Lovelace")).toBeVisible();

    // A jsdom spec cannot prove this half: the card holds the pointer through
    // the primitive's safe polygon, which is geometry, and needs a layout.
    await page.getByRole("button", { name: "Help" }).hover();
    const card = page.getByText("How this list is counted");
    await expect(card).toBeVisible();

    const box = await card.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2, {
      steps: 12,
    });
    // Past the card's 300ms close delay, with the pointer on it.
    await page.waitForTimeout(700);
    await expect(card).toBeVisible();

    await page.mouse.move(1, 1, { steps: 4 });
    await expect(card).toBeHidden();
  });

  test("renders rows fetched through the action registry", async ({ page }) => {
    await page.goto("/blocks/data-table/basic");

    // Real content, not a row count: an empty table also has a tbody.
    await expect(page.getByText("Ada Lovelace")).toBeVisible();
    await expect(page.getByText("ada.lovelace@alepha.dev")).toBeVisible();
    await expect(page.getByText("No results.")).toHaveCount(0);
  });

  test("filters on the server", async ({ page }) => {
    await page.goto("/blocks/data-table/basic");
    await expect(page.getByText("Ada Lovelace")).toBeVisible();

    // `exact`: the placeholder is the plain "Search" now, which a substring
    // match would also find in any "Search…" field on the page.
    await page.getByPlaceholder("Search", { exact: true }).fill("turing");

    await expect(page.getByText("Alan Turing")).toBeVisible();
    await expect(page.getByText("Ada Lovelace")).toHaveCount(0);
  });

  test("a grouped row action opens a submenu and runs its child", async ({
    page,
  }) => {
    await page.goto("/blocks/data-table/basic");
    await expect(page.getByText("Ada Lovelace")).toBeVisible();

    // The first row's three-dots trigger. A submenu is the one shape a jsdom
    // spec cannot prove lays out, which is why this case is here and not
    // only in `DataTableRowActionGroup.browser.spec.tsx`.
    await page
      .getByRole("button", { name: "Open row actions" })
      .first()
      .click();

    // Closed, the group shows its label and none of its children.
    await expect(
      page.getByRole("menuitem", { name: "Agent Prompts" }),
    ).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "Copy invite prompt" }),
    ).toHaveCount(0);

    await page.getByRole("menuitem", { name: "Agent Prompts" }).click();

    const child = page.getByRole("menuitem", { name: "Copy invite prompt" });
    await expect(child).toBeVisible();
    await child.click();

    // The child's handler ran with the row it belongs to.
    await expect(
      page.getByText("Prompt copied for Ada Lovelace"),
    ).toBeVisible();
  });
});

test.describe("blocks", () => {
  test("a toast is raised on demand", async ({ page }) => {
    await page.goto("/blocks/toast");
    await page.getByRole("button", { name: "Success", exact: true }).click();

    await expect(page.locator("[data-sonner-toast]").first()).toBeVisible();
    await expect(page.getByText("Settings saved")).toBeVisible();
  });

  test("a dialog resolves with the reader's answer", async ({ page }) => {
    await page.goto("/blocks/dialog");
    await page.getByRole("button", { name: "confirm", exact: true }).click();

    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("confirmed")).toBeVisible();
  });

  test("the Tree page draws all three specimens with real rows", async ({
    page,
  }) => {
    await page.goto("/blocks/tree");

    // A 200 with an empty box is what a broken build looks like, so this
    // asserts the content: the three headings, and a row from each specimen.
    await expect(
      page.getByRole("heading", { name: "Read only", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Drag and drop", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Full editor", exact: true }),
    ).toBeVisible();

    // Three trees, one per specimen, each with the fixture's rows in it.
    await expect(page.getByRole("tree", { name: "Files" })).toHaveCount(3);
    // ⚠️ `LICENSE` rather than `README.md`, and not arbitrarily: the third
    // specimen draws a trailing badge, so that row's text is "README.md3" and
    // an anchored match finds two rows out of three. LICENSE carries no count.
    await expect(
      page.locator('[data-slot="tree-view-row"]', { hasText: /^LICENSE$/ }),
    ).toHaveCount(3);

    // The line the drag specimen reports its resolved parent on, which
    // `tree.spec.ts` reads its outcomes off.
    await expect(page.getByTestId("resolved-parent")).toContainText(
      "nothing moved yet",
    );
  });

  test("AutoForm reveals its conditional field", async ({ page }) => {
    await page.goto("/blocks/auto-form/basic");

    await expect(page.getByLabel("Api Token")).toHaveCount(0);
    // Filter on the CURRENT value, not on "Select": `role` defaults to
    // "viewer", so a "Select" filter matches the Region combobox instead and
    // opens a dropdown with no `admin` option in it.
    await page.getByRole("combobox").filter({ hasText: "viewer" }).click();
    await page.getByRole("option", { name: "admin" }).click();

    await expect(page.getByLabel("Api Token")).toBeVisible();
  });

  test("Control is one page per kind of value", async ({ page }) => {
    await page.goto("/blocks/control/text");
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Bio")).toBeVisible();

    await page.goto("/blocks/control/number");
    await expect(page.getByLabel("Age")).toBeVisible();
    // A boolean is a Yes / No select by default, a switch when asked.
    await expect(
      page.getByRole("combobox", { name: "Newsletter" }),
    ).toBeVisible();
    await expect(page.getByRole("switch", { name: "Alerts" })).toBeVisible();

    await page.goto("/blocks/control/date");
    await expect(page.getByLabel("Birthday")).toBeVisible();
    await expect(page.getByLabel("Alarm")).toBeVisible();
  });

  /**
   * ⚠️ **The calendar is a chunk of its own, and this is the only place that
   * can see it.** `Control` dispatches on the schema at runtime, so every form
   * used to ship react-day-picker and date-fns whether it had a date field or
   * not (#Q2185). The date controls now render `LazyCalendar` inside their
   * popover and preload it when the pointer reaches a trigger.
   *
   * A chunk is recognised by its CONTENT, not its name: production chunk names
   * are hashes, and react-day-picker's `rdp-` class prefix is in exactly one of
   * them. jsdom has no chunks at all, so no unit spec can claim this.
   */
  test("the calendar is downloaded when a date trigger is touched, not before", async ({
    page,
  }) => {
    const calendarChunks: string[] = [];
    const reads: Promise<void>[] = [];
    page.on("response", (response) => {
      if (!new URL(response.url()).pathname.endsWith(".js")) return;
      const read = async () => {
        const body = await response.text().catch(() => "");
        if (body.includes("rdp-")) calendarChunks.push(response.url());
      };
      reads.push(read());
    });

    await page.goto("/blocks/control/date");
    const trigger = page.locator('[data-slot="date-trigger"]').first();
    await expect(trigger).toBeVisible();
    await page.waitForLoadState("networkidle");
    await Promise.all(reads);

    // Guard the guard: the page did download its own JavaScript, so an empty
    // list below means the calendar was left out, not that nothing was read.
    expect(reads.length).toBeGreaterThan(0);
    expect(calendarChunks).toEqual([]);

    await trigger.hover();
    await expect
      .poll(async () => {
        await Promise.all(reads);
        return calendarChunks.length;
      })
      .toBe(1);

    await trigger.click();
    const day = page
      .locator('[data-slot="popover-content"] [role="gridcell"] button')
      .filter({ hasText: /^15$/ })
      .first();
    await day.click();

    // A date-only field closes on the pick and shows the day it took.
    await expect(trigger).not.toContainText("Pick a date");
    await expect(trigger).toContainText("15");
  });

  /**
   * ⚠️ **A LAYOUT assertion, and it has to live here.** The clear `x` is
   * positioned, so the only thing that can catch it in the wrong place is a
   * browser that lays the page out. The kit's own `*.browser.spec.tsx` files
   * run under jsdom, where every `getBoundingClientRect()` is zeros and a
   * control with its `x` 480px outside itself passes every one of them - which
   * is how #Q2283 shipped and sat there.
   *
   * The bug: the `x` used to be `absolute right-8` inside a `w-full` wrapper,
   * so it was placed against the FIELD rather than against the trigger. A
   * `triggerClassName`-narrowed trigger in an ordinary stacked form therefore
   * left it floating in the field's empty half. The showcase's "Narrowed,
   * inside a full-width form" group is that exact shape, filled on load.
   */
  test("the clear x is placed on its own trigger, not on the field", async ({
    page,
  }) => {
    await page.goto("/blocks/control/date");

    for (const field of ["window", "zone"]) {
      // By id suffix: `FormField` wires `label[for]` to the trigger's `id`,
      // and React generates the prefix fresh on every render.
      const trigger = page.locator(`[id$="-${field}"]`);
      // The trigger's ADJACENT SIBLING, which is how the kit arranges the two
      // and the locator the rest of the suite uses. Named by shape rather than
      // by its accessible name: every clearable control in the kit says
      // "Clear selection", so a name would match both fields here.
      const clear = page.locator(
        `[id$="-${field}"] + [data-slot="control-clear"]`,
      );
      await expect(trigger).toBeVisible();
      await expect(clear).toBeVisible();

      const t = (await trigger.boundingBox())!;
      const c = (await clear.boundingBox())!;
      // The field around the trigger: wrapper, then `FormField`.
      const box = (await trigger.locator("xpath=../..").boundingBox())!;

      // Guard the guard. If this page ever stops narrowing these triggers,
      // the field and the trigger coincide, and everything below passes
      // whatever the `x` does.
      expect(box.width).toBeGreaterThan(t.width + 100);

      expect(c.x).toBeGreaterThanOrEqual(t.x);
      expect(c.x + c.width).toBeLessThanOrEqual(t.x + t.width);
      // Centred on the trigger, not merely inside it: the `x` sits in a flex
      // row with it, and `items-center` is the only thing centring it.
      expect(Math.abs(c.y + c.height / 2 - (t.y + t.height / 2))).toBeLessThan(
        1.5,
      );

      // Clear of the chevron, which is the trigger's last svg. The two glyphs
      // are the whole right end of the control, and "inside the trigger" is
      // satisfied just as well by one printed on top of the other.
      const chevron = (await trigger.locator("svg").last().boundingBox())!;
      expect(chevron.x).toBeGreaterThan(c.x + c.width);
    }
  });

  test("a scalar-array control can actually be given a value", async ({
    page,
  }) => {
    // Every one of these rendered, was labelled, and was completely unusable:
    // an array of scalars becomes a MULTI-SELECT, and one with no `items` is a
    // select over an empty list. It opened on "No results." and no value could
    // ever be entered, while the page's own help text called it a tag list.
    // Nothing that asserts a control is PRESENT can see that.
    const cases = [
      ["/blocks/control/text", "Tags", "alepha"],
      ["/blocks/control/number", "Seats", "42"],
      ["/blocks/auto-form/array", "Ports", "8080"],
    ] as const;

    for (const [path, label, typed] of cases) {
      await page.goto(path);
      const combo = page.getByRole("combobox", { name: label }).first();
      await combo.click();

      const search = page.getByRole("combobox", { name: "Search\u2026" });
      await search.fill(typed);

      const create = page.getByRole("option", {
        name: new RegExp(`Create.*${typed}`),
      });
      await expect(create).toBeVisible();
      await create.click();

      await expect(combo).toContainText(typed);
      await page.keyboard.press("Escape");
    }
  });

  test("AutoForm splits objects from arrays", async ({ page }) => {
    await page.goto("/blocks/auto-form/object");
    await expect(page.getByText("Billing").first()).toBeVisible();

    // A required object is there from the start, at every level: the form
    // cannot be sent without it.
    await expect(page.getByText("Address").first()).toBeVisible();
    await expect(page.getByLabel("Company")).toBeVisible();

    // An optional one is genuinely absent from the payload until added, and
    // removing it is undone with what was typed.
    await expect(page.getByLabel("Email")).toHaveCount(0);
    await page.getByRole("button", { name: "Add Contact" }).dblclick();
    await page.getByLabel("Email").fill("ada@alepha.dev");
    await page.getByRole("button", { name: "Remove Contact" }).click();
    await expect(page.getByLabel("Email")).toHaveCount(0);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.getByLabel("Email")).toHaveValue("ada@alepha.dev");

    await page.goto("/blocks/auto-form/array");
    // An array of objects is a repeated GROUP, not a tag list, so the seeded
    // rows render their own fields.
    await expect(page.getByText("Members").first()).toBeVisible();
    // The seeded rows, read off the controls they populate.
    await expect(page.locator('input[name$="email"]').first()).toHaveValue(
      "ada@alepha.dev",
    );
    await expect(page.getByText("owner").first()).toBeVisible();
  });

  test("the select page offers every shape of the control", async ({
    page,
  }) => {
    await page.goto("/blocks/control/select");

    // The knob-driven control, then the ones the schema decides on its own.
    await expect(page.getByText("Driven by the knobs")).toBeVisible();
    await expect(page.getByLabel("Fruit (a bare enum)")).toBeVisible();
    await expect(page.getByText("Clearable", { exact: true })).toBeVisible();
  });

  test("buttons render every shape", async ({ page }) => {
    await page.goto("/blocks/buttons");
    await expect(page.getByText("Common shapes")).toBeVisible();
  });
});

/**
 * The primitives' layout and timing, on the Primitives specimen page. jsdom
 * lays nothing out and opens no popup (#F1208), so these are pinned here
 * and nowhere else (#Q2184).
 */
test.describe("primitives", () => {
  /**
   * ⚠️ A LOWER bound only. `TooltipProvider` waits 600ms; a loaded machine can
   * only make the tooltip later, never earlier, so "not open at 300ms" cannot
   * flake. "Open by 700ms" could, and is deliberately not asserted.
   */
  test("the tooltip waits before it opens", async ({ page }) => {
    await page.goto("/blocks/primitives");
    const trigger = page.getByTestId("primitives-tooltip");
    await expect(trigger).toBeVisible();

    await trigger.hover();
    await page.waitForTimeout(300);
    await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0);

    // Guard the guard: the hover is on a real tooltip trigger, so an absent
    // tooltip above means "not yet", never "not at all".
    await expect(page.locator('[data-slot="tooltip-content"]')).toBeVisible({
      timeout: 10_000,
    });
  });

  /**
   * `w-auto max-w-(--available-width)`: a menu sized to its 32px icon trigger
   * would wrap every label, which is what the kit's menus did before.
   */
  test("the dropdown menu is as wide as its longest item, not its trigger", async ({
    page,
  }) => {
    await page.goto("/blocks/primitives");
    const trigger = page.getByTestId("primitives-menu");
    await trigger.click();

    const menu = page.locator('[data-slot="dropdown-menu-content"]');
    await expect(menu).toBeVisible();
    const longest = menu.getByText(
      "Export every quest and folio as a CSV archive",
    );
    const short = menu.getByText("Rename", { exact: true });

    const t = (await trigger.boundingBox())!;
    const m = (await menu.boundingBox())!;
    const l = (await longest.boundingBox())!;
    const s = (await short.boundingBox())!;
    const viewport = page.viewportSize()!;

    // The trigger really is narrower than the longest item, or this proves
    // nothing about sizing.
    expect(t.width).toBeLessThan(l.width);
    expect(m.width).toBeGreaterThanOrEqual(l.width);
    // One line: the long label did not wrap to fit a narrower menu.
    expect(l.height).toBeLessThanOrEqual(s.height + 1);
    expect(m.x).toBeGreaterThanOrEqual(0);
    expect(m.x + m.width).toBeLessThanOrEqual(viewport.width);
  });

  /**
   * The panel's height comes from `--collapsible-panel-height`, which Base UI
   * measures in the browser: jsdom measures nothing, so a panel stuck at 0 or
   * clipped short would pass every jsdom spec.
   */
  test("the collapsible opens to its content's height and leaves once closed", async ({
    page,
  }) => {
    await page.goto("/blocks/primitives");
    const trigger = page.getByTestId("primitives-collapsible");
    const panel = page.getByTestId("primitives-collapsible-panel");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toHaveCount(0);

    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(panel.getByRole("button", { name: "Admin" })).toBeVisible();
    await expect
      .poll(() => panel.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBe(0);
    expect((await panel.boundingBox())!.height).toBeGreaterThan(20);

    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toHaveCount(0);
  });
});

/**
 * The five layout blocks that are shells rather than controls: each one is
 * mostly empty until a caller fills it, so "it rendered" and "it rendered
 * anything" are two different claims. These assert the parts the components
 * themselves own - the frame, the rail, the aside, the tab toolbar, the
 * divided cards - and never a bare 200.
 */
test.describe("layout blocks", () => {
  test("App shell is a second shell, contained and live", async ({ page }) => {
    await page.goto("/blocks/shell");

    // Scoped throughout. There are literally two `AppShell`s on this page and
    // every slot the specimen has, the app's own chrome has too.
    const preview = page.getByTestId("showcase-preview");

    // The four slots a caller fills: brand, nav, breadcrumbs, footer.
    await expect(preview.getByText("Acme")).toBeVisible();
    await expect(preview.getByText("Onboarding")).toBeVisible();
    await expect(preview.getByText("Ada Lovelace")).toBeVisible();

    /**
     * ⚠️ The regression, and it is the same one `/blocks/sidebar` guards.
     * `fill` is what re-anchors the otherwise viewport-fixed rail into the
     * shell's own wrapper; drop it and the specimen renders perfectly while
     * lying across the whole window on top of the page it is nested in.
     */
    await expect(preview.locator('[data-slot="sidebar-container"]')).toHaveCSS(
      "position",
      "absolute",
    );

    // The rail is live rather than decorative: every entry is a link back to
    // this page with a different `?nav=`, which is also what keeps their React
    // keys distinct - `AppShell` keys a nav item by its href, so one shared
    // href is eleven children with the same key.
    await preview.getByRole("link", { name: "Quests" }).click();
    await expect(page).toHaveURL(/nav=quests/);
    await expect(preview.getByRole("link", { name: "Quests" })).toHaveAttribute(
      "data-active",
      "",
    );
  });

  test("Sidebar is a live rail, contained, that collapses to icons", async ({
    page,
  }) => {
    await page.goto("/blocks/sidebar");

    // Scoped throughout: this rail's labels are the same ordinary words as the
    // app's own rail on the left, and half of them appear again in the code
    // block the preview prints beside it.
    const preview = page.getByTestId("showcase-preview");

    // Real content, not a description of it. This page used to be prose.
    await expect(preview.getByText("Acme")).toBeVisible();
    await expect(
      preview.getByRole("button", { name: "Projects" }),
    ).toBeVisible();

    /**
     * ⚠️ The regression this exists for, and it is invisible to every
     * assertion above. The desktop rail is `fixed inset-y-0 h-svh`, pinned to
     * the VIEWPORT: without the provider's re-anchoring it renders perfectly,
     * reads perfectly, and lies across the whole window on top of the app.
     */
    await expect(preview.locator('[data-slot="sidebar-container"]')).toHaveCSS(
      "position",
      "absolute",
    );

    const sub = preview.locator('[data-slot="sidebar-menu-sub"]');
    await expect(sub).toContainText("Analytics");

    await preview.locator('[data-slot="sidebar-trigger"]').click();

    await expect(preview.locator('[data-slot="sidebar"]')).toHaveAttribute(
      "data-state",
      "collapsed",
    );
    // Collapsed to icons the sub-menu is unreachable, whatever its own
    // disclosure is set to - which is why AppShell swaps the group for a
    // dropdown at that width.
    await expect(sub).toBeHidden();
  });

  /**
   * The two tab kinds are the point of `PlateLayout`, and the pair is exactly
   * what a rendering assertion cannot tell apart: both draw five underlined
   * words. So this reads the roles, which is where the difference lives.
   */
  test("Plate is a navigation with link tabs and a tablist without", async ({
    page,
  }) => {
    await page.goto("/blocks/plate");

    // The band above the tabs, which the layout owns as a slot.
    await expect(page.getByText("Shipped 4 September 2026")).toBeVisible();
    await expect(page.getByRole("button", { name: "Publish" })).toBeVisible();

    // `tabsTestId` earns its keep here: every tab label is an ordinary word
    // that the tab BODY prints too.
    const bar = page.getByTestId("plate-tabs");
    // A `<nav>` since folder became the Plate's default look (#Q3579): the
    // navigation role is the element's own, with no attribute to read.
    expect(await bar.evaluate((el) => el.tagName)).toBe("NAV");

    // A routed tab has to stay a link. `role="tab"` on an anchor would take it
    // out of `getByRole("link")` and tell a screen reader it swaps a panel
    // when it actually leaves the page.
    await bar.getByRole("link", { name: /Changelog/ }).click();
    await expect(page).toHaveURL(/tab=changelog/);
    await expect(bar.getByRole("link", { name: /Changelog/ })).toHaveAttribute(
      "aria-current",
      "page",
    );

    // The other kind is a panel swap inside one route, so it is a tablist of
    // buttons and the URL does not move.
    await page.getByLabel("Tab kind").click();
    await page.getByRole("option", { name: "buttons" }).click();

    await expect(bar).toHaveAttribute("role", "tablist");
    await bar.getByRole("tab", { name: /Flow/ }).click();
    await expect(bar.getByRole("tab", { name: /Flow/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page).toHaveURL(/tab=changelog/);
  });

  test("Detail draws its aside, its toolbar and the tab body", async ({
    page,
  }) => {
    await page.goto("/blocks/detail");

    // The identity column, which is the half that disappears below `md`.
    await expect(page.getByText("ada@alepha.dev")).toBeVisible();
    // The clipboard behaviour lives in DetailAside so no page reimplements it.
    await expect(page.getByRole("button", { name: "Copy Id" })).toBeVisible();

    // The toolbar: `Segmented` is a radiogroup, and the caller's actions sit
    // at the other end of it.
    await expect(page.getByRole("radio", { name: /Activity/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Edit" })).toBeVisible();

    // A tab switch changes the body and the URL, which is what `useDetailTab`
    // is for: "that user's sessions" has to be a link somebody can send.
    await page.getByRole("radio", { name: /Members/ }).click();
    await expect(page).toHaveURL(/tab=members/);
    await expect(
      page.getByText("Each body renders what it is given"),
    ).toBeVisible();
  });

  test("Settings opens a dialog with a grouped nav, the cards and the danger zone", async ({
    page,
  }) => {
    await page.goto("/blocks/settings");

    // The dialog is drawn by the app's DialogProvider, outside the preview.
    // Retried: a click that lands before the page has hydrated does nothing.
    const dialog = page.locator("[data-slot=settings-dialog]");
    await expect(async () => {
      await page
        .getByTestId("showcase-preview")
        .getByRole("button", { name: "Open settings" })
        .click();
      await expect(dialog).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(dialog.getByText("Workspace settings")).toBeVisible();

    // The nav groups by `group`; its items are buttons, never anchors.
    const nav = dialog.getByRole("navigation");
    await expect(nav.getByText("Account", { exact: true })).toBeVisible();
    await expect(nav.getByText("Workspace", { exact: true })).toBeVisible();
    await expect(nav.locator("a")).toHaveCount(0);

    // A row is a label and one control, and the label is a real `<label>`
    // when the row is given an `htmlFor`.
    await expect(dialog.getByLabel("Display name")).toHaveValue("Ada Lovelace");

    // Switching section is state: the URL does not move.
    const url = page.url();
    await nav.getByRole("button", { name: "Danger zone" }).click();
    await expect(
      dialog.getByRole("button", { name: "Delete", exact: true }),
    ).toBeVisible();
    expect(page.url()).toBe(url);

    // A confirm opened from a section stacks over the dialog; cancelling it
    // leaves the dialog open.
    await nav.getByRole("button", { name: "Billing" }).click();
    await dialog.getByRole("button", { name: "Switch to yearly" }).click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(
      dialog.getByRole("button", { name: "Switch to yearly" }),
    ).toBeVisible();

    // Escape closes it.
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });
});

/**
 * Auth is five pages, not one page with a dropdown, because that is what it
 * is in an application that mounts it; API keys is the account section the
 * showcase backs with an API of its own. Each entry below
 * is a route AND a sidebar link, and both have been wrong before.
 */
const PAGE_SCREENS = [
  { path: "/pages/auth/login", content: "Continue with Github" },
  { path: "/pages/auth/register", content: "Cancel" },
  { path: "/pages/auth/reset", content: "Email" },
  { path: "/pages/auth/verify", content: "Sign in" },
  { path: "/pages/auth/mfa", content: "a•••@alepha.dev" },
  { path: "/pages/account/keys", content: "CLI on my laptop" },
] as const;

test.describe("page showcases", () => {
  for (const screen of PAGE_SCREENS) {
    test(`${screen.path} renders its own screen`, async ({ page }) => {
      await page.goto(screen.path);

      await expect(page.getByText(screen.content).first()).toBeVisible();

      // A failed action is reported to the READER, not the console, so a page
      // can 200 with every assertion green while telling its visitor an action
      // was not found. The old account security showcase did exactly that.
      await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
    });
  }
});

test.describe("account API keys", () => {
  test("badges each key's state and creates one with a chosen expiry", async ({
    page,
  }) => {
    await page.goto("/pages/account/keys");

    // The live keys: one with no expiry, one inside its warning window.
    await expect(page.getByText("CLI on my laptop")).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "CLI on my laptop" }),
    ).toContainText("Never");
    await expect(page.getByText("CI pipeline")).toBeVisible();

    // The dead ones are filtered out by default (the status filter starts on
    // the live keys); clearing it lists them, each with its badge.
    await expect(page.getByText("Nightly import")).toHaveCount(0);
    await page.getByRole("button", { name: "Clear value: Status" }).click();
    await expect(page.getByText("Nightly import")).toBeVisible();
    await expect(page.getByText("Expired", { exact: true })).toBeVisible();
    await expect(page.getByText("Revoked", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: /new key/i }).click();
    const dialog = page.getByRole("dialog").filter({ hasText: "New API key" });
    await dialog.getByLabel("Name").fill("Deploy bot");

    // The presets come from `GET /api-keys/options`, preselected on its
    // default, and the choice reaches the trigger.
    const expiry = dialog.getByRole("combobox", { name: "Expires after" });
    await expect(expiry).toContainText("90 days");
    await expiry.click();
    for (const preset of ["7 days", "1 year", "No expiration"]) {
      await expect(
        page.getByRole("option", { name: preset, exact: true }),
      ).toBeVisible();
    }
    await page.getByRole("option", { name: "30 days", exact: true }).click();
    await expect(expiry).toContainText("30 days");
    // Base UI leaves `pointer-events: none` on the body when the listbox
    // closes; the next click is Create.
    await page.evaluate(() => {
      document.body.style.pointerEvents = "";
    });

    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByText(/copy your key now/i)).toBeVisible();
  });
});
