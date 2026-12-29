import { DialogProvider, Toaster } from "@alepha/ui";
import { I18n, MemberFeedHub, PublicUrl } from "@lore/core/web";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import { RememberI18n } from "../../../../services/RememberI18n.ts";
import FolioTree, { type FolioTreeProps } from "./FolioTree.tsx";

const DIR_A = "11111111-1111-4111-8111-111111111111";
const DIR_B = "22222222-2222-4222-8222-222222222222";

/**
 * Every action the tree calls, in order, so a case can assert what was SENT
 * and not only what was clicked. Reset per case by the `afterEach` below.
 */
const calls: Array<{ name: string; input: any }> = [];

/**
 * A case's own answer for one action, by name, in place of the generic
 * reply below. Reset per case with `calls`.
 */
const replies: Record<string, unknown> = {};

/**
 * `FolioTree` renders from the two atoms; the fallback query only runs while
 * both are empty, so seeding them keeps this spec off the network entirely.
 *
 * The reply carries `id` / `shortId` as well as the list shape, because a
 * create reads them back out: it opens the new row in rename mode and
 * navigates to it.
 */
class FakeLinkProvider extends LinkProvider {
  override client(): any {
    const action = (name: string) =>
      Object.assign(
        async (input: any) => {
          calls.push({ name, input });
          if (name in replies) return replies[name];
          return Object.assign([], {
            content: [],
            items: [],
            id: "55555555-5555-4555-8555-555555555555",
            shortId: 5,
          });
        },
        { can: () => true },
      );
    return new Proxy({} as Record<string, unknown>, {
      get: (target, prop: string) => target[prop] ?? action(prop),
    });
  }
}

/**
 * The same fake with every action's `can()` answering false, which is what a
 * Viewer's client looks like: `canWrite` is `folioApi.create.can()` and
 * nothing else.
 */
class ReadOnlyLinkProvider extends FakeLinkProvider {
  override client(): any {
    const client = super.client();
    return new Proxy(client, {
      get: (target, prop: string) =>
        Object.assign(target[prop], { can: () => false }),
    });
  }
}

class Routes {
  folio = $page({
    name: "projectFoliosFolio",
    path: "/:projectSlug/folios/:shortId",
    component: () => null,
  });
  folios = $page({
    name: "projectFolios",
    path: "/:projectSlug/folios",
    component: () => null,
  });
}

/**
 * The folio tree pane, and only what is LORE's about it.
 *
 * ⚠️ The rows, the indent geometry, the disclosure, the memo, the drag zones
 * and the rename input moved to `@alepha/ui`'s `TreeView` (epic #E40), and
 * their cases moved with them: click-to-open and click-to-close, the
 * `e.detail` double-click guard, the chevron and the row as separate
 * targets, the memoised row, the named transition list, the press transform
 * dropped while dragging, and the whole indent-guide spec (which was its own
 * file here). They are `src/tree/__tests__/` of `@alepha/ui` in alepha-dev/alepha, and
 * duplicating them here would mean two files going red for one bug and
 * neither of them owning it.
 *
 * What is left is what only Lore can break: the collapse atom surviving the
 * remount `FoliosLayout` causes, the per-project seed, the reveal effect
 * (feedback #2114), and Lore's own context menu reaching the shared rename.
 * Colour lives in `main.css` and is still guarded by
 * `test/folio-tree-theme-tokens.spec.ts`.
 */
