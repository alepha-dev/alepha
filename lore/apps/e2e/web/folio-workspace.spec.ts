import * as fs from "node:fs";

import type { Page } from "@playwright/test";

import { expect, test } from "./_fixtures.ts";
import {
  apiPost,
  createProjectViaWizard,
  emailDirOf,
  fillMarkdownEditor,
  registerAndVerify,
} from "./_helpers.ts";

/**
 * The three-pane folio workspace — the always-editable surface at
 * `/:projectSlug/folios/:shortId` that replaced the old split between a
 * read-only `FolioView` and a separate `/edit` route (deleted, not
 * redirected).
 *
 * Distinct from `folios.spec.ts`, which covers `FolioBrowser`, the
 * file-manager surface at `/:projectSlug/folios`. Everything here is
 * inside one open folio.
 *
 * Coverage:
 *  - summary round-trip (the one net-new capability: the `summary` column
 *    had no web writer at all before this workspace)
 *  - the inspector's Outline / History / Links tabs
 *  - moving a folio by dragging it onto a directory in the tree pane
 *  - find-in-folio (⌘F): match count, stepping, Escape
 *  - focus mode (⌘.) and the tree toggle (⌘\), including persistence
 *  - `/folios` opening with nothing selected, and creating from the tree
 *
 * The directory-table coverage that used to live in `folios.spec.ts` went
 * with the table itself: `/folios` is the workspace now and the tree is the
 * only way around it. What that spec tested and the tree still does —
 * create, rename, delete, move — is covered here and by `folioTreeModel`'s
 * own unit tests.
 */

test.describe.configure({ mode: "serial" });

/**
 * Put the open folio in `mode` from its toolbar (#Q3653). The mode is
 * remembered across folios, so a test that asserts one face picks it rather
 * than inheriting whatever the test before it left.
 */
const pickMode = async (
  page: Page,
  mode: "Edit" | "View" | "Both",
): Promise<void> => {
  const modes = page.getByTestId("folio-mode");
  await expect(modes).toBeVisible({ timeout: 20_000 });
  const value = mode.toLowerCase();
  if ((await modes.getAttribute("data-mode")) !== value) {
    await modes.getByRole("radio", { name: mode }).click();
  }
  await expect(modes).toHaveAttribute("data-mode", value);
};

