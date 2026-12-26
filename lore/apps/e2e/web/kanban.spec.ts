import { expect, test } from "./_fixtures.ts";
import {
  addKanbanColumn,
  apiPost,
  createProjectViaWizard,
  openBoard,
  pickSelectOption,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * The Kanban board as a surface of its own (epic #2).
 *
 * `quest.spec.ts` owns the view bar and the `defaultSurface` landing, since
 * those are about the Quests page as much as this one. What lives here is
 * the board itself: its tab on the Quests page, how a card reacts to a lifecycle
 * change made on its quest page, and the column configuration behind it.
 *
 * Three of these are regression guards for bugs found by reading the board
 * rather than by using it, so each names the shape it is pinning.
 */
test.describe("Kanban", () => {
  /**
   * #1211, then #Q3580. The board is reached from the Quests page's Board
   * tab: a view of `/quests`, remembered in a cookie, never a URL of its own.
   */
  test("the Board tab opens the board, and the choice is remembered", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    const t = Date.now();
    const projectTitle = `KS${t}`.slice(0, 20);

    await registerAndVerify(page, `kbnav${t}@example.com`, "KanbanNav123!");
    const { slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    await openBoard(page, projectSlug);
    // The same URL as the list: the tab swaps the body, it does not navigate.
    await expect(page).toHaveURL(new RegExp(`/${projectSlug}/quests$`));

    // A reload reopens the board, from the cookie.
    await page.reload();
    await expect(page.getByTestId("kanban-board")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("quests-table")).toHaveCount(0);
  });

  /**
   * #1222. `KanbanBoard`'s grouping only branched on "todo" and "completed",
   * so a shelved quest fell through to the accepted fallback: pressing
   * Shelve — the gesture meaning "I am not doing this" — visibly moved the
   * card FORWARD into In progress.
   *
   * A card opens its quest's page now, not a drawer over the board, so the
   * shelve happens there and the board is read again on the way back.
   */
  test("a quest shelved from its card's page leaves the board", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    const t = Date.now();
    const questTitle = `ShelveCard${t}`;
    const projectTitle = `KSH${t}`.slice(0, 20);

    await registerAndVerify(page, `kbshelve${t}@example.com`, "KanbanShv123!");
    const { id: projectId, slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    const { shortId } = await apiPost<{ shortId: number }>(
      page,
      "createQuest",
      {
        projectId,
        title: questTitle,
        description: "Seeded so the board has a card to shelve",
        area: "Main",
        priority: "low",
        objectives: [],
        attachments: [],
      },
    );

    await openBoard(page, projectSlug);
    const card = page.locator(
      `[data-testid="kanban-card"][data-quest-short-id="${shortId}"]`,
    );
    await expect(card).toBeVisible({ timeout: 10_000 });

    await card.click();
    await expect(page).toHaveURL(
      new RegExp(`/${projectSlug}/quests/${shortId}$`),
      { timeout: 10_000 },
    );
    await expect(page.getByRole("button", { name: /^shelve$/i })).toBeVisible({
      timeout: 10_000,
    });
    await page.getByRole("button", { name: /^shelve$/i }).click();
    await expect(
      page.getByRole("alertdialog", { name: /shelve this quest/i }),
    ).toBeVisible({ timeout: 5_000 });
    await page.getByRole("button", { name: /shelve quest/i }).click();

    await expect(page.getByRole("button", { name: /^unshelve$/i })).toBeVisible(
      { timeout: 10_000 },
    );

    // And the card is gone from EVERY column — the bug was that it was
    // still on the board, one column further along.
    await openBoard(page, projectSlug);
    await expect(card).toHaveCount(0);
  });

  /**
   * #1223, then a plain page. Clicking a card was `setSelectedQuest(quest)`:
   * local state, no URL, no refetch. It then became a sheet over the board;
   * now it is a navigation to the quest's own page, and back is the board,
   * because the Quests page remembers which view it was on.
   */
  test("a card opens its quest's page, and back returns to the board", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    const t = Date.now();
    const questTitle = `CardUrl${t}`;
    const projectTitle = `KC${t}`.slice(0, 20);

    await registerAndVerify(page, `kbcard${t}@example.com`, "KanbanCrd123!");
    const { id: projectId, slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    const { shortId } = await apiPost<{ shortId: number }>(
      page,
      "createQuest",
      {
        projectId,
        title: questTitle,
        description: "Seeded so the board has a card to open",
        area: "Main",
        priority: "low",
        objectives: [],
        attachments: [],
      },
    );

    await openBoard(page, projectSlug);
    const card = page.locator(
      `[data-testid="kanban-card"][data-quest-short-id="${shortId}"]`,
    );
    await card.click();

    // The quest's own page, in full: no sheet, no board behind it.
    await expect(page).toHaveURL(
      new RegExp(`/${projectSlug}/quests/${shortId}$`),
      { timeout: 10_000 },
    );
    await expect(page.getByTestId("quest-header")).toContainText(questTitle, {
      timeout: 10_000,
    });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByTestId("kanban-board")).toHaveCount(0);

    // Back is the board again.
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/${projectSlug}/quests$`), {
      timeout: 10_000,
    });
    await expect(page.getByTestId("kanban-board")).toBeVisible({
      timeout: 10_000,
    });
  });

  /**
   * #1639. The filter bar's search was a raw `<input>` with its own border,
   * height and focus ring, next to a hand-positioned icon, where the quests
   * table passes the same concept through `Control`. Adopting `Control`
   * moved search into `filterForm`, which is a real change to how the value
   * is held - so what the bar DOES is pinned here.
   *
   * ⚠️ Nothing covered this bar before. The quest's description says the
   * e2e suite reaches these controls by `data-testid`; it does not, and did
   * not, which is why the rewire had no guard to answer to.
   */
  test("the filter bar searches on each keystroke", async ({ page }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    const projectTitle = `KF${t}`.slice(0, 20);
    const kept = `Keep${t}`;
    const filtered = `Drop${t}`;

    await registerAndVerify(page, `kbfilter${t}@example.com`, "KanbanFlt123!");
    const { id: projectId, slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    for (const title of [kept, filtered]) {
      await apiPost(page, "createQuest", {
        projectId,
        title,
        description: "Seeded for the filter bar",
        area: "Main",
        priority: "low",
        objectives: [],
        attachments: [],
      });
    }

    await openBoard(page, projectSlug);
    await expect(page.getByTestId("kanban-card")).toHaveCount(2, {
      timeout: 15_000,
    });

    await test.step("typing filters the board without submitting", async () => {
      // `pressSequentially`, not `fill`: the point is that each keystroke
      // filters. `fill` sets the value in one shot and would pass even if
      // the bar had grown a submit button.
      await page.getByTestId("kanban-search").pressSequentially(kept);
      await expect(page.getByTestId("kanban-card")).toHaveCount(1, {
        timeout: 10_000,
      });
      await expect(page.getByText(kept).first()).toBeVisible();
    });

    await test.step("clearing the search brings the board back", async () => {
      await page.getByTestId("kanban-search").fill("");
      await expect(page.getByTestId("kanban-card")).toHaveCount(2, {
        timeout: 10_000,
      });
    });
  });

  /**
   * #1209. The column row was `overflow-hidden` around `min-w-[260px]`
   * children. Seven columns need 1820px, and flex cannot shrink past a
   * min-width, so the rightmost columns were clipped with no way to reach
   * them on a laptop.
   *
   * Asserting `scrollWidth > clientWidth` alone would pass on the broken
   * version too — the content always overflowed. What changed is that the
   * overflow is now reachable, so the test scrolls and checks it moved.
   */
  test("columns past the viewport can be scrolled to", async ({ page }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    const projectTitle = `KSC${t}`.slice(0, 20);

    await registerAndVerify(page, `kbscroll${t}@example.com`, "KanbanScr123!");
    const { id: projectId, slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    // A narrow viewport, so the eight columns cannot possibly fit and the
    // test does not depend on the runner's window size.
    await page.setViewportSize({ width: 900, height: 800 });

    // Fill the configurable band: the wizard leaves one "In Progress" lane,
    // so four more reach the cap of five.
    for (const name of ["Review", "Blocked", "Testing", "Staged"]) {
      await addKanbanColumn(page, projectId, name);
    }

    await openBoard(page, projectSlug);
    // Draft + To do + five sub-columns + Completed.
    await expect(page.getByTestId("kanban-column")).toHaveCount(8);

    const row = page.getByTestId("kanban-columns");
    const overflows = await row.evaluate(
      (el) => el.scrollWidth > el.clientWidth,
    );
    expect(overflows).toBe(true);

    // The half that was broken: the overflow has to be reachable.
    await row.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
    });
    const scrolled = await row.evaluate((el) => el.scrollLeft);
    expect(scrolled).toBeGreaterThan(0);

    // And the last column is actually in view once scrolled there.
    const lastColumn = page.locator(
      '[data-testid="kanban-column"][data-column-key="column:Completed"]',
    );
    await expect(lastColumn).toBeInViewport();
  });

  /**
   * #1210. `reorderKanbanColumns` existed with no caller anywhere, while the
   * settings page rendered a `GripVertical` that was pure decoration —
   * column order could not be changed from the UI at all.
   *
   * ⚠️ The `waitForResponse` is armed BEFORE the drop and awaited before the
   * reload. The drop is optimistic, so the on-screen assertion passes the
   * instant the local array is reordered — well before the POST lands. A
   * reload issued at that point cancels the request in flight, the server
   * keeps the old order, and the feature looks broken; that is exactly how
   * this test failed when it was first written. Same trap the folio tree
   * drag documents in AGENTS.md.
   */
  test("kanban columns can be reordered from settings", async ({ page }) => {
    test.setTimeout(90_000);

    const t = Date.now();
    const projectTitle = `KR${t}`.slice(0, 20);

    await registerAndVerify(page, `kbreorder${t}@example.com`, "KanbanRdr123!");
    const { id: projectId, slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    await addKanbanColumn(page, projectId, "Review");

    // The board's column configuration is its own tab under Quests since
    // #Q2565, listed while `plan.board` is on.
    await page.goto(`/${projectSlug}/settings/work/board`);
    const rows = page.getByTestId("kanban-settings-column");
    await expect(rows).toHaveCount(2, { timeout: 10_000 });
    await expect(rows.nth(0)).toHaveAttribute(
      "data-column-name",
      "In Progress",
    );
    await expect(rows.nth(1)).toHaveAttribute("data-column-name", "Review");

    // Drag the second row's grip onto the first. dnd-kit's PointerSensor has
    // an 8px activation distance, so the move needs intermediate steps —
    // a single mouse.move would be treated as a click.
    const source = rows.nth(1).getByRole("button", { name: /reorder/i });
    const target = rows.nth(0);
    // ⚠️ Centred, and `scrollIntoViewIfNeeded` will not do it. `boundingBox`
    // is viewport relative and `mouse.move` takes viewport coordinates, and
    // "if needed" is satisfied by a grip sitting three pixels off the bottom
    // edge - where the pointerdown lands nowhere and the drag never starts.
    // The columns section sits under seven switches on the Work page, where
    // it used to be the second thing on a page of its own.
    //
    // ⚠️ And the drop lands ON the first row, never past it: `handleReorder`
    // returns early when `over` is null, so a move that clears both rows
    // looks exactly like a drag that never happened.
    await source.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const from = await source.boundingBox();
    const to = await target.boundingBox();
    if (!from || !to) throw new Error("missing bounding boxes");

    const saved = page.waitForResponse(
      (r) => r.url().includes("reorderKanbanColumns") && r.status() === 200,
      { timeout: 15_000 },
    );

    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    // Past the first row's midpoint, not onto it. dnd-kit's sortable strategy
    // swaps when the pointer crosses the neighbour's centre, and stopping
    // exactly on it is a coin flip - which is what it became once the section
    // moved down the Work page and the two rows sat at different offsets.
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
      steps: 12,
    });
    await page.mouse.up();

    await expect(rows.nth(0)).toHaveAttribute("data-column-name", "Review", {
      timeout: 10_000,
    });
    await saved;

    // It persisted, rather than reordering a local array.
    await page.reload();
    await expect(rows).toHaveCount(2, { timeout: 10_000 });
    await expect(rows.nth(0)).toHaveAttribute("data-column-name", "Review");
    await expect(rows.nth(1)).toHaveAttribute(
      "data-column-name",
      "In Progress",
    );

    // And the board renders the new order.
    await openBoard(page, projectSlug);
    const columns = page.getByTestId("kanban-column");
    // Draft and To do first, then the configured columns (#Q4376).
    await expect(columns).toHaveCount(5, { timeout: 10_000 });
    await expect(columns.nth(2)).toHaveAttribute(
      "data-column-key",
      "column:Review",
    );
  });

  /**
   * #1742. The filter bar was clipped out of reach at phone widths.
   *
   * It is a flex line of two items that both refuse to shrink - the form
   * because a `FilterSlot` owns a fixed width, the toggles because they are
   * `whitespace-nowrap` - inside a container that is `overflow-hidden` while
   * the bar itself is `overflow-x: visible`. Measured at 411x845 before the
   * fix: `clientWidth 409` against a `scrollWidth` of 678, with `My cards`,
   * `Overdue` and `No lanes` entirely off-screen and no scrollbar to reach
   * them. 768px was broken too, because the sidebar returns at `md`.
   *
   * Driven at 768px, the narrowest width with a board: a phone shows the list
   * only since #Q6086.
   *
   * The bar wraps rather than scrolls, because `kanbanFiltersAtom` PERSISTS
   * these filters: a tablet can inherit a filtered board from a desktop
   * session, so a filter that is set and merely out of sight is a board that
   * looks broken with no visible cause. This asserts what that buys - every
   * control inside the viewport - rather than the class that delivers it.
   */
  test("the filter bar keeps every control on screen at the board's narrowest width", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    const t = Date.now();
    const projectTitle = `KW${t}`.slice(0, 20);

    await registerAndVerify(page, `kbwrap${t}@example.com`, "KanbanWrap123!");
    const { slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    await page.setViewportSize({ width: 768, height: 1024 });
    await openBoard(page, projectSlug);

    // The bar itself no longer overflows, so nothing is behind its edge.
    const bar = await page.evaluate(() => {
      const el = document
        .querySelector('[data-testid="kanban-filter-due"]')
        ?.closest("div.border-b") as HTMLElement | null;
      if (!el) throw new Error("filter bar not found");
      return { clientWidth: el.clientWidth, scrollWidth: el.scrollWidth };
    });
    expect(bar.scrollWidth).toBe(bar.clientWidth);

    // And each control is reachable where it stands, with no scrolling.
    for (const id of [
      "kanban-search",
      "kanban-filter-due",
      "kanban-lanes",
      "kanban-card-style",
    ]) {
      const box = await page.getByTestId(id).boundingBox();
      expect(box, `${id} has no box`).not.toBeNull();
      expect(box!.x, `${id} starts off-screen`).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width, `${id} ends off-screen`).toBeLessThanOrEqual(
        768,
      );
    }

    // The selects actually work from there - the point of reaching them.
    await pickSelectOption(page, "kanban-filter-due", "Overdue");
  });

  /**
   * #1743. The column header's controls were bare buttons the size of their
   * own 14px glyph, well under half of WCAG 2.2's 24x24 minimum.
   *
   * They were grown into real 24px boxes rather than given invisible
   * `::before` overlays: the two sit 20px apart centre to centre, so two
   * 24px overlays would intersect and one would swallow the other's edge.
   */
  test("the column header controls meet the 24px minimum target size", async ({
    page,
  }) => {
    test.setTimeout(60_000);

    const t = Date.now();
    const projectTitle = `KT${t}`.slice(0, 20);

    await registerAndVerify(page, `kbtap${t}@example.com`, "KanbanTap123!");
    const { slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    await page.setViewportSize({ width: 768, height: 1024 });
    await openBoard(page, projectSlug);

    // The collapse button is on every column; the menu only on a configured,
    // editable one, which is why the audit that found this saw only the first.
    for (const id of ["kanban-column-collapse", "kanban-column-menu"]) {
      const targets = page.getByTestId(id);
      const count = await targets.count();
      expect(count, `${id} not rendered`).toBeGreaterThan(0);

      for (let i = 0; i < count; i++) {
        const box = await targets.nth(i).boundingBox();
        expect(box, `${id} ${i} has no box`).not.toBeNull();
        expect(box!.width, `${id} ${i} width`).toBeGreaterThanOrEqual(24);
        expect(box!.height, `${id} ${i} height`).toBeGreaterThanOrEqual(24);
      }
    }
  });

  /**
   * #Q2081, reported after two weeks of daily use: grouping the board put
   * every lane past the first out of reach.
   *
   * `DndContext` renders no DOM node, so the lanes were direct children of
   * the board root, which is `overflow-hidden`. A grouped lane is `shrink-0`
   * and takes its tallest column's height, so they stacked past the viewport
   * inside a container that clipped them, with nothing between to scroll and
   * no scrollbar to say anything was missing. Grouping by epic on the
   * reporter's project produced 23 lanes.
   *
   * Flat mode was unaffected, and by accident rather than by design: its
   * single lane is `flex-1`, so the root caps it and each column body
   * scrolls inside that. Which is why this asserts BOTH modes - the fix must
   * not give the flat board a second scrollbar beside the columns' own.
   */
  test("grouped lanes scroll, and dragging still works in a scrolled one", async ({
    page,
  }) => {
    test.setTimeout(120_000);

    const t = Date.now();
    const projectTitle = `KL${t}`.slice(0, 20);

    await registerAndVerify(page, `kblane${t}@example.com`, "KanbanLane123!");
    const { id: projectId, slug: projectSlug } = await createProjectViaWizard(
      page,
      projectTitle,
      {},
    );

    // One area per lane. Six is well past a laptop viewport once each lane
    // carries a header and a column body with a minimum height.
    const areas = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot"];
    for (const area of areas) {
      await apiPost(page, "createQuest", {
        projectId,
        title: `Card ${area}`,
        description: "Seeded for the lane stack",
        area,
        priority: "low",
        objectives: [],
        attachments: [],
      });
    }

    // A short viewport, so the stack overflows on any machine rather than
    // only on the one that wrote the test.
    await page.setViewportSize({ width: 1280, height: 700 });
    await openBoard(page, projectSlug);

    const stack = page.getByTestId("kanban-lane-stack");
    const metrics = () =>
      stack.evaluate((el) => ({
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
        overflowY: getComputedStyle(el).overflowY,
      }));

    // Flat first: the board has one scrollbar per column and none here.
    const flat = await metrics();
    expect(flat.overflowY).not.toBe("auto");
    expect(flat.scrollHeight).toBe(flat.clientHeight);

    // Group by area. Lanes start closed, so open every one: the stack only
    // overflows with their columns showing.
    await pickSelectOption(page, "kanban-lanes", "Lanes by area");
    const lanes = page.getByTestId("kanban-lane");
    await expect(lanes).toHaveCount(areas.length, { timeout: 10_000 });
    const headers = page.getByTestId("kanban-lane-header");
    await expect(headers.first()).toHaveAttribute("aria-expanded", "false");
    for (let i = 0; i < areas.length; i++) {
      await headers.nth(i).click();
      await expect(headers.nth(i)).toHaveAttribute("aria-expanded", "true");
    }

    const grouped = await metrics();
    expect(grouped.overflowY).toBe("auto");
    expect(grouped.scrollHeight).toBeGreaterThan(grouped.clientHeight);

    // The last lane is genuinely reachable, which is what the bug denied.
    // Asserted by its box landing inside the viewport after a scroll, not by
    // the scroll call returning.
    const last = lanes.last();
    await last.scrollIntoViewIfNeeded();
    const box = await last.boundingBox();
    expect(box, "the last lane has no box").not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeLessThan(700);

    /*
     * And a card in that scrolled lane still drags. This is the half a
     * layout assertion cannot reach: dnd-kit measures droppables against
     * their scroll container, so a new one between the lanes and the board
     * root is exactly the change that puts every rect in the wrong place.
     *
     * Same pointer choreography as the column-reorder drag above: the
     * PointerSensor has an 8px activation distance, so the move needs
     * intermediate steps or it is treated as a click.
     */
    const card = last.getByTestId("kanban-card").first();
    const movedId = await card.getAttribute("data-quest-short-id");
    expect(movedId, "the card carries no quest id").toBeTruthy();
    const target = last.locator('[data-column-key$="column:In Progress"]');
    await expect(target).toHaveCount(1);

    const from = await card.boundingBox();
    const to = await target.boundingBox();
    if (!from || !to) throw new Error("missing bounding boxes");

    /*
     * ⚠️ Armed BEFORE the drag, and awaited before the reload below.
     *
     * The drop paints its destination optimistically and only then calls the
     * server, so a reload that races the call cancels it in flight - which is
     * exactly what this test did on its first run: the DOM assertion passed
     * on the optimistic paint, the reload killed the request, and the board
     * came back with the card where it started.
     *
     * `acceptQuest` is a plain GET on its own URL rather than a `/api/_batch`
     * entry, so it can be waited on by name. Verified rather than assumed:
     * the first attempt at this test skipped the wait on the belief that
     * every mutation is batched.
     */
    const accepted = page.waitForResponse(
      (r) => r.url().includes("/api/acceptQuest") && r.ok(),
      { timeout: 15_000 },
    );

    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
      steps: 12,
    });
    await page.mouse.up();

    await accepted;

    // The card landed in the column it was dropped on, in its own lane.
    await expect(target.getByTestId("kanban-card")).toHaveCount(1, {
      timeout: 10_000,
    });

    /*
     * ⚠️ And it survives a reload, which is the assertion that means
     * anything. The drop paints its destination optimistically and only then
     * calls the server, so the count above is equally true of a drop the
     * server refused - `handleDragEnd` puts the card back and shows a toast,
     * both of which land after this would have passed. A reload re-runs the
     * loader, so what is on screen came from the database.
     */
    await page.reload();
    await expect(page.getByTestId("kanban-board")).toBeVisible({
      timeout: 15_000,
    });
    // Asserted on the CARD's own id rather than on a lane, and in flat mode:
    // what persisted is the quest's status, and grouping is a view over it.
    // Naming a lane here would tie the check to how `KanbanLanes` happens to
    // order them.
    await expect(
      page.locator(
        `[data-column-key$="column:In Progress"] [data-quest-short-id="${movedId}"]`,
      ),
    ).toHaveCount(1, { timeout: 15_000 });
  });

  /**
   * #Q6377. The bar's search box was as wide as its font made it: with the web
   * font late, it grew when the font arrived, the bar wrapped and the columns
   * dropped a line. And the skeleton has to wrap where the board does.
   */
  test("the filter bar keeps its lines when the font arrives, and the skeleton has as many", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const t = Date.now();
    await registerAndVerify(page, `kbfont${t}@example.com`, "KanbanFnt123!");
    const { id: projectId, slug } = await createProjectViaWizard(
      page,
      `KF${t}`.slice(0, 20),
      {},
    );
    for (let index = 0; index < 6; index += 1) {
      await apiPost(page, "createQuest", {
        projectId,
        title: `Card ${index}`,
        description: "",
        area: "Main",
        priority: "medium",
        tags: ["bug"],
        objectives: [],
        attachments: [],
      });
    }
    await openBoard(page, slug);

    await page.addInitScript(() => {
      const held = window as unknown as { shifted: number };
      held.shifted = 0;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          held.shifted += (entry as unknown as { value: number }).value;
        }
      }).observe({ type: "layout-shift", buffered: true });
    });
    let fonts = 0;
    await page.route(/\.woff2/, async (route) => {
      fonts += 1;
      await new Promise((resolve) => setTimeout(resolve, 2_000));
      await route.continue();
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/_batch.*getBoard/, async (route) => {
      await held;
      await route.continue();
    });

    const board = page.getByTestId("kanban-board");
    const skeleton = page.getByTestId("kanban-board-skeleton");
    const heightOf = async (root: typeof board) =>
      (await root.locator(".chrome").first().boundingBox())!.height;
    const WIDTHS = [
      1000, 1200, 1280, 1440, 1600, 1680, 1700, 1720, 1728, 1740, 1760, 1800,
      1920,
    ];
    const heights = async (root: typeof board) => {
      const found: Record<number, number> = {};
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 903 });
        await page.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(resolve)),
            ),
        );
        found[width] = Math.round(await heightOf(root));
      }
      return found;
    };

    await page.setViewportSize({ width: 1728, height: 903 });
    await page.reload();
    await expect(skeleton).toBeVisible();
    const placeholder = await heights(skeleton);
    release();
    await expect(board).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await heights(board)).toEqual(placeholder);

    await page.setViewportSize({ width: 1728, height: 903 });
    fonts = 0;
    await page.reload();
    await expect(board).toBeVisible();
    const before = await heightOf(board);
    await expect(page.getByText("Card 3")).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(500);
    expect(fonts).toBeGreaterThan(0);
    expect(await heightOf(board)).toBe(before);
    expect(
      await page.evaluate(
        () => (window as unknown as { shifted: number }).shifted,
      ),
    ).toBeLessThan(0.05);
  });
});