describe("FolioTree", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await alepha?.stop();
    alepha = undefined;
    calls.length = 0;
    for (const name of Object.keys(replies)) delete replies[name];
  });

  const folioOf = (id: string, title: string, directoryId?: string) => ({
    id,
    shortId: Number(id.slice(0, 1)) || 1,
    projectId: 1,
    title,
    content: "",
    summary: "",
    directoryId,
    pinned: false,
    type: "text" as const,
    protected: false,
    createdBy: "00000000-0000-4000-8000-000000000001",
    createdAt: "2026-09-04T10:00:00.000Z",
    updatedAt: "2026-09-04T10:00:00.000Z",
  });

  /**
   * A fresh tree against the CURRENT alepha instance.
   *
   * Separate from `mount` so the remount case can build a second tree over
   * the same store, which is what the list-to-folio navigation does: the
   * component is torn down and rebuilt while the app around it, and its
   * atoms, live on.
   */
  const renderTree = (props: Partial<FolioTreeProps> = {}) =>
    render(treeUi(props));

  /**
   * The tree itself, for a case that renders it again with other props.
   */
  const treeUi = (props: Partial<FolioTreeProps> = {}) => (
    <AlephaContext.Provider value={alepha!}>
      <DialogProvider>
        <Toaster />
        <FolioTree
          projectId={1}
          projectSlug="alepha"
          width={260}
          onCollapse={() => {}}
          {...props}
        />
      </DialogProvider>
    </AlephaContext.Provider>
  );

  const mount = async (
    props: Partial<FolioTreeProps> = {},
    readOnly = false,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({
        provide: LinkProvider,
        use: readOnly ? ReadOnlyLinkProvider : FakeLinkProvider,
      })
      .with(AlephaReact)
      .with(PublicUrl)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(RememberI18n);
    // The shell injects it at boot in the app.
    alepha.inject(MemberFeedHub);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    alepha.store.set(projectDirectoriesAtom, [
      { id: DIR_A, shortId: 1, name: "Framework" },
      { id: DIR_B, shortId: 2, name: "Lore" },
    ]);
    alepha.store.set(userFoliosAtom, [
      folioOf("33333333-3333-4333-8333-333333333333", "Inside A", DIR_A),
      folioOf("44444444-4444-4444-8444-444444444444", "At the root"),
    ]);

    const view = renderTree(props);
    await screen.findByText("Framework");
    // ⚠️ Wait for the collapse SEED, which is an effect and always was: the
    // tree paints fully expanded for one frame and the seed then closes every
    // directory that does not have to be open. Asserting before it settles
    // reads the pre-seed tree and every case below looks like the directory
    // failed to collapse. It became visible when the state moved into
    // `folioTreeCollapsedAtom` (feedback #2100), because an atom write is not
    // wrapped by testing-library's `act` the way a `setState` in an effect is.
    //
    // With a folio open inside Framework the seed settles the OTHER way, on
    // purpose: that folio's ancestors are exactly what the seed keeps open.
    // Waiting for the row to disappear there would time out and report the
    // reveal as a failure to collapse.
    await waitFor(() =>
      props.currentFolioId
        ? expect(screen.getByText("Inside A")).not.toBeNull()
        : expect(screen.queryByText("Inside A")).toBeNull(),
    );
    return view;
  };

  /**
   * A click that leaves no state update in flight.
   *
   * ⚠️ `act` rather than a `waitFor` on the assertion, and the difference is
   * the whole point of these cases. Collapse state lives in
   * `folioTreeCollapsedAtom` (feedback #2100), and an atom write is not
   * wrapped by testing-library the way a `setState` is, so a bare `fireEvent`
   * leaves the re-render unflushed and the row still closed. `act` flushes
   * state and effects synchronously - and it does NOT flush a `setTimeout`,
   * so the 250ms defer these cases exist to catch would still fail them.
   * A `waitFor` would not: its default timeout is 1000ms, so it would happily
   * wait the timer out and report the bug as fixed.
   */
  const click = async (el: Element) => {
    // The ASYNC form: the atom notifies its subscribers in a microtask, so
    // the synchronous `act` flushes React but not the store. `await act`
    // drains both. It still does NOT advance timers, so the 250ms defer
    // these cases exist to catch would leave the row closed and fail them.
    await act(async () => {
      fireEvent.click(el);
    });
  };

  const rowFor = (name: string): HTMLElement => {
    const label = screen.getByText(name);
    const row = label.closest('[data-slot="tree-view-row"]');
    expect(row).not.toBeNull();
    return row as HTMLElement;
  };

  /**
   * What a browser sends for a double click: two clicks counted by `detail`,
   * then the `dblclick`.
   */
  const doubleClick = async (el: Element) => {
    await act(async () => {
      fireEvent.click(el, { detail: 1 });
      fireEvent.click(el, { detail: 2 });
      fireEvent.doubleClick(el, { detail: 2 });
    });
  };

  const renameInput = (container: HTMLElement) =>
    container.querySelector<HTMLInputElement>("[role=tree] input");

  it("renames a folio on a double click, once the first click opened it (#Q6486)", async () => {
    const view = await mount();
    const router = alepha!.inject(ReactRouter);

    await doubleClick(rowFor("At the root"));

    await waitFor(() => expect(renameInput(view.container)).not.toBeNull());
    const input = renameInput(view.container)!;
    await waitFor(() => expect(router.pathname).toBe("/alepha/folios/4"));
    expect(renameInput(view.container)).toBe(input);
    expect(document.activeElement).toBe(input);
    expect([input.selectionStart, input.selectionEnd]).toEqual([
      0,
      "At the root".length,
    ]);
  });

  it("renames a directory on a double click, and toggles it once", async () => {
    const view = await mount();

    await doubleClick(rowFor("Framework"));

    await waitFor(() =>
      expect(renameInput(view.container)?.value).toBe("Framework"),
    );
    expect(screen.getByText("Inside A")).toBeTruthy();
  });

  it("renames a protected folio on a double click, as its menu does", async () => {
    const view = await mount();
    await act(async () => {
      alepha!.store.set(userFoliosAtom, [
        {
          ...folioOf("44444444-4444-4444-8444-444444444444", "Locked"),
          protected: true,
        },
      ]);
    });

    await doubleClick(rowFor("Locked"));

    await waitFor(() =>
      expect(renameInput(view.container)?.value).toBe("Locked"),
    );
  });

  it("only opens on a double click for a reader who may not write", async () => {
    const view = await mount({}, true);

    await doubleClick(rowFor("Framework"));

    expect(screen.getByText("Inside A")).toBeTruthy();
    expect(renameInput(view.container)).toBeNull();
  });

  it("still opens the inline rename from the context menu", async () => {
    const view = await mount();

    await act(async () => {
      fireEvent.contextMenu(rowFor("Framework"));
    });

    const rename = await screen.findByText("Rename");
    await act(async () => {
      fireEvent.click(rename);
    });

    await waitFor(() =>
      expect(view.container.querySelector("[role=tree] input")).not.toBeNull(),
    );
    // And it is focused with its text selected, which is what the a11y fix
    // that removed `autoFocus` had to put back by hand.
    const input =
      view.container.querySelector<HTMLInputElement>("[role=tree] input")!;
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
  });

  /**
   * The Trash directory is gone (#Q3698): deleted folios are listed from the
   * Folio menu instead. A directory a person names "Trash" is an ordinary
   * one: sorted by name, renamed and deleted like any other.
   */
  describe("a directory named Trash", () => {
    const TRASH = "55555555-5555-4555-8555-555555555555";

    it("sorts by its name and offers Rename and Delete", async () => {
      const view = await mount();
      await act(async () => {
        alepha!.store.set(projectDirectoriesAtom, [
          { id: DIR_A, shortId: 1, name: "Framework" },
          { id: DIR_B, shortId: 2, name: "Lore" },
          { id: TRASH, shortId: 3, name: "Bin" },
        ]);
      });
      await screen.findByText("Bin");

      const rows = [
        ...view.container.querySelectorAll('[data-slot="tree-view-row"]'),
      ].map((row) => row.textContent ?? "");
      expect(rows[0]).toContain("Bin");
      expect(screen.queryByTestId("folio-trash-retention")).toBeNull();

      await act(async () => {
        fireEvent.contextMenu(rowFor("Bin"));
      });
      expect(await screen.findByText("Rename")).toBeTruthy();
      expect(screen.getByText("Delete")).toBeTruthy();
    });
  });

  /**
   * Feedback #P2134: the empty space under the last row is the largest
   * target in the pane, and it answered a right-click with the browser's own
   * menu.
   *
   * ⚠️ These prove the WIRING, in the same sense the note in `TreeView`'s
   * own rename spec means it: `fireEvent.contextMenu` reaches Base UI's
   * trigger and the portal's items are findable by text, but jsdom lays none
   * of it out, so nothing here says the two menus do not overlap on screen
   * or that the filler is where a pointer would land. The gesture over real
   * geometry is `folio-workspace.spec.ts`.
   */
  describe("the empty space below the rows", () => {
    const emptyArea = (view: { container: HTMLElement }): Element => {
      const area = view.container.querySelector(
        '[data-slot="folio-tree-root-area"]',
      );
      expect(area).not.toBeNull();
      return area!;
    };

    it("offers a folio at the ROOT, not under whatever was selected", async () => {
      // A folio inside Framework is open, so `selectedId` is set and the
      // directory is expanded: the state a menu that inherited a selection
      // would file the new folio into.
      const view = await mount({
        currentFolioId: "33333333-3333-4333-8333-333333333333",
      });

      await act(async () => {
        fireEvent.contextMenu(emptyArea(view));
      });
      await act(async () => {
        fireEvent.click(await screen.findByText("New doc"));
      });

      await waitFor(() =>
        expect(calls.find((c) => c.name === "create")).toBeTruthy(),
      );
      // ⚠️ The assertion is on what was SENT. An omitted `directoryId` is
      // the project root - see `FolioTreeRootContextMenu`'s doc - and the
      // open folio's own directory is what it must not be.
      expect(
        calls.find((c) => c.name === "create")!.input.body.directoryId,
      ).toBeUndefined();
    });

    it("offers a directory at the root the same way", async () => {
      const view = await mount({
        currentFolioId: "33333333-3333-4333-8333-333333333333",
      });

      await act(async () => {
        fireEvent.contextMenu(emptyArea(view));
      });
      await act(async () => {
        fireEvent.click(await screen.findByText("New directory"));
      });

      await waitFor(() =>
        expect(calls.find((c) => c.name === "createDirectory")).toBeTruthy(),
      );
      expect(
        calls.find((c) => c.name === "createDirectory")!.input.body.parentId,
      ).toBeUndefined();
    });

    it("holds the header's verbs, and none that need a row", async () => {
      const view = await mount();

      await act(async () => {
        fireEvent.contextMenu(emptyArea(view));
      });

      // New doc, New table, New calendar, in that order (#Q3717).
      expect(await screen.findByText("New doc")).toBeTruthy();
      expect(
        [...document.querySelectorAll("[role=menuitem]")]
          .map((item) => item.textContent)
          .filter((text) => text?.startsWith("New ")),
      ).toEqual(["New doc", "New table", "New calendar", "New directory"]);
      expect(screen.getByText("New directory")).toBeTruthy();
      expect(screen.getByText("Upload files")).toBeTruthy();
      expect(screen.getByText("Refresh the tree")).toBeTruthy();
      // Open, rename and delete are all questions about a row, and there is
      // no row here.
      expect(screen.queryByText("Rename")).toBeNull();
      expect(screen.queryByText("Delete")).toBeNull();
    });

    it("leaves a right-click on a ROW to the row's own menu", async () => {
      // Asserted on a FOLIO row, which is the only row whose menu offers no
      // create at all. On a directory both menus carry the same two verbs,
      // so opening both would look exactly like opening the right one.
      //
      // ⚠️ And it does NOT prove the sibling filler was necessary: rebuilt
      // as a wrapper around the whole tree, with the rows inside the
      // trigger, this case still passes - jsdom shows one menu either way.
      // The filler is a structural argument, not one this file can make.
      const view = await mount();
      expect(
        view.container.querySelector('[data-slot="folio-tree-root-area"]'),
      ).not.toBeNull();

      await act(async () => {
        fireEvent.contextMenu(rowFor("At the root"));
      });

      expect(await screen.findByText("Rename")).toBeTruthy();
      expect(screen.queryByText("New directory")).toBeNull();
      expect(screen.queryByText("New doc")).toBeNull();
    });

    it("is not there at all for a reader who may not write", async () => {
      // The rule the header's create buttons already follow: every door to a
      // write asks the same permission, and a menu whose items all answer
      // 403 is worse than the browser's own.
      const view = await mount({}, true);

      expect(
        view.container.querySelector('[data-slot="folio-tree-root-area"]'),
      ).toBeNull();
    });
  });

  /**
   * ⚠️ Feedback #14, returning as #2100 through a door its guard could not
   * see.
   *
   * `FoliosLayout` renders `{name === "projectFolios" ? <FolioWorkspace
   * empty /> : <NestedView />}` - two different component types in the same
   * position - so walking from the folio list to a folio UNMOUNTS the tree
   * and mounts a new one. The old `initializedRef` survived re-renders but
   * not that, so the one-time collapse seed ran again and closed every
   * directory except the opened folio's own ancestors.
   *
   * Simulated here by unmounting and re-mounting rather than by driving the
   * router: the remount IS the mechanism, and reproducing it directly is what
   * makes this case fail against the old code. The original #14 reasoning
   * never covered this path at all.
   */
  it("keeps what the reader opened across the list-to-folio remount", async () => {
    const view = await mount();

    // The reader opens a directory on /folios.
    await click(rowFor("Framework"));
    expect(screen.getByText("Inside A")).not.toBeNull();

    // ...and clicks a folio, which swaps the layout's branch.
    view.unmount();
    const again = renderTree();
    await again.findByText("Framework");

    // Still open. Before the state moved to `folioTreeCollapsedAtom` the
    // fresh mount re-seeded and closed it under them.
    expect(again.getByText("Inside A")).not.toBeNull();
  });

  it("still seeds a genuinely first visit, so the tree does not open fully expanded", async () => {
    // `mount` itself asserts this: it waits for "Inside A" to disappear
    // before returning, which only happens because the seed runs. Restated
    // here so the property is not only an implicit precondition of the
    // others - a seed that stopped running would make every case above pass
    // for the wrong reason.
    const view = await mount();
    expect(view.queryByText("Inside A")).toBeNull();
    expect(view.getByText("Framework")).not.toBeNull();
  });
  /*
    Feedback #2114: "we can't close directory when we select a folio inside
    it. I want to be able to close directory, even if I'm selected folio
    inside."

    The reveal effect had `collapsed` in its dependency list, which turned it
    from a RESPONSE TO A NAVIGATION into an INVARIANT - "a selected folio's
    ancestors may never be collapsed". Collapsing the row wrote `collapsed`,
    which re-ran the effect, which deleted the id again, so the row sprang
    back open on every click for as long as that folio stayed selected. An
    invariant cannot be overridden by the person using it, which is the bug.
  */
  /**
   * The header (#Q5963): hide, filter, one New. No title (#Q3656); the tree
   * keeps its accessible name.
   */
  it("holds hide, the filter and one New menu", async () => {
    await mount();

    const strip = screen.getByLabelText("Collapse the tree").parentElement!;
    expect(
      [...strip.querySelectorAll("button, input")].map((el) =>
        el.getAttribute("aria-label"),
      ),
    ).toEqual(["Collapse the tree", "Filter", "New"]);
    expect(screen.getByRole("tree", { name: "Folios" })).not.toBeNull();

    await click(screen.getByLabelText("New"));
    await screen.findByRole("menuitem", { name: "Text" });
    expect(
      screen.getAllByRole("menuitem").map((item) => item.textContent),
    ).toEqual([
      "Text",
      "Table",
      "Calendar",
      "Upload files",
      "Import CSV…",
      "Directory",
    ]);
  });

  it("leads with the graph, selected on /folios itself", async () => {
    await mount({ atHome: true });
    const graph = screen.getByRole("link", { name: "Graph" });
    expect(graph.getAttribute("href")).toBe("/alepha/folios");
    expect(graph.getAttribute("aria-current")).toBe("page");
  });

  describe("the filter", () => {
    const type = async (value: string) => {
      await act(async () => {
        fireEvent.change(screen.getByLabelText("Filter"), {
          target: { value },
        });
      });
    };

    it("keeps what matches under its directory, and gives the tree back", async () => {
      await mount();

      await type("inside");
      expect(screen.getByText("Inside A")).not.toBeNull();
      expect(screen.getByText("Framework")).not.toBeNull();
      expect(screen.queryByText("Lore")).toBeNull();
      expect(screen.queryByText("At the root")).toBeNull();

      await type("");
      expect(screen.queryByText("Inside A")).toBeNull();
      expect(screen.getByText("At the root")).not.toBeNull();
    });

    it("keeps all a matching directory holds", async () => {
      await mount();
      await type("FRAMEW");
      expect(screen.getByText("Inside A")).not.toBeNull();
    });

    it("says so when nothing matches", async () => {
      await mount();
      await type("nothing like it");
      expect(screen.getByText("No folio matches.")).not.toBeNull();
    });

    it("clears for what is created, which it would hide", async () => {
      await mount();
      await type("inside");
      await click(screen.getByLabelText("New"));
      await click(await screen.findByRole("menuitem", { name: "Text" }));
      expect((screen.getByLabelText("Filter") as HTMLInputElement).value).toBe(
        "",
      );
    });
  });

  describe("copying a path", () => {
    const copyFrom = async (name: string): Promise<string> => {
      const written: string[] = [];
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (text: string) => void written.push(text) },
      });
      await act(async () => {
        fireEvent.contextMenu(rowFor(name));
      });
      await click(await screen.findByText("Copy the path for an agent"));
      return written[0];
    };

    it("copies a directory's", async () => {
      await mount();
      expect(await copyFrom("Framework")).toBe("alepha/Framework");
    });

    it("copies a folio's, with its number", async () => {
      await mount({ currentFolioId: "33333333-3333-4333-8333-333333333333" });
      expect(await copyFrom("Inside A")).toBe(
        "alepha/Framework/Inside A (#F3)",
      );
    });
  });

  /**
   * Shift-click selects a range, and dragging a row of it moves the whole
   * range into the drop directory (#Q3654).
   */
  describe("a shift-selected range", () => {
    const AT_ROOT = "44444444-4444-4444-8444-444444444444";

    /**
     * jsdom has no `DragEvent` and lays nothing out: a `MouseEvent` named
     * like the drag event carries `clientY`, and the row gets a 20px rect,
     * so the middle of a directory row is its "inside" zone.
     */
    const drag = (
      row: HTMLElement,
      type: "dragstart" | "dragover" | "drop",
    ): void => {
      row.getBoundingClientRect = () => ({ top: 0, height: 20 }) as DOMRect;
      const event = new MouseEvent(type, {
        clientY: 10,
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "dataTransfer", {
        value: {
          types: [],
          dropEffect: "",
          effectAllowed: "",
          setData: () => {},
        },
      });
      fireEvent(row, event);
    };

    const shiftClick = async (el: Element) => {
      await act(async () => {
        fireEvent.click(el, { shiftKey: true });
      });
    };

    it("selects every visible row between the anchor and the shift-clicked one", async () => {
      await mount();
      // A plain click opens the folio and anchors the range there.
      await click(rowFor("At the root"));
      await shiftClick(rowFor("Lore"));

      expect(rowFor("Lore").getAttribute("aria-selected")).toBe("true");
      expect(rowFor("At the root").getAttribute("aria-selected")).toBe("true");
      expect(rowFor("Framework").getAttribute("aria-selected")).toBeNull();
      expect(
        screen.getByRole("tree").getAttribute("aria-multiselectable"),
      ).toBe("true");
      // Shift opens nothing: no navigation, no toggle.
      expect(calls.filter((c) => c.name === "update")).toEqual([]);
    });

    it("moves the whole range into the directory a row of it is dropped on, in one request (#Q3697)", async () => {
      await mount();
      replies.moveFolioItems = {
        folios: [{ id: AT_ROOT, title: "At the root", directoryId: DIR_A }],
        directories: [{ id: DIR_B, name: "Lore", parentId: DIR_A }],
      };
      await click(rowFor("At the root"));
      await shiftClick(rowFor("Lore"));

      // One step at a time: the drop reads the marker the drag-over set.
      await act(async () => drag(rowFor("At the root"), "dragstart"));
      await act(async () => drag(rowFor("Framework"), "dragover"));
      await act(async () => drag(rowFor("Framework"), "drop"));

      await waitFor(() =>
        expect(calls.filter((c) => c.name === "moveFolioItems")).toHaveLength(
          1,
        ),
      );
      const move = calls.find((c) => c.name === "moveFolioItems");
      expect(move!.input.body).toMatchObject({
        folioIds: [AT_ROOT],
        directoryIds: [DIR_B],
        parentId: DIR_A,
      });
      // No per-row write any more.
      expect(
        calls.filter((c) => c.name === "moveDirectory" || c.name === "update"),
      ).toEqual([]);
    });

    it("refuses the whole range when a directory would land inside itself", async () => {
      await mount();
      await click(rowFor("At the root"));
      await shiftClick(rowFor("Lore"));

      // One step at a time: the drop reads the marker the drag-over set.
      await act(async () => drag(rowFor("At the root"), "dragstart"));
      await act(async () => drag(rowFor("Lore"), "dragover"));
      await act(async () => drag(rowFor("Lore"), "drop"));

      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(
        calls.filter(
          (c) =>
            c.name === "moveDirectory" ||
            c.name === "update" ||
            c.name === "moveFolioItems",
        ),
      ).toEqual([]);
    });
  });

  /**
   * The tree reads itself again when a folio changes (#Q5959); the item is
   * for a reader who doubts it. The tree is one request, so it refreshes the
   * whole tree from either menu.
   */
  describe("Refresh in the context menus", () => {
    const AGENT_FOLIO = "66666666-6666-4666-8666-666666666666";

    const serveAgentFolio = () => {
      replies.tree = [
        folioOf("33333333-3333-4333-8333-333333333333", "Inside A", DIR_A),
        folioOf("44444444-4444-4444-8444-444444444444", "At the root"),
        folioOf(AGENT_FOLIO, "Filed by an agent"),
      ];
      replies.listAllDirectories = [
        { id: DIR_A, shortId: 1, name: "Framework" },
        { id: DIR_B, shortId: 2, name: "Lore" },
      ];
    };

    it("refetches the tree from a directory's menu", async () => {
      await mount();
      serveAgentFolio();

      await act(async () => {
        fireEvent.contextMenu(rowFor("Framework"));
      });
      await act(async () => {
        fireEvent.click(await screen.findByText("Refresh the tree"));
      });

      await screen.findByText("Filed by an agent");
      expect(calls.map((c) => c.name)).toEqual(
        expect.arrayContaining(["tree", "listAllDirectories"]),
      );
    });

    it("refetches the tree from the empty space's menu", async () => {
      const view = await mount();
      serveAgentFolio();

      await act(async () => {
        fireEvent.contextMenu(
          view.container.querySelector('[data-slot="folio-tree-root-area"]')!,
        );
      });
      await act(async () => {
        fireEvent.click(await screen.findByText("Refresh the tree"));
      });

      await screen.findByText("Filed by an agent");
    });

    it("is offered on a directory to a reader who may not write", async () => {
      // A read: it sits above the write line.
      await mount({}, true);

      await act(async () => {
        fireEvent.contextMenu(rowFor("Framework"));
      });

      expect(await screen.findByText("Refresh the tree")).toBeTruthy();
      expect(screen.queryByText("Rename")).toBeNull();
    });

    it("is not offered on a folio row", async () => {
      await mount();

      await act(async () => {
        fireEvent.contextMenu(rowFor("At the root"));
      });

      expect(await screen.findByText("Rename")).toBeTruthy();
      expect(screen.queryByText("Refresh the tree")).toBeNull();
    });

    it("is disabled while a refresh is in flight", async () => {
      await mount();
      // Never settles, so the first refresh stays in flight.
      replies.tree = new Promise(() => {});

      await act(async () => {
        fireEvent.contextMenu(rowFor("Framework"));
      });
      await click(await screen.findByText("Refresh the tree"));
      await waitFor(() =>
        expect(screen.queryByText("Refresh the tree")).toBeNull(),
      );
      await act(async () => {
        fireEvent.contextMenu(rowFor("Framework"));
      });

      const item = (await screen.findByText("Refresh the tree")).closest(
        '[role="menuitem"]',
      );
      expect(item).not.toBeNull();
      // Base UI marks a disabled item with `data-disabled`, which is what
      // `ContextMenuItem`'s styles key on.
      expect(item!.hasAttribute("data-disabled")).toBe(true);
    });
  });

  describe("the directory holding the open folio", () => {
    const INSIDE_A = "33333333-3333-4333-8333-333333333333";
    const AT_ROOT = "44444444-4444-4444-8444-444444444444";

    it("opens on entry, because the folio inside it is selected", async () => {
      // `mount` waits for exactly this, so the case is a restatement rather
      // than a new assertion - kept so the property is not only an implicit
      // precondition of the three below it.
      await mount({ currentFolioId: INSIDE_A });

      expect(screen.getByText("Inside A")).not.toBeNull();
    });

    it("stays closed once the reader closes it", async () => {
      await mount({ currentFolioId: INSIDE_A });

      await click(rowFor("Framework"));

      // Against the old effect this row is back a tick later, every time.
      expect(screen.queryByText("Inside A")).toBeNull();
    });

    it("does not spring back open on a second attempt either", async () => {
      await mount({ currentFolioId: INSIDE_A });

      await click(rowFor("Framework"));
      await click(rowFor("Framework"));
      await click(rowFor("Framework"));

      expect(screen.queryByText("Inside A")).toBeNull();
    });

    /**
     * ⚠️ The half the fix must NOT take with it. Navigating to another folio
     * is a change of target, so its path is revealed even though the reader
     * had closed that directory while looking at something else.
     */
    it("is revealed again by navigating away and back", async () => {
      const view = await mount({ currentFolioId: INSIDE_A });

      await click(rowFor("Framework"));
      expect(screen.queryByText("Inside A")).toBeNull();

      // To a root-level folio: nothing to reveal, and nothing re-opened.
      view.rerender(
        <AlephaContext.Provider value={alepha!}>
          <DialogProvider>
            <FolioTree
              projectId={1}
              projectSlug="alepha"
              width={260}
              onCollapse={() => {}}
              currentFolioId={AT_ROOT}
            />
          </DialogProvider>
        </AlephaContext.Provider>,
      );
      await waitFor(() => expect(screen.queryByText("Inside A")).toBeNull());

      // ...and back to the one inside the directory.
      await act(async () => {
        view.rerender(
          <AlephaContext.Provider value={alepha!}>
            <DialogProvider>
              <FolioTree
                projectId={1}
                projectSlug="alepha"
                width={260}
                onCollapse={() => {}}
                currentFolioId={INSIDE_A}
              />
            </DialogProvider>
          </AlephaContext.Provider>,
        );
      });

      expect(screen.getByText("Inside A")).not.toBeNull();
    });

    /**
     * ⚠️ The secondary path the fix had to close too: `expandDirIds` is a
     * memo over `nodeById`, which takes a new identity whenever the folio or
     * directory lists change. Before the signature was compared by VALUE, a
     * rename re-fired the reveal and re-opened a directory the reader had
     * just closed.
     */
    it("stays closed when a folio elsewhere is renamed", async () => {
      await mount({ currentFolioId: INSIDE_A });

      await click(rowFor("Framework"));
      expect(screen.queryByText("Inside A")).toBeNull();

      await act(async () => {
        alepha!.store.set(userFoliosAtom, [
          folioOf(INSIDE_A, "Inside A", DIR_A),
          folioOf(AT_ROOT, "Renamed at the root"),
        ]);
      });

      expect(screen.queryByText("Inside A")).toBeNull();
      expect(screen.getByText("Renamed at the root")).not.toBeNull();
    });
  });
  /**
   * Encrypting from the tree (#Q2114). The reader decides a folio should be
   * secret while looking at the list, and the flow used to mean opening it
   * and finding Encrypt in the editor's Folio menu.
   *
   * ⚠️ These prove the WIRING, in the same sense the note above means it:
   * `fireEvent.contextMenu` reaches Base UI's trigger and the portal's items
   * are findable by text, but jsdom lays none of it out.
   */
  describe("encrypting from the row menu", () => {
    const INSIDE_A = "33333333-3333-4333-8333-333333333333";
    const AT_ROOT = "44444444-4444-4444-8444-444444444444";

    const openMenu = async (title: string) => {
      await act(async () => {
        fireEvent.contextMenu(rowFor(title));
      });
    };

    it("is offered on an unprotected folio", async () => {
      await mount();
      await openMenu("At the root");

      expect(await screen.findByText("Encrypt")).not.toBeNull();
    });

    it("is not offered on a directory", async () => {
      await mount();
      await openMenu("Framework");

      await screen.findByText("Rename");
      expect(screen.queryByText("Encrypt")).toBeNull();
    });

    /**
     * A protected row already shows the lock, and its reverse - removing
     * protection - is the item that stays absent for the reason in
     * `FolioTreeContextMenu`'s doc: the tree holds only ciphertext, and
     * sending it back as plaintext corrupts the folio rather than
     * declassifying it.
     */
    it("is not offered on a folio that is already protected", async () => {
      alepha = Alepha.create()
        .with(AlephaLogger)
        .with(AlephaDateTime)
        .with({ provide: LinkProvider, use: FakeLinkProvider })
        .with(AlephaReact)
        .with(PublicUrl)
        .with(AlephaReactI18n)
        .with(AlephaReactRouter);
      alepha.inject(Routes);
      alepha.inject(I18n);
      alepha.inject(RememberI18n);
      // The shell injects it at boot in the app.
      alepha.inject(MemberFeedHub);
      await alepha.start();
      await alepha.inject(I18nProvider).setLang("en");
      alepha.store.set(projectDirectoriesAtom, []);
      alepha.store.set(userFoliosAtom, [
        { ...folioOf(AT_ROOT, "Already secret"), protected: true },
      ]);
      renderTree();
      await screen.findByText("Already secret");

      await openMenu("Already secret");

      await screen.findByText("Rename");
      expect(screen.queryByText("Encrypt")).toBeNull();
      // Its matching item instead (#Q3423): Unlock, which opens the folio.
      expect(screen.getByText("Unlock")).not.toBeNull();
    });

    /**
     * ⚠️ **The one that is about data safety rather than tidiness.**
     *
     * `useFolioActions` keeps `isProtected` as local state, seeded once and
     * moved only by its own encrypt calls. A tree-side encrypt does not go
     * through it, so an editor holding that folio would go on believing it
     * unprotected and its next `save()` would send `protected: false` with
     * the plaintext draft - the shape the server accepts as a deliberate
     * removal. The folio would be declassified seconds after being
     * encrypted, with its revision history already purged.
     *
     * So the open folio's row runs the editor's own encrypt, which the
     * document publishes, and the tree neither opens its dialog nor writes.
     */
    it("runs the editor's own encrypt for the folio open in the editor", async () => {
      let started = 0;
      await mount({
        currentFolioId: INSIDE_A,
        onEncryptCurrentFolio: () => {
          started += 1;
        },
      });
      await openMenu("Inside A");

      await act(async () => {
        fireEvent.click(await screen.findByText("Encrypt"));
      });

      expect(started).toBe(1);
      expect(screen.queryByText("Encrypt this folio")).toBeNull();
      expect(calls.filter((call) => call.name === "update")).toHaveLength(0);
    });

    /**
     * The rows are memoised and the document publishes its encrypt from an
     * effect, so on a folio just opened the action arrives after its row is
     * drawn, and nothing about the row changes.
     */
    it("offers it once the editor answers, with the row already drawn", async () => {
      let started = 0;
      const view = await mount({ currentFolioId: INSIDE_A });
      view.rerender(
        treeUi({
          currentFolioId: INSIDE_A,
          onEncryptCurrentFolio: () => {
            started += 1;
          },
        }),
      );
      await openMenu("Inside A");
      await act(async () => {
        fireEvent.click(await screen.findByText("Encrypt"));
      });
      expect(started).toBe(1);
    });

    /**
     * Opened by something else than its row (a link, the browser's Back), a
     * folio already selected in a range keeps its row as it was drawn.
     */
    it("never runs the tree's own encrypt on a folio opened from elsewhere", async () => {
      let started = 0;
      const onEncryptCurrentFolio = () => {
        started += 1;
      };
      const view = await mount({
        currentFolioId: INSIDE_A,
        onEncryptCurrentFolio,
      });
      await act(async () => {
        rowFor("At the root").focus();
        fireEvent.click(rowFor("At the root"), { shiftKey: true });
      });
      view.rerender(treeUi({ currentFolioId: AT_ROOT, onEncryptCurrentFolio }));
      await openMenu("At the root");
      await act(async () => {
        fireEvent.click(await screen.findByText("Encrypt"));
      });
      expect(started).toBe(1);
      expect(screen.queryByText("Encrypt this folio")).toBeNull();
    });

    it("is withheld for the folio open in the editor while no editor answers", async () => {
      await mount({ currentFolioId: INSIDE_A });
      await openMenu("Inside A");

      await screen.findByText("Rename");
      expect(screen.queryByText("Encrypt")).toBeNull();

      // And still offered for every other folio in the same tree, so this is
      // the open one being excluded rather than the item being gone.
      await act(async () => {
        fireEvent.keyDown(document.body, { key: "Escape" });
      });
      await openMenu("At the root");
      expect(await screen.findByText("Encrypt")).not.toBeNull();
    });

    it("opens the passphrase dialog, with its confirm field", async () => {
      await mount();
      await openMenu("At the root");

      await act(async () => {
        fireEvent.click(await screen.findByText("Encrypt"));
      });

      // The editor's own dialog, so the strings come with it - including the
      // warning that there is no recovery, which this flow must not restate
      // in its own words.
      await screen.findByText("Encrypt this folio");
      // `requireConfirm`, which is what tells the set-a-passphrase shape
      // apart from the unlock one.
      await waitFor(() =>
        expect(document.querySelectorAll('input[type="password"]').length).toBe(
          2,
        ),
      );
    });

    it("is not offered at all to a reader who cannot write", async () => {
      await mount({}, true);
      await openMenu("At the root");

      // Every write item goes, not only this one: a menu of affordances that
      // all fail is worse than a short menu.
      expect(screen.queryByText("Encrypt")).toBeNull();
      expect(screen.queryByText("Rename")).toBeNull();
    });
  });

  describe("OS file drops (#Q5586)", () => {
    const dispatchFileEvent = (
      target: Element,
      type: "dragover" | "drop",
      files: File[],
    ) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true });
      const dataTransfer = {
        types: ["Files"],
        dropEffect: "",
        files,
      };
      Object.defineProperty(event, "dataTransfer", { value: dataTransfer });
      fireEvent(target, event);
      return dataTransfer;
    };

    it("creates a text folio in the target directory when a .txt file is dropped on a directory row", async () => {
      await mount();
      const file = new File(["Hello from notes"], "meeting-notes.txt", {
        type: "text/plain",
      });

      const over = dispatchFileEvent(rowFor("Framework"), "dragover", [file]);
      expect(over.dropEffect).toBe("copy");
      expect(rowFor("Framework").hasAttribute("data-drop-block")).toBe(true);

      await act(async () => {
        dispatchFileEvent(rowFor("Framework"), "drop", [file]);
      });

      await waitFor(() => {
        const createCall = calls.find((c) => c.name === "create");
        expect(createCall).toBeDefined();
        expect(createCall?.input).toEqual({
          body: {
            projectId: 1,
            title: "meeting-notes",
            content: "Hello from notes",
            directoryId: DIR_A,
          },
        });
      });
      expect(rowFor("Framework").hasAttribute("data-drop-block")).toBe(false);
    });

    it("creates text folios when .md and .markdown files are dropped on a directory row", async () => {
      await mount();
      const md = new File(["# Architecture"], "architecture.md", {
        type: "text/markdown",
      });
      const markdown = new File(["## Spec"], "design-spec.markdown", {
        type: "text/markdown",
      });

      await act(async () => {
        dispatchFileEvent(rowFor("Lore"), "drop", [md, markdown]);
      });

      await waitFor(() => {
        const creates = calls.filter((c) => c.name === "create");
        expect(creates).toHaveLength(2);
        expect(creates[0]?.input).toEqual({
          body: {
            projectId: 1,
            title: "architecture",
            content: "# Architecture",
            directoryId: DIR_B,
          },
        });
        expect(creates[1]?.input).toEqual({
          body: {
            projectId: 1,
            title: "design-spec",
            content: "## Spec",
            directoryId: DIR_B,
          },
        });
      });
    });

    it("opens the CSV import dialog targeting the directory when a .csv file is dropped", async () => {
      await mount();
      const csv = new File(["Name,Value\nAlpha,1"], "budget.csv", {
        type: "text/csv",
      });

      await act(async () => {
        dispatchFileEvent(rowFor("Framework"), "drop", [csv]);
      });

      expect(await screen.findByText("Import a CSV as a table")).not.toBeNull();
      expect(calls.filter((c) => c.name === "create")).toHaveLength(0);
    });

    it("files any other kind of file as a folio of its own, in the directory it is dropped on", async () => {
      const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
        Response.json({ id: "66666666-6666-4666-8666-666666666666" }),
      );
      vi.stubGlobal("fetch", fetch);
      await mount();

      await act(async () => {
        dispatchFileEvent(rowFor("Framework"), "drop", [
          new File(["%PDF"], "manual.pdf", { type: "application/pdf" }),
          new File(['{"a":1}'], "config.json", { type: "text/plain" }),
        ]);
      });

      await waitFor(() => {
        expect(
          calls.filter((c) => c.name === "create").map((c) => c.input.body),
        ).toEqual([
          {
            projectId: 1,
            title: "manual.pdf",
            type: "file",
            fileId: "66666666-6666-4666-8666-666666666666",
            directoryId: DIR_A,
          },
          {
            projectId: 1,
            title: "config.json",
            type: "file",
            fileId: "66666666-6666-4666-8666-666666666666",
            directoryId: DIR_A,
          },
        ]);
      });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(fetch.mock.calls[0]![0]).toBe("/api/files?bucket=archive-blobs");
    });

    it("says why a file is refused, and files nothing", async () => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await mount();
      const file = new File(["x"], "codes.docx");
      Object.defineProperty(file, "size", { value: 14 * 1024 * 1024 });

      await act(async () => {
        dispatchFileEvent(rowFor("Framework"), "drop", [file]);
      });

      expect(
        await screen.findByText(
          "codes.docx is 14.0 MB; files are limited to 10 MB",
        ),
      ).toBeTruthy();
      expect(fetch).not.toHaveBeenCalled();
      expect(calls.filter((c) => c.name === "create")).toHaveLength(0);
    });

    it("offers a file neither Duplicate, Pin nor Encrypt, and draws it by its kind", async () => {
      await mount();
      act(() => {
        alepha!.store.set(userFoliosAtom, [
          {
            ...folioOf("77777777-7777-4777-8777-777777777777", "shot.png"),
            type: "file" as const,
            file: {
              id: "66666666-6666-4666-8666-666666666666",
              name: "shot.png",
              mimeType: "image/png",
              size: 1,
            },
          },
        ]);
      });
      const row = (await screen.findByText("shot.png")).closest(
        '[data-slot="tree-view-row"]',
      )!;
      expect(row.querySelector('[data-kind="image"]')).toBeTruthy();

      await act(async () => {
        fireEvent.contextMenu(row);
      });

      expect(await screen.findByText("Rename")).toBeTruthy();
      expect(screen.queryByText("Duplicate")).toBeNull();
      expect(screen.queryByText("Pin")).toBeNull();
      expect(screen.queryByText("Encrypt")).toBeNull();
    });

    it("refuses drops for read-only viewers", async () => {
      await mount({}, true);
      const file = new File(["secret"], "notes.md", {
        type: "text/markdown",
      });

      await act(async () => {
        dispatchFileEvent(rowFor("Framework"), "drop", [file]);
      });

      expect(calls.filter((c) => c.name === "create")).toHaveLength(0);
    });
  });
});