test.describe("Folio workspace", () => {
  test.setTimeout(180_000);

  test.beforeAll(() => {
    fs.mkdirSync(emailDirOf(), { recursive: true });
  });

  let page: Page;
  let projectId: number;
  let projectSlug: string;
  const stamp = Date.now();
  const folioTitle = `Ward-${stamp}`.slice(0, 24);
  const otherTitle = `Link-${stamp}`.slice(0, 24);
  const dirName = `Vault-${stamp}`.slice(0, 24);
  const summaryText = `Summary written by the workspace at ${stamp}.`;
  const body = [
    "# The first heading",
    "",
    "A ward holds the door. The ward is old, and the door is older.",
    "",
    "## The second heading",
    "",
    "Nothing else to say about the ward.",
  ].join("\n");

  /**
   * Create a folio through the API and return its workspace URL.
   *
   * Not through the editor on purpose: `fillMarkdownEditor` types into the
   * rich-text contenteditable, where "# A heading" is literal text in a
   * paragraph, not a heading — the markdown would arrive escaped and the
   * Outline tab would have nothing to list. Creating through the browser
   * UI is already covered by `folios.spec.ts`; what these tests need is a
   * folio whose stored markdown is exactly what we wrote.
   */
  const createFolio = async (title: string, content?: string) => {
    const folio = await apiPost<{ shortId: number }>(page, "create", {
      title,
      content: content ?? "",
      projectId,
    });
    return `/${projectSlug}/folios/${folio.shortId}`;
  };

  const inspector = () => page.locator('[data-slot="folio-inspector"]');

  let folioUrl = "";

  test.beforeAll(async ({ browser, baseURL }) => {
    const ctx = await browser.newContext({ baseURL });
    page = await ctx.newPage();
    await registerAndVerify(page, `ws-${stamp}@example.com`, "GoodPassw0rd");
    ({ id: projectId, slug: projectSlug } = await createProjectViaWizard(
      page,
      `WS${stamp}`.slice(0, 20),
    ));
    folioUrl = await createFolio(folioTitle, body);
  });

  test.afterAll(async () => {
    await page?.context().close();
  });

  test("01 — summary survives a save and a reload", async () => {
    // Edited from Folio > Edit summary... in every project since #Q3704,
    // where an option used to reveal a field above the body.
    await page.goto(folioUrl);
    const openSummary = async () => {
      await page
        .locator('[data-slot="folio-menubar"]')
        .getByRole("menuitem", { name: "Folio", exact: true })
        .click();
      await page.getByRole("menuitem", { name: "Edit summary…" }).click();
      // The textarea: the dialog is titled "Summary for agents" too.
      return page.getByRole("textbox", { name: /summary for agents/i });
    };
    const summary = await openSummary();
    await expect(summary).toBeVisible({ timeout: 15_000 });

    // ⚠️ No Save click on the folio: the dialog writes the draft, and an
    // existing folio auto-saves (`useFolioAutoSave`, 1.5s after a change).
    // The write still has to be waited for, or the reload below races it.
    // Armed BEFORE the edit that triggers it.
    const saved = page.waitForResponse(
      (r) => /\/api\/update\//.test(r.url()) && r.status() === 200,
      { timeout: 15_000 },
    );
    await summary.fill(summaryText);
    await page.getByRole("button", { name: "Save summary" }).click();
    await saved;

    await page.reload();
    await page.waitForLoadState("networkidle");
    // The column existed before this workspace, but only an agent (through
    // the MCP) could ever write it — this is the guard on the web writer.
    await expect(await openSummary()).toHaveValue(summaryText, {
      timeout: 15_000,
    });
  });

  test("02 — inspector Outline lists the folio's headings", async () => {
    await page.goto(folioUrl);
    await inspector()
      .getByRole("radio", { name: /outline|plan/i })
      .click();

    await expect(
      inspector()
        .getByRole("button", { name: /the first heading/i })
        .first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(
      inspector()
        .getByRole("button", { name: /the second heading/i })
        .first(),
    ).toBeVisible();
  });

  test("03 — inspector History lists a revision", async () => {
    await page.goto(folioUrl);
    await inspector()
      .getByRole("radio", { name: /history|historique/i })
      .click();

    // Test 01 saved once on top of the create, so there is at least one
    // revision to show; the empty state must be gone.
    await expect(
      inspector().getByText(/no revisions yet|aucune révision/i),
    ).toHaveCount(0, { timeout: 15_000 });
    const revisionRows = inspector().getByRole("button", {
      name: /created|edited|créé|modifié/i,
    });
    await expect(revisionRows.first()).toBeVisible({ timeout: 15_000 });
  });

  test("04 — inspector Links shows a backlink from another folio", async () => {
    const shortId = folioUrl.split("/").pop();
    await createFolio(otherTitle, `A pointer to [[#F${shortId}]] and nothing.`);

    await page.goto(folioUrl);
    await inspector()
      .getByRole("radio", { name: /links|liens/i })
      .click();

    // Scoped to the inspector on purpose: the tree pane lists every folio
    // in the project, so an unscoped lookup would pass on the tree row and
    // never touch the Links tab at all.
    await expect(
      inspector().getByText(otherTitle, { exact: false }).first(),
    ).toBeVisible({ timeout: 15_000 });
  });

  test("04b — the menubar's graph draws the folio and its link, and a node opens its folio", async () => {
    // Test 04 left `otherTitle` linking to `folioTitle` (#Q4262).
    await page.goto(folioUrl);
    await page.getByTestId("folio-graph-button").click();
    const graph = page.getByTestId("folio-graph");
    await expect(graph).toBeVisible({ timeout: 15_000 });
    await expect(graph.locator("line")).toHaveCount(1);
    const current = graph.locator('[data-current="true"]');
    await expect(current).toContainText(folioTitle);

    await graph
      .getByTestId("folio-graph-node")
      .filter({ hasText: otherTitle })
      // The dot: a label never takes a click, so it cannot steal one from
      // a neighbour.
      .locator("circle")
      .click();
    await expect(graph).toBeHidden();
    await expect(page).not.toHaveURL(folioUrl);
  });

  test("05 — ⌘F finds every occurrence and Escape closes the bar", async () => {
    await page.goto(folioUrl);
    // Wait for the BODY, not just the summary field. The summary is part of
    // the always-mounted document column, but the body arrives behind
    // `MarkdownEditor`'s lazy boundary — and `useFolioFind` walks the pane's
    // text nodes ONCE per (element, content) pair. Searching before the
    // body is on screen therefore matches nothing and does not retry when
    // it appears, so this precondition is the difference between a real
    // assertion and a race. (That no-retry behaviour predates the
    // View/Edit editor — the MDXEditor body was lazy in exactly the same
    // way — and is worth fixing separately.)
    await expect(page.getByText("A ward holds the door")).toBeVisible({
      timeout: 20_000,
    });

    await page.keyboard.press("ControlOrMeta+f");
    const input = page.getByPlaceholder(/find in folio|rechercher dans le/i);
    await expect(input).toBeVisible({ timeout: 5_000 });

    // "ward" appears three times in the body (title excluded — the find
    // bar searches the document pane, and the title field is an input).
    await input.fill("ward");
    await expect(page.getByText("1 / 3", { exact: true })).toBeVisible({
      timeout: 5_000,
    });

    await input.press("Enter");
    await expect(page.getByText("2 / 3", { exact: true })).toBeVisible();

    await input.press("Shift+Enter");
    await expect(page.getByText("1 / 3", { exact: true })).toBeVisible();

    await input.press("Escape");
    await expect(input).toHaveCount(0);
  });

  test("06 — ⌘. hides both panes and restores them", async () => {
    await page.goto(folioUrl);
    const tree = page.locator('[data-slot="folio-tree"]');
    await expect(inspector()).toBeVisible({ timeout: 15_000 });
    await expect(tree).toBeVisible();

    await page.keyboard.press("ControlOrMeta+.");
    // The inspector unmounts, the tree only hides: see `FolioWorkspaceShell`'s
    // doc for why the tree has to stay mounted.
    await expect(inspector()).toHaveCount(0);
    await expect(tree).toBeHidden();

    await page.keyboard.press("ControlOrMeta+.");
    await expect(inspector()).toBeVisible({ timeout: 5_000 });
    await expect(tree).toBeVisible();
  });

  test("07 — the tree toggle survives a reload", async () => {
    await page.goto(folioUrl);
    // The tree stays MOUNTED when hidden (its collapse state has to
    // survive), so this is a visibility assertion, never a count one.
    const tree = page.locator('[data-slot="folio-tree"]');
    await expect(tree).toBeVisible({ timeout: 15_000 });

    await page.keyboard.press("ControlOrMeta+\\");
    await expect(tree).toBeHidden();

    await page.reload();
    await page.waitForLoadState("networkidle");
    // An explicit toggle is a preference, kept per browser — the pane must
    // still be closed after a reload.
    await expect(tree).toBeHidden({ timeout: 15_000 });

    await page.keyboard.press("ControlOrMeta+\\");
    await expect(tree).toBeVisible({ timeout: 5_000 });
  });

  test("08 — dragging a folio onto a directory in the tree moves it", async () => {
    // A directory to drop into. Created through the API rather than the UI
    // because the surface that used to offer "New directory" from a
    // toolbar is gone — the tree's own button is covered by test 10, and
    // this test is about the drag.
    await page.goto(folioUrl);
    await page.evaluate(
      async ({ pid, name }) => {
        await fetch(`/api/projects/${pid}/folio/directories`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ name }),
        });
      },
      { pid: projectId, name: dirName },
    );
    await page.reload();
    const treeRow = (name: string) =>
      page
        .locator('[data-slot="tree-view-row"]', {
          hasText: new RegExp(`^${name}$`),
        })
        .first();

    await expect(treeRow(folioTitle)).toBeVisible({ timeout: 15_000 });
    await expect(treeRow(dirName)).toBeVisible();

    // Native HTML5 drag & drop (not dnd-kit, which the browser surface
    // uses). A manual mouse sequence, because Chromium only converts held
    // mouse movement into drag events — a single `dragTo` hop leaves the
    // drop target without a `dragover` and the row lands nowhere.
    const source = await treeRow(folioTitle).boundingBox();
    const target = await treeRow(dirName).boundingBox();
    if (!source || !target) throw new Error("tree row bounding boxes missing");
    await page.mouse.move(
      source.x + source.width / 2,
      source.y + source.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(
      source.x + source.width / 2,
      source.y + source.height / 2 + 12,
      { steps: 6 },
    );
    // Land on the row's middle band: the top/bottom 28% of a directory row
    // means "reorder before/after", only the centre means "move inside".
    await page.mouse.move(
      target.x + target.width / 2,
      target.y + target.height / 2,
      { steps: 12 },
    );
    // Armed BEFORE the drop, not after: the move is a fire-and-forget
    // `update` the drop handler starts, and navigating first cancels it
    // in flight — which looks exactly like a drop that did nothing.
    const moved = page.waitForResponse(
      (r) => /\/api\/update\//.test(r.url()) && r.status() === 200,
      { timeout: 15_000 },
    );
    await page.mouse.up();
    await moved;

    // Verified against the row itself, not a listing: the directory table
    // that used to prove this is gone. `directoryId` moving is the actual
    // contract the drop is meant to fulfil.
    const shortId = Number(folioUrl.split("/").pop());
    const movedInto = await page.evaluate(
      async ({ pid, sid }) => {
        const r = await fetch(`/api/list?projectId=${pid}&limit=100`, {
          credentials: "include",
        });
        const rows = (await r.json()) as Array<{
          shortId: number;
          directoryId?: string;
        }>;
        return rows.find((f) => f.shortId === sid)?.directoryId ?? null;
      },
      { pid: projectId, sid: shortId },
    );
    expect(movedInto).not.toBeNull();

    // And the tree agrees: the folio now sits one level deeper than root.
    // The kit indents on the inline start (#Q3332), so it reads the logical
    // property: `paddingLeft` is empty in either direction.
    await page.reload();
    await expect(treeRow(folioTitle)).toBeVisible({ timeout: 15_000 });
    const depth = await treeRow(folioTitle).evaluate(
      (el) =>
        Number.parseInt((el as HTMLElement).style.paddingInlineStart, 10) || 0,
    );
    expect(depth).toBeGreaterThan(8);
  });

  /**
   * Regression guard: opening a folio costs ONE API round-trip.
   *
   * It used to cost three. The route loader batched `getByShortId` +
   * `list` + `listAllDirectories` into one `/api/_batch`, then fired
   * `listAttachments` on its own (it needs the folio's `id`, which only exists
   * after the batch resolves, so it could never join the 10ms
   * `BatchCollector` window), and `FolioHistoryTab` fired `listHistory`
   * from a mount effect — a whole request returning up to ten FULL
   * content snapshots, to render one number in the meta bar that no
   * longer exists (the bar was deleted with the tag feature).
   *
   * All three collapsed: the attachments ride on `getByShortId` as
   * `metadata`, the tree's two lists are seeded by the `/folios` layout
   * loader that necessarily ran first and are not re-fetched inside their
   * freshness window, and the revision rows wait until the History tab is
   * actually opened.
   *
   * Asserted as a count of requests rather than of any one URL: the point
   * is the total, and a future addition that re-splits the call would
   * pass every other test in this file.
   */
  test("09a — opening a folio costs one API request", async () => {
    const row = (name: string) =>
      page
        .locator('[data-slot="tree-view-row"]', {
          hasText: new RegExp(`^${name}$`),
        })
        .first();

    // Land on a folio FIRST, so what the count below measures is a
    // folio-to-folio navigation and not the surrounding one-time work:
    // the `/folios` layout loader, and the editor's project-wide
    // wiki-link quest list (its own fetch, cached for five minutes).
    await page.goto(folioUrl);
    await expect(row(otherTitle)).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(2_000);

    const calls: string[] = [];
    const record = (req: { url: () => string }) => {
      const { pathname, search } = new URL(req.url());
      if (!pathname.startsWith("/api")) return;
      // Telemetry is not what this counts. The sigil ingest fires on every
      // page load and is orthogonal to how many DATA requests a
      // folio-to-folio navigation costs, which is the regression this
      // guards. It never showed up here before `2e9e28fa5` only because
      // the queue's debounce sent it at +5s, past the 2s window below;
      // batching the load into one request moved it inside. Excluding it
      // is what the assertion always meant.
      if (pathname.includes("/sigil")) return;
      calls.push(pathname + search);
    };
    page.on("request", record);
    try {
      await row(otherTitle).click();
      await page.waitForURL(/\/folios\/\d+/, { timeout: 15_000 });
      await page.waitForTimeout(2_000);
    } finally {
      page.off("request", record);
    }

    expect(
      calls,
      `expected one request, got:\n${calls.join("\n")}`,
    ).toHaveLength(1);
    expect(calls[0]).toContain("withAttachments=true");
  });

  test("09 — /folios opens with nothing selected", async () => {
    await page.goto(`/${projectSlug}/folios`);
    await expect(page.locator('[data-slot="folio-tree"]')).toBeVisible({
      timeout: 15_000,
    });
    // The empty state keeps the menubar (#138) — the workspace should not
    // lose its identity on the surface you land on — but not the formatting
    // toolbar, which would be icon buttons that format nothing. The document
    // pane offers a new folio or the search instead of an editor, not a
    // listing of the root the tree already shows (#Q3655).
    await expect(page.getByTestId("folio-root-prompt")).toBeVisible();
    await expect(
      page.locator('[data-slot="folio-directory-listing"]'),
    ).toHaveCount(0);
    await expect(page.locator('[data-slot="folio-menubar"]')).toBeVisible();
    await expect(page.locator('[data-slot="folio-toolbar"]')).toHaveCount(0);
    // By role, not by class: MDXEditor gives its popup container and its
    // placeholder the same classes as the real contenteditable.
    await expect(
      page.getByRole("textbox", { name: /editable markdown/i }),
    ).toHaveCount(0);
  });

  /**
   * Regression guard for #139. `FoliosLayout` mounts the workspace inside a
   * ROW flex container, where a flex item defaults to `flex: 0 1 auto` and
   * sizes to its content — so the workspace silently stopped short of the
   * content area's right edge. Asserted as a measurement rather than a
   * screenshot because the failure was ~260px of dead space, not a visual
   * regression anyone would catch by eye in CI.
   */
  test("08b — the workspace fills the content area at a wide viewport", async () => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(folioUrl);
    await expect(page.locator('[data-slot="folio-menubar"]')).toBeVisible({
      timeout: 15_000,
    });

    const gap = await page.evaluate(() => {
      const right = (sel: string) => {
        const el = document.querySelector(sel);
        return el ? el.getBoundingClientRect().right : 0;
      };
      // The layout `<main>` is the content area the workspace must fill.
      const main = document.querySelector("main");
      return (
        (main?.getBoundingClientRect().right ?? 0) -
        right('[data-slot="folio-menubar"]')
      );
    });

    // 1px of border, not 260px of dead space.
    expect(gap).toBeLessThanOrEqual(2);

    await page.setViewportSize({ width: 1280, height: 900 });
  });

  /**
   * The floating view/edit toggle — all that survives of the deleted meta
   * bar (feedback #62).
   *
   * Two things are asserted that a unit test cannot see. It has to STAY
   * PUT while the document scrolls: it is deliberately a sibling of the
   * scroll container rather than a child, and the child version looks
   * identical until something is long enough to scroll. And the row it
   * used to live in has to be gone — the directory chip, the tag chips
   * and the `#id · N words · N revisions` line, none of which any other
   * test in this file still looks for.
   */
  test("08c — the mode toolbar stays put and outlives the meta bar", async () => {
    await page.goto(folioUrl);
    const toggle = page.getByTestId("folio-mode");
    await expect(toggle).toBeVisible({ timeout: 15_000 });

    // The chip row is gone: no directory chip, no "Add a tag", no counters.
    await expect(
      page.getByRole("button", { name: /^Project root$/ }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: /add a tag|ajouter un tag/i }),
    ).toHaveCount(0);
    await expect(page.getByText(/\d+ (words|mots)/)).toHaveCount(0);

    // Give the document something to scroll, then scroll it.
    const box = await toggle.boundingBox();
    await page.evaluate(() => {
      const pane = document.querySelector('[data-slot="folio-document"]')
        ?.parentElement?.parentElement;
      if (pane) pane.scrollTop = pane.scrollHeight;
    });
    await page.waitForTimeout(300);
    const after = await toggle.boundingBox();
    expect(after?.y).toBeCloseTo(box?.y ?? -1, 0);

    // And it drives the mode: Both shows the editor and its preview side by
    // side (#Q3653), and the choice survives a reload.
    await toggle.getByRole("radio", { name: "Both" }).click();
    await expect(toggle).toHaveAttribute("data-mode", "both");
    const both = page.locator('[data-slot="markdown-both"]');
    await expect(both.locator(".lore-md-edit")).toBeVisible();
    await expect(both.locator(".lore-md-view")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("folio-mode")).toHaveAttribute(
      "data-mode",
      "both",
      { timeout: 15_000 },
    );
    await page
      .getByTestId("folio-mode")
      .getByRole("radio", { name: "View" })
      .click();
    await expect(page.getByTestId("folio-mode")).toHaveAttribute(
      "data-mode",
      "view",
    );
  });

  /**
   * The folio body has NO numbered gutter.
   *
   * This used to assert the opposite: `variant="document"` turned
   * `lineNumbers()` on, on the argument that "the table around line 40" is a
   * usable coordinate in a long folio. It was removed on 2026-08-28 because
   * nothing in the product ever references a folio line number, and a
   * numbered column down the left is the single strongest cue that you are
   * reading source rather than a page.
   *
   * Kept as a test rather than deleted, with the assertion inverted: the
   * option still exists on `CodeMirrorEditor` and `createMarkdownExtensions`
   * for any surface that wants it, so "the folio does not pass it" is a
   * decision that can be undone by one prop and needs a guard.
   *
   * Asserted here rather than in `codeMirrorSetup.browser.spec.ts` because a
   * gutter is DOM: that spec builds a bare `EditorState` on purpose (a view
   * measures layout, and jsdom has no `Range.getClientRects`), so it can see
   * the extension list but never what the extension renders.
   */
  test("08d — the folio body has no line-number gutter, in either mode", async () => {
    await page.goto(folioUrl);
    const toggle = page.getByTestId("folio-mode");
    await expect(toggle).toBeVisible({ timeout: 15_000 });

    // View mode renders through `MarkdownView`, which has no editor at all.
    if ((await toggle.getAttribute("data-mode")) !== "edit") {
      await toggle.getByRole("radio", { name: "Edit" }).click();
    }
    await expect(toggle).toHaveAttribute("data-mode", "edit");

    // The editor is really mounted — without this the assertion below would
    // pass just as well on a pane that failed to render anything at all.
    await expect(page.locator(".cm-content")).toBeVisible({ timeout: 15_000 });
    await expect(page.locator(".cm-lineNumbers")).toHaveCount(0);

    await toggle.getByRole("radio", { name: "View" }).click();
    await expect(toggle).toHaveAttribute("data-mode", "view");
    await expect(page.locator(".cm-lineNumbers")).toHaveCount(0);
  });

  /**
   * Tab indents, and Escape-then-Tab is the way back out.
   *
   * `codeMirrorSetup.browser.spec.ts` can assert the keymap holds
   * `indentWithTab` and that `EditorView.setTabFocusMode` still exists, but
   * not that the pair actually works: tab-focus mode lives on `InputState`,
   * which only exists on a live `EditorView`, and that spec builds a bare
   * `EditorState` because jsdom supplies no `Range.getClientRects`.
   *
   * So the half that matters most is only checkable here. Mounting
   * `indentWithTab` makes this field a keyboard trap unless Escape really
   * does release the next Tab, and a trap is not something to take on
   * faith from a dependency's source.
   */
  test("08e — Tab indents in the editor, and Escape then Tab leaves it", async () => {
    await page.goto(folioUrl);
    const toggle = page.getByTestId("folio-mode");
    await expect(toggle).toBeVisible({ timeout: 15_000 });

    if ((await toggle.getAttribute("data-mode")) !== "edit") {
      await toggle.getByRole("radio", { name: "Edit" }).click();
    }
    await expect(toggle).toHaveAttribute("data-mode", "edit");

    const content = page.locator(".cm-content");
    await expect(content).toBeVisible({ timeout: 15_000 });

    // A line of our own at the end, so the assertion reads a string this
    // test wrote rather than whatever the folio already held.
    await content.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("indent-me");

    // Read the LINE's raw `textContent`, not the pane's text. Both
    // `toContainText` and `toHaveText` normalize whitespace, so they cannot
    // tell "  indent-me" from "indent-me" — which is the entire assertion.
    const lastLine = page.locator(".cm-line").last();
    await expect.poll(() => lastLine.textContent()).toBe("indent-me");

    await page.keyboard.press("Tab");
    await expect.poll(() => lastLine.textContent()).toMatch(/^\s\s+indent-me$/);

    // Shift-Tab takes it back — the half `indentWithTab` carries in `shift`.
    await page.keyboard.press("Shift+Tab");
    await expect.poll(() => lastLine.textContent()).toBe("indent-me");

    // The escape hatch. Focus has to actually leave `.cm-content`, which is
    // the whole claim: a Tab that merely stopped indenting would still be a
    // trap.
    await expect(content).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    await expect(content).not.toBeFocused();
  });

  /**
   * The ⌘F panel, and the reason it is CodeMirror's rather than the find bar.
   *
   * Both halves are asserted here because both are DOM: `.cm-panels` used to
   * theme only the frame, so the strip was a Lore border around native
   * `<input>`s and grey buttons, and the fix is a stylesheet — nothing a
   * bare `EditorState` can see.
   *
   * The colours are compared against the SAME custom properties the rest of
   * the app reads, resolved through a probe element, rather than against
   * literal rgb strings. That is what makes one run stand for every Lore
   * theme and both light and dark: the assertion is the var indirection, and
   * a hardcoded colour anywhere in the panel breaks it.
   */
  test("08f — the ⌘F panel is Lore chrome and finds a match below the fold", async () => {
    const needle = `needle-${stamp}`;
    const longUrl = await createFolio(
      `Long-${stamp}`.slice(0, 24),
      [
        ...Array.from({ length: 400 }, (_, n) => `Line ${n} of padding.`),
        // Twice, adjacent, so one match ends up selected and the other
        // plain — the two rules are separate and both can regress.
        needle,
        needle,
      ].join("\n\n"),
    );

    await page.goto(longUrl);
    const toggle = page.getByTestId("folio-mode");
    await expect(toggle).toBeVisible({ timeout: 15_000 });
    // Polled rather than clicked once: a 400-paragraph folio is still
    // settling when the toggle first paints, and the click landed on a node
    // React had already replaced.
    await expect
      .poll(
        async () => {
          const mode = await toggle.getAttribute("data-mode");
          if (mode === "edit") return mode;
          await toggle
            .getByRole("radio", { name: "Edit" })
            .click({ timeout: 2_000 })
            .catch(() => {});
          return toggle.getAttribute("data-mode");
        },
        { timeout: 30_000 },
      )
      .toBe("edit");

    const content = page.locator(".cm-content");
    await expect(content).toBeVisible({ timeout: 15_000 });

    // The premise of the whole test: CodeMirror paints its viewport only, so
    // the needle 400 paragraphs down is not in the DOM. `useFolioFind` walks
    // exactly this DOM, which is why it cannot serve Edit mode and why the
    // panel below is worth keeping rather than removing.
    await expect(content).not.toContainText(needle);

    await content.click();
    await page.keyboard.press("ControlOrMeta+f");
    const panel = page.locator(".cm-panel.cm-search");
    await expect(panel).toBeVisible();

    const colours = await page.evaluate(() => {
      // Resolve a custom property the way any element in the app would, so
      // the comparison is against the live theme rather than a copy of it.
      const token = (value: string): string => {
        const probe = document.createElement("div");
        probe.style.color = value;
        document.body.appendChild(probe);
        const resolved = getComputedStyle(probe).color;
        probe.remove();
        return resolved;
      };
      const field = document.querySelector<HTMLElement>(
        ".cm-panel.cm-search .cm-textfield",
      );
      const button = document.querySelector<HTMLElement>(
        ".cm-panel.cm-search .cm-button",
      );
      return {
        fieldBackground: field && getComputedStyle(field).backgroundColor,
        buttonBorder: button && getComputedStyle(button).borderTopColor,
        background: token("var(--color-background)"),
        border: token("var(--color-border)"),
      };
    });

    expect(colours.fieldBackground).toBe(colours.background);
    expect(colours.buttonBorder).toBe(colours.border);

    // Typed, not `fill()`ed: CodeMirror's search field commits its query on
    // `keyup`, and a `fill()` sets the value without ever firing one, so the
    // panel showed the needle and searched for the empty string.
    const field = panel.locator('.cm-textfield[name="search"]');
    await field.click();
    await field.pressSequentially(needle);
    await page.keyboard.press("Enter");

    // Found, painted, and scrolled to — the match is in the DOM now only
    // because the search brought its line into the viewport.
    await expect(page.locator(".cm-searchMatch")).toHaveCount(2);
    await expect(content).toContainText(needle);

    // And painted the same green `::highlight(folio-find)` uses in View
    // mode, not the stock yellow. Worth asserting rather than assuming:
    // the stock rule is `&light .cm-searchMatch`, which carries the same
    // specificity as a plain override, so this is decided by a `.cm-content`
    // qualifier that is easy to drop while the rule still looks right.
    await expect(
      page.locator(".cm-searchMatch.cm-searchMatch-selected"),
    ).toHaveCSS("background-color", "oklch(0.696 0.17 162.48)");
    await expect(
      page.locator(".cm-searchMatch:not(.cm-searchMatch-selected)"),
    ).toHaveCSS("background-color", "oklch(0.696 0.17 162.48 / 0.32)");
  });

  test("09b — the empty-state menubar keeps its shape, only its enablement changes", async () => {
    await page.goto(`/${projectSlug}/folios`);
    await expect(page.locator('[data-slot="folio-menubar"]')).toBeVisible({
      timeout: 15_000,
    });

    const menubar = page.locator('[data-slot="folio-menubar"]');

    await test.step("Folio: create is live, everything acting on a document is not", async () => {
      await menubar.getByRole("menuitem", { name: "Folio" }).click();
      // Present but disabled, never removed — a menu that changes its item
      // list between states reads as a different surface.
      await expect(
        page.getByRole("menuitem", { name: "New folio" }),
      ).toBeEnabled();
      await expect(
        page.getByRole("menuitem", { name: "New directory" }),
      ).toBeEnabled();
      // Anchored-but-not-terminated: a menu item's accessible name carries
      // its shortcut glyph too ("Save ⌘S"), so `/^save$/` matches nothing.
      for (const name of [/^save/i, /delete folio/i, /export as/i]) {
        await expect(page.getByRole("menuitem", { name })).toBeDisabled();
      }
      await page.keyboard.press("Escape");
    });

    await test.step("View: the tree toggle stays live, the document ones do not", async () => {
      await menubar.getByRole("menuitem", { name: "View" }).click();
      await expect(
        page.getByRole("menuitem", { name: /folio tree/i }),
      ).toBeEnabled();
      // The mode toggle replaced Rich text / Markdown source. It acts on a
      // document, so with nothing open it is present-but-disabled — the
      // same "shape stays, enablement changes" contract this test exists
      // to pin.
      //
      // Inspector is disabled here for that same reason, and used to be
      // asserted enabled beside the tree because both read as "pane
      // toggles". They are not alike: the tree is mounted on this state and
      // the inspector is not — it lives inside `FolioWorkspaceContent`,
      // which the empty state skips. Enabled, the item flipped a persisted
      // preference with nothing on screen to show for it.
      for (const name of [/toggle preview/i, /^inspector/i]) {
        await expect(page.getByRole("menuitem", { name })).toBeDisabled();
      }

      await page.getByRole("menuitem", { name: /folio tree/i }).click();
      await expect(page.locator('[data-slot="folio-tree"]')).toBeHidden();

      // The toggle persists in localStorage, and these tests share one page
      // in serial mode — put it back so the next test still has a tree.
      await menubar.getByRole("menuitem", { name: "View" }).click();
      await page.getByRole("menuitem", { name: /folio tree/i }).click();
      await expect(page.locator('[data-slot="folio-tree"]')).toBeVisible();
    });

    await test.step("the shortcut glyph the menu advertises actually fires", async () => {
      // `useFolioShortcuts` is mounted by `FolioDocument` everywhere else,
      // and there is no document here — so ⌘\ was a glyph the menu printed
      // and nothing listened for. Driven from the page rather than the menu
      // on purpose: clicking the item exercises the handler map, pressing
      // the key exercises the binding, and only the second one regressed.
      await page.keyboard.press("ControlOrMeta+\\");
      await expect(page.locator('[data-slot="folio-tree"]')).toBeHidden();

      await page.keyboard.press("ControlOrMeta+\\");
      await expect(page.locator('[data-slot="folio-tree"]')).toBeVisible();
    });
  });

  /**
   * A rename in the tree survives the editor's next save.
   *
   * The draft is seeded once, at mount, from the route loader's snapshot,
   * and the tree's rename writes only `userFoliosAtom` — so every save path
   * kept sending the title the editor was opened with, and the rename was
   * silently reverted. Data loss, and invisible until a reload: the
   * workspace has no title FIELD at all, so nothing on screen contradicted
   * the tree's label.
   *
   * That is also why this can only be an e2e. `useFolioDraft.browser.spec`
   * covers `adoptTitle` itself; the sequence that breaks runs across two
   * panes, an atom and two `PATCH`es, and the evidence is what the server
   * holds afterwards.
   */
  test("09e — a tree rename survives the editor's next save", async () => {
    const original = `Seed-${stamp}`.slice(0, 24);
    const renamed = `Renamed-${stamp}`.slice(0, 24);
    const seedUrl = await createFolio(original, "seed");
    await page.goto(seedUrl);

    const tree = page.locator('[data-slot="folio-tree"]');
    await expect(tree).toBeVisible({ timeout: 15_000 });

    // Rename the OPEN folio from the tree, the way the report does: its row
    // is the one the workspace is already showing. The right-click path is
    // the only one there is since feedback #2101 removed the double click
    // (09f); this test is about the SAVE that follows either way.
    const row = tree.getByText(original, { exact: true });
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: /rename|renommer/i }).click();

    const renameBox = tree.getByRole("textbox");
    await expect(renameBox).toBeVisible({ timeout: 10_000 });
    await renameBox.fill(renamed);

    const renameSaved = page.waitForResponse(
      (r) => /\/api\/update\//.test(r.url()) && r.status() === 200,
    );
    await renameBox.press("Enter");
    await renameSaved;
    await expect(tree.getByText(renamed, { exact: true })).toBeVisible();

    // Now make the editor save. Before the fix this write carried the title
    // the draft was seeded with and undid the rename. A folio with content
    // opens in View, so the body has to be reachable first.
    const toggle = page.getByTestId("folio-mode");
    await expect(toggle).toBeVisible({ timeout: 15_000 });
    if ((await toggle.getAttribute("data-mode")) !== "edit") {
      await toggle.getByRole("radio", { name: "Edit" }).click();
    }
    await expect(toggle).toHaveAttribute("data-mode", "edit");
    await expect(page.locator(".cm-content")).toBeVisible({ timeout: 15_000 });

    const editorSaved = page.waitForResponse(
      (r) => /\/api\/update\//.test(r.url()) && r.status() === 200,
      { timeout: 30_000 },
    );
    await page.locator(".cm-content").click();
    await page.keyboard.type(" and a body edit");
    await editorSaved;

    // From the server, not from a tree label that might simply still be
    // showing what it last rendered.
    await page.reload();
    await expect(tree.getByText(renamed, { exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await expect(tree.getByText(original, { exact: true })).toHaveCount(0);
  });

  /**
   * Double click on a tree row does NOTHING of its own.
   *
   * ⚠️ This test used to assert the opposite, and it is kept rather than
   * deleted because the reversal is the point. Double click WAS the rename
   * gesture; feedback #2101 removed it ("remove double-click for rename.
   * It's not nice. we will keep right-click to rename action for that"), so
   * the row now has one gesture with one meaning and the context menu owns
   * renaming.
   *
   * It stays an e2e for the same reason it was one before: only a real
   * browser produces the click / click / dblclick sequence with the
   * `detail` counter `handleClick` reads. What changed is which outcome
   * that sequence has to produce. A directory row's click toggles its
   * disclosure, so the burst's two clicks would toggle twice and land it
   * back closed - the same thing, done faster, giving the opposite answer.
   * The `detail` guard is what stops that, and the child folio staying
   * VISIBLE is the witness. It was the witness for the absence of the
   * toggle before; it is now the witness for exactly one.
   */
  test("09f - double click on a tree row does not rename, and toggles once", async () => {
    const stampf = `${stamp}f`;
    const folioTitle = `Dbl-${stampf}`.slice(0, 24);
    const dirTitle = `DblDir-${stampf}`.slice(0, 24);
    const insideTitle = `DblIn-${stampf}`.slice(0, 24);

    const dir = await page.evaluate(
      async ({ pid, name }) => {
        const res = await fetch(`/api/projects/${pid}/folio/directories`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ name }),
        });
        return (await res.json()) as { id: string; shortId: number };
      },
      { pid: projectId, name: dirTitle },
    );
    await apiPost(page, "create", {
      title: insideTitle,
      content: "",
      projectId,
      directoryId: dir.id,
    });
    await apiPost(page, "create", {
      title: folioTitle,
      content: "",
      projectId,
    });

    const tree = page.locator('[data-slot="folio-tree"]');
    const row = (name: string) =>
      page
        .locator('[data-slot="tree-view-row"]', {
          hasText: new RegExp(`^${name}$`),
        })
        .first();

    await page.goto(`/${projectSlug}/folios`);
    await expect(tree).toBeVisible({ timeout: 15_000 });
    await expect(row(dirTitle)).toBeVisible({ timeout: 15_000 });

    // ── A directory row, FIRST ────────────────────────────────────────
    // Deliberately before the folio half: a directory row's click toggles
    // and never navigates, so nothing here can be racing a route change.
    // Closed by default, so the child is the witness for the disclosure.
    await expect(row(insideTitle)).toHaveCount(0);

    await row(dirTitle).dblclick();

    // No rename, from either click of the burst.
    await expect(tree.getByRole("textbox")).toHaveCount(0);
    // Toggled exactly once, so the directory is where a single click leaves
    // it. Without the `detail` guard the second click closes it again.
    await expect(row(insideTitle)).toBeVisible({ timeout: 10_000 });
    // And it stays there: the old wiring cancelled a 250ms timer, so waiting
    // past that window is what proves nothing is still queued.
    await page.waitForTimeout(600);
    await expect(row(insideTitle)).toBeVisible();
    await expect(tree.getByRole("textbox")).toHaveCount(0);

    // ── A folio row ───────────────────────────────────────────────────
    // ⚠️ Open the folio BEFORE double-clicking its row. A folio row's first
    // click navigates, and this test does not want to measure that: on a
    // slow runner the workspace was still mounting when the assertion ran.
    // Opening first makes the first click a same-route no-op, which is also
    // the case the report describes: the folio you are looking at.
    await row(folioTitle).click();
    await expect(page).toHaveURL(/\/folios\/\d+$/, { timeout: 15_000 });
    await expect(page.getByTestId("folio-mode")).toBeVisible({
      timeout: 15_000,
    });

    await row(folioTitle).dblclick();
    await page.waitForTimeout(600);
    await expect(tree.getByRole("textbox")).toHaveCount(0);

    // ── The gesture that replaced it ──────────────────────────────────
    // Right-click to Rename is what the report kept, so the guarantees that
    // used to be asserted on the double click move here rather than being
    // dropped: the current name, fully selected, and Escape cancels.
    await row(folioTitle).click({ button: "right" });
    await page.getByRole("menuitem", { name: /rename|renommer/i }).click();

    const box = tree.getByRole("textbox");
    await expect(box).toBeVisible({ timeout: 10_000 });
    await expect(box).toHaveValue(folioTitle);
    expect(
      await box.evaluate((el: HTMLInputElement) => [
        el.selectionStart,
        el.selectionEnd,
      ]),
    ).toEqual([0, folioTitle.length]);

    await box.press("Escape");
    await expect(tree.getByRole("textbox")).toHaveCount(0);
    await expect(row(folioTitle)).toBeVisible();
  });

  test("09c — New directory works from the empty-state menubar", async () => {
    await page.goto(`/${projectSlug}/folios`);
    await expect(page.locator('[data-slot="folio-tree"]')).toBeVisible({
      timeout: 15_000,
    });

    await page
      .locator('[data-slot="folio-menubar"]')
      .getByRole("menuitem", { name: "Folio" })
      .click();
    await page.getByRole("menuitem", { name: "New directory" }).click();

    // The tree creates the row and drops straight into inline rename — the
    // reason the menubar routes through the tree's own model rather than
    // instantiating a second one.
    await expect(
      page.locator('[data-slot="folio-tree"]').getByRole("textbox"),
    ).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Enter");
  });

  test("09g - right-clicking below the tree creates at the root", async () => {
    // Feedback #P2134: `FolioTreeContextMenu` is mounted per ROW, so the
    // empty area under the last one - the largest target in the pane - had
    // only the browser's own menu on it.
    const stampe = `${stamp}e`;
    const folioTitle = `Rowmenu ${stampe}`;
    await createFolio(folioTitle);
    await page.goto(`/${projectSlug}/folios`);
    const tree = page.locator('[data-slot="folio-tree"]');
    await expect(tree).toBeVisible({ timeout: 15_000 });

    // ⚠️ The half `FolioTree.browser.spec.tsx` cannot assert: that the
    // filler is real space a pointer can land on. jsdom lays nothing out, so
    // there the element's existence is the whole of what a case can see.
    const area = tree.locator('[data-slot="folio-tree-root-area"]');
    const box = await area.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThan(0);

    await area.click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "New doc" })).toBeVisible();
    // Two items, and none of the row menu's own: Open, rename and delete are
    // all questions about a row.
    await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
    await page.getByRole("menuitem", { name: "New directory" }).click();

    const renaming = tree.getByRole("textbox");
    await expect(renaming).toBeVisible({ timeout: 15_000 });
    const dirName = `Root ${stampe}`;
    await renaming.fill(dirName);
    await page.keyboard.press("Enter");

    // ⚠️ At the ROOT, which is the word the report used. `aria-level` is
    // depth + 1, so 1 is a child of nothing - the assertion a create that
    // inherited the last selection would fail.
    await expect(
      tree.getByRole("treeitem").filter({ hasText: dirName }),
    ).toHaveAttribute("aria-level", "1", { timeout: 15_000 });

    // And the row menu still wins over a row, which is why the trigger is a
    // sibling filler rather than a wrapper around the whole tree. Asserted
    // on a FOLIO row: its menu is the only one that offers no create at all,
    // so a second menu opening behind it would show here.
    await tree
      .getByRole("treeitem")
      .filter({ hasText: folioTitle })
      .click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
    await expect(
      page.getByRole("menuitem", { name: "New directory" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
  });

  test("09d - /folios?dir=<shortId> opens the tree at that directory", async () => {
    // The breadcrumb's directory segments and the tree's own Open / Open in
    // new tab both build this link. Nothing read the parameter, so both
    // landed on the workspace's default state - every directory collapsed
    // and nothing selected.
    const stampd = `${stamp}d`;
    const dirTitle = `Deep-${stampd}`.slice(0, 24);
    const insideTitle = `In-${stampd}`.slice(0, 24);

    const dir = await page.evaluate(
      async ({ pid, name }) => {
        const res = await fetch(`/api/projects/${pid}/folio/directories`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ name }),
        });
        return (await res.json()) as { id: string; shortId: number };
      },
      { pid: projectId, name: dirTitle },
    );
    await apiPost(page, "create", {
      title: insideTitle,
      content: "",
      projectId,
      directoryId: dir.id,
    });

    const row = (name: string) =>
      page
        .locator('[data-slot="tree-view-row"]', {
          hasText: new RegExp(`^${name}$`),
        })
        .first();

    // Plain `/folios` first, to establish that the directory is closed by
    // default - otherwise the assertion below would pass on a tree that
    // simply expands everything.
    await page.goto(`/${projectSlug}/folios`);
    await expect(row(dirTitle)).toBeVisible({ timeout: 15_000 });
    await expect(row(insideTitle)).toHaveCount(0);
    await expect(row(dirTitle)).not.toHaveAttribute("data-selected", "true");

    await page.goto(`/${projectSlug}/folios?dir=${dir.shortId}`);
    // Expanded: its contents are on screen, which is what "opens at that
    // directory" has to mean to a reader.
    await expect(row(insideTitle)).toBeVisible({ timeout: 15_000 });
    // ...and selected, so it is obvious which folder the link meant.
    await expect(row(dirTitle)).toHaveAttribute("data-selected", "true");

    /*
     * The two breadcrumbs, which are deliberately different shapes
     * (feedback #P2137).
     *
     * ⚠️ On the LISTING the bar reads "Project > Folios" and stops, even
     * with a directory open. It always did: `projectFolios`'s loader writes
     * an empty path deliberately, and the deleted `FolioBrowser` was the
     * last thing that filled one. The tree pane is what says where you are
     * here.
     */
    const crumbs = page.getByRole("navigation", { name: /breadcrumb/i });
    await expect(crumbs).toContainText("Folios");
    await expect(crumbs).not.toContainText(dirTitle);

    /*
     * On the DETAIL page it is `#F<n>` and nothing else - the same inert
     * reference leaf an epic and a quest get. The chain plus a long title
     * was a bar made of one title, which is what was reported.
     */
    await row(insideTitle).click();
    await page.waitForURL(new RegExp(`/${projectSlug}/folios/\\d+`), {
      timeout: 20_000,
    });
    const shortId = new URL(page.url()).pathname.split("/").pop();
    await expect(crumbs).toContainText(`#F${shortId}`, { timeout: 15_000 });
    // Neither the title nor the directory it sits in.
    await expect(crumbs).not.toContainText(insideTitle);
    await expect(crumbs).not.toContainText(dirTitle);

    // ⚠️ And at the narrowest width that still SHOWS the bar, which is what
    // objective 4 is about: the failure this replaced was a long title
    // pushing the crumbs off it. The app hides the breadcrumb entirely on a
    // phone, so 900px is where the assertion has something to look at.
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(crumbs).toContainText(`#F${shortId}`);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth + 1,
      ),
    ).toBe(false);
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test("10 — the tree's New folio button starts a folio", async () => {
    await page.goto(`/${projectSlug}/folios`);
    await expect(page.locator('[data-slot="folio-tree"]')).toBeVisible({
      timeout: 15_000,
    });

    /*
     * ⚠️ Both header buttons name themselves to a POINTER as well as to a
     * screen reader (feedback #P2135). They carried `aria-label` alone, so a
     * pointer user got two unlabelled 14px glyphs - and file-plus against
     * folder-plus is the pair worth telling apart, since one makes a
     * directory.
     *
     * Asserted on the attribute, because a native `title` tooltip is drawn
     * by the browser and is not in the DOM to hover for.
     */
    await expect(
      page
        .getByRole("main")
        .getByRole("button", { name: /^new folio$/i })
        .first(),
    ).toHaveAttribute("title", "New folio");
    await expect(
      page.getByRole("button", { name: /^new directory$/i }).first(),
    ).toHaveAttribute("title", "New directory");

    /*
     * The pane collapses from its own header and comes back from the rail
     * (feedback #P2136), the way the inspector already did on the other side
     * of the document. Before this the tree was the asymmetric one: closable
     * only from the menubar or ⌘\.
     */
    const tree = page.locator('[data-slot="folio-tree"]');
    const columnWidth = (await tree.boundingBox())?.width;

    await page
      .getByRole("button", { name: /^collapse the tree$/i })
      .first()
      .click();
    await expect(tree).toBeHidden();

    const rail = page.getByRole("button", { name: /^show the tree$/i });
    await expect(rail).toBeVisible();
    await expect(rail).toHaveAttribute("title", "Show the tree");
    /*
     * The whole strip is the button (#Q3206), so the click lands well BELOW
     * the icon at its top: on the old rail this hit an inert strip and the
     * tree stayed shut.
     */
    const railBox = await rail.boundingBox();
    expect(railBox?.height ?? 0).toBeGreaterThan(200);
    await rail.click({
      position: {
        x: (railBox?.width ?? 36) / 2,
        y: (railBox?.height ?? 0) * 0.75,
      },
    });
    await expect(tree).toBeVisible({ timeout: 10_000 });

    /*
     * ⚠️ And below `TREE_DRAWER_BELOW`, where the pane floats OVER the
     * document instead of taking a column beside it. Two things have to
     * hold there. The drawer is the width the column was, so the new
     * button never resizes the pane it is closing. And the rail does NOT
     * appear: a viewport too narrow for three columns would otherwise
     * carry a permanent strip for a pane nobody collapsed, which changes
     * the default layout rather than offering a way back from an action.
     */
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(tree).toBeVisible();
    expect((await tree.boundingBox())?.width).toBe(columnWidth);

    await page
      .getByRole("button", { name: /^collapse the tree$/i })
      .first()
      .click();
    await expect(tree).toBeHidden();
    await expect(
      page.getByRole("button", { name: /^show the tree$/i }),
    ).toHaveCount(0);

    // Back to the width the rest of this file works at, and the tree with
    // it - the collapse above is a stored preference, not a viewport one.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("button", { name: /^show the tree$/i }).click();
    await expect(tree).toBeVisible({ timeout: 10_000 });

    await page
      .getByRole("main")
      .getByRole("button", { name: /^new folio$/i })
      .first()
      .click();
    // The button asks which kind of folio: Text is the Markdown one.
    await page.getByRole("menuitem", { name: "New doc", exact: true }).click();
    // The tree creates the row and navigates straight into it, ready to be
    // renamed — so the editor is mounted and the chrome is back.
    await page.waitForURL(new RegExp(`/${projectSlug}/folios/\\d+`), {
      timeout: 20_000,
    });
    // A brand-new folio opens in Edit mode — there is nothing to read yet,
    // so the author lands with the caret ready rather than on an empty
    // rendered pane. See `FolioWorkspaceContent`'s `mode` initializer.
    await expect(page.locator(".lore-md-edit .cm-content")).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.locator('[data-slot="folio-directory-listing"]'),
    ).toHaveCount(0);
  });

  test("11 — attachments upload to the open folio, not to a directory", async () => {
    // Replaces the old "drop a file on a directory row" test, which drove a
    // path that no longer exists: an attachment belongs to ONE folio now, so
    // the tree neither shows nor accepts them. That test asserted the bytes
    // landed in a particular DIRECTORY — a question the model can no longer
    // even ask.
    const url = await createFolio(`Attach-${stamp}`.slice(0, 24));
    await page.goto(url);
    // `createFolio` here passes no body, so the folio is empty and opens in
    // Edit mode — this only needs the document to be mounted before the
    // inspector is driven.
    await expect(page.locator('[data-slot="folio-document"]')).toBeVisible({
      timeout: 20_000,
    });

    // The inspector's fourth tab owns attachments now.
    await page.getByRole("radio", { name: /^files$/i }).click();
    // Empty, the tab is one drop zone that is also the picker.
    await expect(page.getByText(/drop files here/i)).toBeVisible();

    const fileName = `attached-${stamp}.txt`;
    const registered = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname.endsWith("/folio/attachments") &&
        r.request().method() === "POST" &&
        r.status() === 200,
      { timeout: 20_000 },
    );
    await page.locator('input[type="file"]').setInputFiles({
      name: fileName,
      mimeType: "text/plain",
      buffer: Buffer.from("hello attachment"),
    });
    await registered;

    // It shows in the panel, and the folio's own list is what the server
    // agrees it belongs to.
    await expect(page.getByText(fileName)).toBeVisible({ timeout: 15_000 });

    const folioShortId = Number(url.split("/").pop());
    const names = await page.evaluate(
      async ({ pid, shortId }) => {
        const folioRes = await fetch(`/api/projects/${pid}/folios/${shortId}`, {
          credentials: "include",
        });
        const folio = (await folioRes.json()) as { id: string };
        const attachmentsRes = await fetch(
          `/api/folios/${folio.id}/attachments`,
          {
            credentials: "include",
          },
        );
        return ((await attachmentsRes.json()) as Array<{ name: string }>).map(
          (b) => b.name,
        );
      },
      { pid: projectId, shortId: folioShortId },
    );
    expect(names).toEqual([fileName]);

    // And it is NOT a row in the tree — the whole point of the move.
    await expect(
      page.locator('[data-slot="tree-view-row"]', {
        hasText: new RegExp(`^${fileName}$`),
      }),
    ).toHaveCount(0);
  });

  test("12 — wiki-links resolve in the rendered body", async () => {
    // Two references in one body: one that resolves to the folio created in
    // `beforeAll`, one that resolves to nothing. Both have to render, and be
    // told apart.
    //
    // ⚠️ This asserts VIEW mode, and the behaviour changed with the editor.
    // Lexical decorated the token in place — it kept its source text and
    // carried the target on `data-wiki-href`. There is no in-place
    // decoration now: View mode renders `rewriteFolioWikiLinks`'s output, so
    // a reference is an ordinary `<a href>` whose text is the RESOLVED
    // title. Edit mode shows the raw `[[#F<n>]]` token, unstyled, because
    // that is what is stored.
    const targetShortId = Number(folioUrl.split("/").pop());
    const hostUrl = await createFolio(
      `Refs-${stamp}`.slice(0, 24),
      `Points at [[#F${targetShortId}]] and at [[#F999999]].`,
    );
    await page.goto(hostUrl);
    // The mode is remembered across folios (#Q3653), and an earlier test
    // left it on Edit: pick View, which is what this asserts.
    await pickMode(page, "View");

    const body = page.locator(".lore-md-view");
    await expect(body).toBeVisible({ timeout: 20_000 });

    const resolved = body.getByRole("link", { name: folioTitle });
    await expect(resolved).toHaveAttribute(
      "href",
      new RegExp(`^/${projectSlug}/folios/\\d+$`),
    );
    // An internal link underlines solid, as the same link in a quest does:
    // the folio-only dotted underline is gone (#Q4807).
    await expect(resolved).toHaveCSS("text-decoration-style", "solid");

    // An unresolved reference keeps the text the author typed, which is the
    // signal that it did not resolve.
    //
    // The marker reaches the DOM intact, reason included, which is what the
    // hover card and the wavy red underline both key on.
    //
    // It did not, for a long time, and this assertion used to pin `href=""`
    // with a comment explaining the loss as accepted. `rewriteFolioWikiLinks`
    // always EMITTED the marker, but View mode renders through `MarkdownView`
    // and react-markdown's default `urlTransform` drops any scheme outside
    // its safe list, so `lore-broken:` arrived as nothing at all. The two
    // ways out considered then were teaching `@alepha/ui` about a
    // Lore-specific scheme (wrong layering) or changing the marker syntax
    // (a reader-side change reaching quest descriptions too).
    //
    // There was a third: a FRAGMENT is a relative URL, so the transform
    // keeps it verbatim, colons and all. `#lore-broken:` costs nothing
    // anywhere else. See `folioWikiLinkResolver.BROKEN_HREF_PREFIX`.
    const brokenLink = body.getByRole("link", {
      name: "[[#F999999]]",
    });
    await expect(brokenLink).toHaveCount(1);
    await expect(brokenLink).toHaveAttribute(
      "href",
      "#lore-broken:folio-not-found",
    );
    // Rendered as broken, not as an ordinary link: the styling is an
    // attribute-selector variant on the prefix, so it only works while the
    // href survives.
    await expect(brokenLink).toHaveCSS("text-decoration-style", "wavy");

    await test.step("the [[ picker inserts a reference", async () => {
      // The picker lives in Edit mode now — it is a `@codemirror/autocomplete`
      // source, not a Lexical typeahead, so the editor has to be mounted
      // before anything can be typed into it.
      await page.keyboard.press("ControlOrMeta+e");
      const editor = page.locator(".lore-md-edit .cm-content");
      await expect(editor).toBeVisible({ timeout: 10_000 });
      await editor.click();

      // End of the document, then a fresh paragraph so the new token cannot
      // merge into the sentence the assertions above depend on.
      await page.keyboard.press("ControlOrMeta+End");
      await page.keyboard.press("Enter");
      // `[[#Ward`, not `[[Ward`: since feedback #2112 the picker waits for
      // the hash and one character. The query is still the TITLE - the hash
      // is the author saying "a reference goes here" and is dropped before
      // filtering, so title lookup is unaffected.
      await page.keyboard.type("[[#Ward");

      // CodeMirror renders its completions as an `option`-role list.
      const option = page.getByRole("option", { name: folioTitle }).first();
      await expect(option).toBeVisible({ timeout: 10_000 });
      await option.click();

      // The picker only ever inserts plain `[[token]]` text — which is why
      // the assertion is on the DOCUMENT, not on any decoration. There is no
      // decoration anymore; the token is markdown like everything else. The
      // token is the typed `#F<n>` form (epic #32), never the title. The body
      // already carries one such token, so this asserts on the count.
      await expect(editor).toContainText(`[[#F${targetShortId}]]`, {
        timeout: 10_000,
      });
      await expect
        .poll(async () => {
          const text = await editor.textContent();
          return text?.split(`[[#F${targetShortId}]]`).length ?? 0;
        })
        .toBe(3);
    });

    await test.step("the markdown round-trip keeps the brackets", async () => {
      // Autosave has already written this — see the note in test 01. The read
      // below goes straight to the API, so it has to happen after the write
      // rather than after a click that no longer exists. `waitForResponse`
      // cannot be armed here (the edit that triggered the save is in the
      // previous step), so poll the stored content instead of racing it.
      //
      // Polled for the SECOND occurrence of the token the picker inserted,
      // not for any `[[`: the body this folio was created with already
      // carries the same token once, so a single match is true before the
      // autosave lands and the assertions below would read the content from
      // before it.
      const shortId = Number(hostUrl.split("/").pop());
      const inserted = `[[#F${targetShortId}]]`;
      await expect
        .poll(
          async () =>
            page.evaluate(
              async ({ pid, sid, token }) => {
                const r = await fetch(`/api/projects/${pid}/folios/${sid}`, {
                  credentials: "include",
                });
                const folio = (await r.json()) as { content?: string };
                return (folio.content ?? "").split(token).length - 1;
              },
              { pid: projectId, sid: shortId, token: inserted },
            ),
          { timeout: 15_000 },
        )
        .toBe(2);

      const content = await page.evaluate(
        async ({ pid, sid }) => {
          const r = await fetch(`/api/projects/${pid}/folios/${sid}`, {
            credentials: "include",
          });
          const folio = (await r.json()) as { content?: string };
          return folio.content ?? "";
        },
        { pid: projectId, sid: shortId },
      );
      // Not `\[\[…\]\]`: MDXEditor escapes brackets on the way out and
      // `normalizeEditorMarkdown` repairs them. A regression there silently
      // drops the project's whole link graph on the next save.
      expect(content).toContain("[[#F999999]]");
      // The token the body was created with, and the one the picker
      // inserted in the previous step.
      expect(content.split(`[[#F${targetShortId}]]`)).toHaveLength(3);
    });
  });

  /**
   * Regression guard for #170: the toolbar's block-type Select published to
   * `applyBlockType$`, an MDXEditor signal with no subscriber, so the control
   * had never worked for any of its five values.
   *
   * Asserts the SAVED MARKDOWN, never the trigger label. The read side was
   * healthy the whole time — the trigger showed "Heading 2" correctly while
   * changing nothing — so a test that checks the trigger passes against the
   * bug it is meant to catch.
   *
   * All five values, because they take three different paths:
   * `$createHeadingNode` for h1/h2/h3, `$createQuoteNode` for quote and
   * `$createParagraphNode` for paragraph. A heading-only test would stay green
   * with quote broken.
   */
  test("13 — View ▸ Text size resizes the document and survives a reload", async () => {
    // ⚠️ Wide, like 08b, and load-bearing for the width half below: at the
    // default 1280 the document pane is narrower than the measure, so
    // `max-width` never binds and the column is the same width at every
    // level whether or not the rule pins it. The assertion passes against
    // the bug it exists to catch.
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.goto(folioUrl);
    await pickMode(page, "View");

    // The rendered body, not the pane around it: the size is set on this
    // wrapper and `MarkdownView`'s own root inherits from it, which is what
    // keeps the `68ch` measure and the text in agreement.
    const SELECTOR = '[data-slot="folio-document"] .lore-md-view';
    await expect(page.locator(SELECTOR)).toBeVisible({ timeout: 15_000 });

    // ⚠️ `page.evaluate` with a fresh `querySelector`, NOT
    // `locator.evaluate`. The latter read an empty string off the very
    // element a `page.evaluate` one line above reported as 18px: this pane
    // remounts when the async wiki-link rewrite lands, and a computed style
    // read through a handle that has just been detached answers `""` for
    // every property rather than throwing. An empty string is not a size,
    // but it is also not a failure loud enough to trust.
    const sizeOf = () =>
      page.evaluate(
        (selector) =>
          getComputedStyle(document.querySelector(selector)!).fontSize,
        SELECTOR,
      );

    const widthOf = () =>
      page.evaluate(
        (selector) =>
          Math.round(
            document.querySelector(selector)!.getBoundingClientRect().width,
          ),
        SELECTOR,
      );

    // Level 3, the size the folio has rendered at since the typography
    // exploration and the default the preference has to open on.
    await expect.poll(sizeOf).toBe("18px");
    const measure = await widthOf();

    await page.getByRole("menuitem", { name: "View", exact: true }).click();
    await page
      .getByRole("menuitemradio", { name: "Small", exact: true })
      .click();

    await expect.poll(sizeOf).toBe("15px");
    // ⚠️ The column does NOT move with the type. It was `68ch` until
    // 2026-09-06, which held the line at ~68 characters and narrowed the page
    // at every step down - and read as the document shrinking rather than the
    // text. Pinned, "text size" changes the text and nothing else, which is
    // what the control's name promises.
    expect(await widthOf()).toBe(measure);

    // The point of the cookie: the server reads it while rendering, so the
    // first paint after a reload is already at the reader's level rather
    // than snapping to it on hydration.
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(page.locator(SELECTOR)).toBeVisible({ timeout: 15_000 });
    await expect.poll(sizeOf).toBe("15px");
  });

  test("14 — the reading size carries every block with it, not just the prose", async () => {
    await page.setViewportSize({ width: 1600, height: 900 });
    const url = await createFolio(
      `Blocks-${stamp}`.slice(0, 24),
      [
        "# Heading one",
        "## Heading two",
        "### Heading three",
        "",
        "A paragraph with `inline code` in it.",
        "",
        "- a list item",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "| a | b |",
        "| - | - |",
        "| 1 | 2 |",
      ].join("\n"),
    );
    await page.goto(url);
    await pickMode(page, "View");

    const ROOT = '[data-slot="folio-document"] [data-slot="markdown-view"]';
    await expect(page.locator(ROOT)).toBeVisible({ timeout: 15_000 });

    const sizes = () =>
      page.evaluate((root) => {
        const px = (selector: string) => {
          const el = document.querySelector(`${root} ${selector}`);
          return el ? Number.parseFloat(getComputedStyle(el).fontSize) : 0;
        };
        return {
          root: Number.parseFloat(
            getComputedStyle(document.querySelector(root)!).fontSize,
          ),
          h1: px("h1"),
          h2: px("h2"),
          h3: px("h3"),
          p: px("p"),
          li: px("li"),
          inlineCode: px("p code"),
          pre: px("pre"),
          table: px("table"),
        };
      }, ROOT);

    const pick = async (level: string) => {
      await page.getByRole("menuitem", { name: "View", exact: true }).click();
      await page
        .getByRole("menuitemradio", { name: level, exact: true })
        .click();
      await page.keyboard.press("Escape");
    };

    // ⚠️ Back to Large first, and NOT redundant: test 13 above leaves the
    // level at Small and the preference is a cookie on a context this file
    // shares across its tests, so "the default" is not where this one
    // starts. That it survives from one test to the next is the feature.
    await pick("Large");

    // Today's look, pinned. Turning a fixed size into a preference must not
    // move the size everyone already has, so the default is asserted
    // exactly rather than proportionally.
    //
    // ⚠️ h3 sets SMALLER than the paragraph it heads (16 against 18) and
    // has since the typography exploration. Preserved deliberately: it is
    // `@alepha/ui`'s own hierarchy and a separate decision from this one.
    await expect.poll(async () => (await sizes()).root).toBe(18);
    const large = await sizes();
    // ⚠️ To a hundredth of a pixel, not exactly. The ratios are thirds and
    // ninths, so `calc(4em / 3)` reports 23.9999 where `calc(10em / 9)`
    // reports 20 - the browser multiplies by a float reciprocal and the
    // rounding falls differently per fraction. Nothing on screen differs;
    // asserting the bits would make this test a hostage to that.
    const expected = {
      root: 18,
      h1: 24,
      h2: 20,
      h3: 16,
      p: 18,
      li: 18,
      inlineCode: 15.3,
      pre: 14.76,
      table: 12,
    };
    for (const [key, value] of Object.entries(expected)) {
      expect(
        large[key as keyof typeof large],
        `${key} must keep the size it has today`,
      ).toBeCloseTo(value, 2);
    }

    await pick("Small");
    await expect.poll(async () => (await sizes()).root).toBe(15);
    const small = await sizes();

    // EVERY block scales, in the same proportion as the body. Headings and
    // the table used to be the exceptions: `@alepha/ui` sets them in
    // rem-based Tailwind sizes (`text-2xl` / `text-xl` / `text-base` /
    // `text-xs`), which are deaf to the container, so picking Small shrank
    // the prose around headings that did not move.
    for (const [key, before] of Object.entries(expected)) {
      expect(
        small[key as keyof typeof small],
        `${key} must follow the reading size`,
      ).toBeCloseTo((before * 15) / 18, 1);
    }
  });

  // ⚠️ DELETED: "13 — the block-type select converts the current block".
  //
  // It drove MDXEditor's `BlockTypeSelect` combobox and asserted that
  // choosing Heading 1/2/3 or Quote wrote the right markdown prefix. That
  // control is gone with the formatting toolbar, and there is no equivalent
  // to point the test at: in raw markdown the author types `# `, so nothing
  // sits between the keystroke and the stored string for a test to verify.
  //
  // The coverage IS lost, not relocated. What it protected — that a block
  // conversion could not silently write the wrong heading level — was a
  // property of the WYSIWYG serializer, and that serializer no longer runs.

  /**
   * #Q2349. A page remounts when its params change, so the tree, the
   * inspector's tab and focus mode live in `FolioWorkspaceShell`, in the
   * `/folios` layout, and must outlive every step inside `/folios`: folio to
   * folio, `/folios` to a folio, and `/folios/new` to the folio it creates.
   *
   * The tree's DOM node carries a marker set from the test: React leaves an
   * attribute it does not manage alone, so the marker survives exactly as
   * long as the node does. Every step is a client-side navigation, because a
   * `page.goto` rebuilds the whole page and proves nothing about a remount.
   */
  test("15 - the tree, the inspector tab and focus mode outlive a folio switch", async () => {
    const keepA = `KeepA-${stamp}`.slice(0, 24);
    const keepB = `KeepB-${stamp}`.slice(0, 24);
    const urlA = await createFolio(keepA, body);
    const urlB = await createFolio(keepB, body);

    await page.goto(`/${projectSlug}/folios`);
    const tree = page.locator('[data-slot="folio-tree"]');
    await expect(tree).toBeVisible({ timeout: 15_000 });
    await tree.evaluate((el) => el.setAttribute("data-kept", "yes"));
    const kept = page.locator('[data-slot="folio-tree"][data-kept="yes"]');
    const urlOf = (url: string) => new RegExp(`${url}(\\?|$)`);

    // `/folios` to a folio: the empty state and the page are different
    // components in the same place, and the tree sits above both.
    await tree.getByText(keepA, { exact: true }).click();
    await page.waitForURL(urlOf(urlA), { timeout: 15_000 });
    await expect(inspector()).toBeVisible({ timeout: 15_000 });
    await expect(kept).toHaveCount(1);

    const historyTab = () =>
      inspector().getByRole("radio", { name: /history|historique/i });
    await historyTab().click();
    await expect(historyTab()).toHaveAttribute("aria-checked", "true");

    // Folio to folio: the page remounts, the tab does not reset to Outline.
    await tree.getByText(keepB, { exact: true }).click();
    await page.waitForURL(urlOf(urlB), { timeout: 15_000 });
    await expect(inspector()).toBeVisible({ timeout: 15_000 });
    await expect(historyTab()).toHaveAttribute("aria-checked", "true");
    await expect(kept).toHaveCount(1);

    // Focus mode survives the way back.
    await page.keyboard.press("ControlOrMeta+.");
    await expect(inspector()).toHaveCount(0);
    await expect(tree).toBeHidden();
    await page.goBack();
    await page.waitForURL(urlOf(urlA), { timeout: 15_000 });
    await expect(inspector()).toHaveCount(0);
    await expect(tree).toBeHidden();
    await expect(kept).toHaveCount(1);
    await page.keyboard.press("ControlOrMeta+.");
    await expect(inspector()).toBeVisible({ timeout: 15_000 });
    await expect(tree).toBeVisible();

    // A folio created from the tree opens its row in rename mode on the
    // other side of the navigation to it, which is what the retired
    // `pendingFolioTreeRenameAtom` used to carry across a remount.
    await page
      .getByRole("main")
      .getByRole("button", { name: /^new folio$/i })
      .first()
      .click();
    await page.getByRole("menuitem", { name: "New doc", exact: true }).click();
    // Not any `/folios/<n>`: folio A, still open, already matches that.
    await page.waitForURL(
      (url) => /\/folios\/\d+$/.test(url.pathname) && url.pathname !== urlA,
      { timeout: 20_000 },
    );
    await expect(tree.getByRole("textbox")).toBeVisible({ timeout: 10_000 });
    await expect(kept).toHaveCount(1);
    await tree.getByRole("textbox").press("Escape");
    await expect(tree.getByRole("textbox")).toHaveCount(0);

    // `/folios/new` to the folio its Save creates: two different pages.
    // History is `/folios`, A, then the new folio (B's entry was dropped
    // when the push replaced the forward stack).
    await page.goBack();
    await page.waitForURL(urlOf(urlA), { timeout: 15_000 });
    await page.goBack();
    await page.waitForURL(urlOf(`/${projectSlug}/folios`), {
      timeout: 15_000,
    });
    await expect(page.getByTestId("folio-root-prompt")).toBeVisible({
      timeout: 15_000,
    });
    // The root prompt's own button (#Q3655), not the tree header's icon
    // button. It opens the create page, where the tree's creates inline.
    await page.getByTestId("folio-root-new").click();
    await page.waitForURL(urlOf(`/${projectSlug}/folios/new`), {
      timeout: 15_000,
    });
    await expect(kept).toHaveCount(1);
    await fillMarkdownEditor(page, "Written in create mode");
    await page
      .locator('[data-slot="folio-menubar"]')
      .getByRole("button", { name: /^save$/i })
      .click();
    await page.waitForURL(new RegExp(`/${projectSlug}/folios/\\d+`), {
      timeout: 20_000,
    });
    await expect(page.getByText("Written in create mode").first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(kept).toHaveCount(1);
  });
});
