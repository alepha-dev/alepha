import { inboxUnreadAtom } from "@alepha/ui/shell";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { userDockAtom } from "../../atoms/userDockAtom.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { I18n } from "../../services/I18n.ts";
import ProjectRail from "./ProjectRail.tsx";
import { DOCK_UNREAD_KEY } from "./useDockUnread.ts";

/**
 * The dock actions the reorder specs answer, and what they were sent.
 */
const dockApi = {
  saved: [] as number[][],
  fail: false,
  reorderDock: async (input: { body: { projectIds: number[] } }) => {
    dockApi.saved.push(input.body.projectIds);
    if (dockApi.fail) throw new Error("refused");
    return { projectIds: input.body.projectIds };
  },
  dock: [] as number[],
  pinProject: async (input: { params: { projectId: number } }) => {
    dockApi.dock = [...dockApi.dock, input.params.projectId];
    return { projectIds: dockApi.dock };
  },
  unpinProject: async (input: { params: { projectId: number } }) => {
    dockApi.dock = dockApi.dock.filter((it) => it !== input.params.projectId);
    return { projectIds: dockApi.dock };
  },
};

/**
 * The inbox's per-scope counts the dock reads (#Q3981), and every call made.
 */
const inboxApi = {
  unread: {} as Record<string, number>,
  calls: [] as string[][],
  marked: [] as Array<string | undefined>,
  markAllInboxRead: async (input: { query: { scope?: string } }) => {
    inboxApi.marked.push(input.query.scope);
    if (input.query.scope) delete inboxApi.unread[input.query.scope];
    return { updated: 1 };
  },
  countInbox: async () => ({
    unread: Object.values(inboxApi.unread).reduce((a, b) => a + b, 0),
  }),
  countInboxScopes: async (input: { body: { scopes: string[] } }) => {
    inboxApi.calls.push(input.body.scopes);
    return {
      counts: input.body.scopes.map((scope) => ({
        scope,
        unread: inboxApi.unread[scope] ?? 0,
      })),
    };
  },
};

/**
 * The permissions the session's registry grants: `project:create` unless a
 * spec plays a reader without it (#Q4776).
 */
const granted = { permissions: new Set(["project:create"]) };

class FakeLinkProvider extends LinkProvider {
  override can(permission: string): boolean {
    return granted.permissions.has(permission);
  }

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      countInboxScopes: inboxApi.countInboxScopes,
      markAllInboxRead: inboxApi.markAllInboxRead,
      countInbox: inboxApi.countInbox,
      reorderDock: dockApi.reorderDock,
      pinProject: dockApi.pinProject,
      unpinProject: dockApi.unpinProject,
    });
  }
}

class Routes {
  home = $page({ name: "home", path: "/", component: () => null });
  project = $page({
    name: "project",
    path: "/:projectSlug",
    component: () => null,
  });
  projectCreate = $page({
    name: "projectCreate",
    path: "/new-project",
    component: () => null,
  });
}

const row = (
  id: number,
  title: string,
  updatedAt: string,
  archivedAt?: string,
) => ({
  ...projectFixture({ id, title, slug: title.toLowerCase() }),
  updatedAt: `${updatedAt}T00:00:00.000Z`,
  areaCount: 0,
  openQuestCount: 0,
  owner: true,
  lastActivityAt: "2026-01-01T00:00:00.000Z",
  archivedAt: archivedAt ? `${archivedAt}T00:00:00.000Z` : undefined,
});

/**
 * The dock (#Q3366, #E139 #Q3437): the pinned projects in dock order, a faded
 * temporary slot for an unpinned current project, and Home, New project and
 * All projects fixed at the ends.
 */
describe("ProjectRail", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    granted.permissions = new Set(["project:create"]);
    dockApi.saved = [];
    dockApi.fail = false;
    inboxApi.unread = {};
    inboxApi.calls = [];
    inboxApi.marked = [];
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    projects: ReturnType<typeof row>[],
    currentId: number,
    dock: number[] = projects.map((it) => it.id),
    canCreate = true,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    alepha.store.set(
      currentProjectAtom,
      projects.find((it) => it.id === currentId),
    );
    alepha.store.set(userProjectsAtom, {
      projects,
      totalCount: projects.length,
      ownedCount: projects.length,
      maxProjects: 50,
      canCreate,
    });
    alepha.store.set(userDockAtom, dock);
    dockApi.dock = dock;

    render(
      <AlephaContext.Provider value={alepha}>
        <ProjectRail />
      </AlephaContext.Provider>,
    );
    return alepha;
  };

  const titles = () =>
    screen
      .queryAllByTestId("project-rail-item")
      .map((it) => it.getAttribute("aria-label"));

  it("shows from a single project, with Home, New project and All projects", async ({
    expect,
  }) => {
    await mount([row(1, "Lore", "2026-01-01")], 1);

    expect(screen.getByTestId("project-rail")).toBeTruthy();
    expect(titles()).toEqual(["Lore"]);
    expect(screen.getByTestId("project-rail-home").getAttribute("href")).toBe(
      "/",
    );
    expect(
      screen.getByTestId("project-rail-create").getAttribute("href"),
    ).toBeTruthy();
    // A button, not a link: All projects opens the account dialog, which has
    // no URL (#E140).
    expect(screen.getByTestId("project-rail-all").tagName).toBe("BUTTON");
  });

  it("leaves an archived project out", async ({ expect }) => {
    await mount(
      [row(1, "Lore", "2026-01-01"), row(2, "Old", "2026-01-02", "2026-02-01")],
      1,
    );

    expect(titles()).toEqual(["Lore"]);
  });

  it("disables New project once the quota is reached", async ({ expect }) => {
    await mount([row(1, "Lore", "2026-01-01")], 1, [1], false);

    const create = screen.getByTestId("project-rail-create");
    expect(create.getAttribute("href")).toBeNull();
    expect(create.getAttribute("aria-disabled")).toBe("true");
    expect(create.getAttribute("aria-label")).toContain("50");
  });

  it("shows no New project to a reader without project:create (#Q4776)", async ({
    expect,
  }) => {
    granted.permissions = new Set();
    const alepha = await mount([row(1, "Lore", "2026-01-01")], 1, [1]);
    alepha.store.set(currentUserAtom, { id: "g1", roles: [] } as never);

    await expect
      .poll(() => screen.queryByTestId("project-rail-create"))
      .toBeNull();
    expect(screen.getByTestId("project-rail-all")).toBeTruthy();
  });

  it("draws the pins in dock order, not by update, and marks the current one", async ({
    expect,
  }) => {
    await mount(
      [
        row(1, "Lore", "2026-01-03"),
        row(2, "Club", "2026-01-02"),
        row(3, "Acme", "2026-01-01"),
      ],
      2,
      [3, 1, 2],
    );

    expect(titles()).toEqual(["Acme", "Lore", "Club"]);
    const current = screen
      .getAllByTestId("project-rail-item")
      .find((it) => it.getAttribute("aria-current") === "page");
    expect(current?.getAttribute("aria-label")).toBe("Club");
    expect(screen.queryByTestId("project-rail-temporary")).toBeNull();
  });

  it("badges each docked project with its unread count, capped at 9+, from one request (#Q3981)", async ({
    expect,
  }) => {
    inboxApi.unread = { "project:1": 3, "project:3": 12, "project:4": 1 };
    await mount(
      [
        row(1, "Lore", "2026-01-03"),
        row(2, "Club", "2026-01-02"),
        row(3, "Acme", "2026-01-01"),
        row(4, "Bay", "2026-01-01"),
      ],
      4,
      [1, 2, 3],
    );

    await waitFor(() =>
      expect(screen.getAllByTestId("project-rail-badge")).toHaveLength(3),
    );
    const badgeOf = (title: string) =>
      screen
        .getAllByTestId("project-rail-slot")
        .find((slot) => slot.querySelector(`[aria-label^="${title}"]`))
        ?.querySelector('[data-testid="project-rail-badge"]')?.textContent;
    expect(badgeOf("Lore")).toBe("3");
    expect(badgeOf("Club")).toBeUndefined();
    expect(badgeOf("Acme")).toBe("9+");
    // The temporary slot counts too.
    expect(
      screen
        .getByTestId("project-rail-temporary")
        .closest('[data-testid="project-rail-slot"]')
        ?.querySelector('[data-testid="project-rail-badge"]')?.textContent,
    ).toBe("1");
    // Said to a screen reader after the title.
    expect(titles()).toEqual(["Lore, 3 unread", "Club", "Acme, 12 unread"]);
    // One request for every icon of the dock.
    expect(inboxApi.calls).toEqual([
      ["project:1", "project:2", "project:3", "project:4"],
    ]);
  });

  it("reads the counts again when its key is invalidated, as a read or a chat message does, and a read badge goes (#Q3981)", async ({
    expect,
  }) => {
    inboxApi.unread = { "project:1": 2 };
    const app = await mount([row(1, "Lore", "2026-01-03")], 1, [1]);
    await waitFor(() =>
      expect(screen.getByTestId("project-rail-badge").textContent).toBe("2"),
    );

    inboxApi.unread = {};
    app.inject(QueryCache).invalidate([DOCK_UNREAD_KEY]);
    await waitFor(() =>
      expect(screen.queryByTestId("project-rail-badge")).toBeNull(),
    );
  });

  it("draws up to twenty pins, and initials without an icon", async ({
    expect,
  }) => {
    const projects = Array.from({ length: 20 }, (_, i) =>
      row(i + 1, `Project ${i + 1}`, `2026-01-${String(30 - i)}`),
    );
    await mount(projects, 20);

    expect(titles()).toHaveLength(20);
    expect(screen.getAllByTestId("project-monogram")[0].textContent).toBe("P1");
  });

  it("shows an unpinned current project in a faded temporary slot below the pins", async ({
    expect,
  }) => {
    await mount(
      [row(1, "Lore", "2026-01-03"), row(2, "Club", "2026-01-02")],
      2,
      [1],
    );

    expect(titles()).toEqual(["Lore"]);
    const slot = screen.getByTestId("project-rail-temporary");
    expect(slot.getAttribute("aria-label")).toBe("Club");
    expect(slot.getAttribute("aria-current")).toBe("page");
    expect(slot.className).toContain("opacity-50");
    // Below the pins, inside the scrolling middle.
    const pins = screen.getByTestId("project-rail-pins");
    expect(pins.lastElementChild?.contains(slot)).toBe(true);
  });

  it("keeps the fixed buttons with no pins at all", async ({ expect }) => {
    await mount([row(1, "Lore", "2026-01-01")], 1, []);

    expect(titles()).toEqual([]);
    expect(screen.getByTestId("project-rail-temporary")).toBeTruthy();
    expect(screen.getByTestId("project-rail-home")).toBeTruthy();
    expect(screen.getByTestId("project-rail-create")).toBeTruthy();
    expect(screen.getByTestId("project-rail-all")).toBeTruthy();
  });

  it("keeps the order when a project is selected, and drops the temporary slot", async ({
    expect,
  }) => {
    const app = await mount(
      [
        row(1, "Lore", "2026-01-03"),
        row(2, "Club", "2026-01-02"),
        row(3, "Acme", "2026-01-01"),
      ],
      3,
      [1, 2],
    );
    expect(screen.getByTestId("project-rail-temporary")).toBeTruthy();

    await act(async () => {
      app.store.set(currentProjectAtom, row(1, "Lore", "2026-01-03"));
    });
    expect(titles()).toEqual(["Lore", "Club"]);
    expect(screen.queryByTestId("project-rail-temporary")).toBeNull();
    expect(app.store.get(userDockAtom)).toEqual([1, 2]);
  });

  it("ignores dock ids that are no longer a membership", async ({ expect }) => {
    await mount([row(1, "Lore", "2026-01-01")], 1, [99, 1]);
    expect(titles()).toEqual(["Lore"]);
  });

  describe("keyboard reorder (#Q3438)", () => {
    const three = () => [
      row(1, "Lore", "2026-01-03"),
      row(2, "Club", "2026-01-02"),
      row(3, "Acme", "2026-01-01"),
    ];
    const item = (title: string) =>
      screen
        .getAllByTestId("project-rail-item")
        .find((it) => it.getAttribute("aria-label") === title)!;

    it("picks up with Space, moves with the arrows, and saves on the drop", async ({
      expect,
    }) => {
      const app = await mount(three(), 1, [1, 2, 3]);
      const club = item("Club");
      club.focus();

      fireEvent.keyDown(club, { key: " " });
      expect(item("Club").getAttribute("aria-pressed")).toBe("true");
      fireEvent.keyDown(item("Club"), { key: "ArrowUp" });
      expect(titles()).toEqual(["Club", "Lore", "Acme"]);
      // Drawn, not saved, until the drop.
      expect(dockApi.saved).toEqual([]);
      expect(document.activeElement).toBe(item("Club"));

      fireEvent.keyDown(item("Club"), { key: " " });
      await waitFor(() => expect(dockApi.saved).toEqual([[2, 1, 3]]));
      expect(app.store.get(userDockAtom)).toEqual([2, 1, 3]);
      expect(item("Club").getAttribute("aria-pressed")).toBeNull();
    });

    it("puts the order back on Escape, and saves nothing", async ({
      expect,
    }) => {
      const app = await mount(three(), 1, [1, 2, 3]);
      fireEvent.keyDown(item("Acme"), { key: " " });
      fireEvent.keyDown(item("Acme"), { key: "ArrowUp" });
      fireEvent.keyDown(item("Acme"), { key: "ArrowUp" });
      expect(titles()).toEqual(["Acme", "Lore", "Club"]);

      fireEvent.keyDown(item("Acme"), { key: "Escape" });
      expect(titles()).toEqual(["Lore", "Club", "Acme"]);
      expect(app.store.get(userDockAtom)).toEqual([1, 2, 3]);
      expect(dockApi.saved).toEqual([]);
    });

    it("rolls the order back when the save is refused", async ({ expect }) => {
      dockApi.fail = true;
      const app = await mount(three(), 1, [1, 2, 3]);
      fireEvent.keyDown(item("Club"), { key: " " });
      fireEvent.keyDown(item("Club"), { key: "ArrowDown" });
      fireEvent.keyDown(item("Club"), { key: "Enter" });

      await waitFor(() => expect(dockApi.saved).toEqual([[1, 3, 2]]));
      await waitFor(() =>
        expect(app.store.get(userDockAtom)).toEqual([1, 2, 3]),
      );
      expect(titles()).toEqual(["Lore", "Club", "Acme"]);
    });

    it("leaves the temporary slot out of the reorder", async ({ expect }) => {
      await mount(three(), 3, [1, 2]);
      const slot = screen.getByTestId("project-rail-temporary");
      expect(slot.getAttribute("aria-describedby")).toBeNull();
      fireEvent.keyDown(slot, { key: " " });
      expect(slot.getAttribute("aria-pressed")).toBeNull();
    });

    it("lets a plain click through", async ({ expect }) => {
      await mount(three(), 1, [1, 2, 3]);
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      item("Club").dispatchEvent(event);
      // The router may take the click; what matters is that the drop guard
      // did not stop it from reaching it.
      expect(item("Club").getAttribute("href")).toBe("/club");
      expect(event.cancelBubble).toBe(false);
    });
  });

  describe("right-click menu (#Q3439)", () => {
    const item = (title: string) =>
      screen
        .getAllByTestId("project-rail-item")
        .find((it) => it.getAttribute("aria-label") === title)!;

    it("offers Unpin, Open in new tab and Copy link on a pinned icon", async ({
      expect,
    }) => {
      await mount(
        [row(1, "Lore", "2026-01-02"), row(2, "Club", "2026-01-01")],
        1,
        [1, 2],
      );
      fireEvent.contextMenu(item("Club"));

      expect(await screen.findByTestId("project-rail-menu-unpin")).toBeTruthy();
      expect(screen.queryByTestId("project-rail-menu-pin")).toBeNull();
      expect(screen.getByTestId("project-rail-menu-new-tab")).toBeTruthy();
      expect(screen.getByTestId("project-rail-menu-copy")).toBeTruthy();
    });

    it("offers Mark all read only on a project with unread messages, and clears its badge and the bell (#Q4531)", async ({
      expect,
    }) => {
      inboxApi.unread = { "project:2": 3, "project:3": 1 };
      const app = await mount(
        [row(1, "Lore", "2026-01-02"), row(2, "Club", "2026-01-01")],
        1,
        [1, 2],
      );
      await waitFor(() =>
        expect(screen.getByTestId("project-rail-badge").textContent).toBe("3"),
      );

      fireEvent.contextMenu(item("Lore"));
      await screen.findByTestId("project-rail-menu-unpin");
      expect(screen.queryByTestId("project-rail-menu-mark-read")).toBeNull();
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });

      fireEvent.contextMenu(item("Club, 3 unread"));
      fireEvent.click(await screen.findByTestId("project-rail-menu-mark-read"));

      await waitFor(() =>
        expect(screen.queryByTestId("project-rail-badge")).toBeNull(),
      );
      expect(inboxApi.marked).toEqual(["project:2"]);
      await waitFor(() =>
        expect(app.store.get(inboxUnreadAtom)).toEqual({ count: 1 }),
      );
    });

    it("unpinning the current project moves it to the temporary slot", async ({
      expect,
    }) => {
      const app = await mount(
        [row(1, "Lore", "2026-01-02"), row(2, "Club", "2026-01-01")],
        1,
        [1, 2],
      );
      fireEvent.contextMenu(item("Lore"));
      fireEvent.click(await screen.findByTestId("project-rail-menu-unpin"));

      await waitFor(() => expect(app.store.get(userDockAtom)).toEqual([2]));
      expect(titles()).toEqual(["Club"]);
      const slot = screen.getByTestId("project-rail-temporary");
      expect(slot.getAttribute("aria-label")).toBe("Lore");
    });

    it("pins the temporary slot back", async ({ expect }) => {
      const app = await mount(
        [row(1, "Lore", "2026-01-02"), row(2, "Club", "2026-01-01")],
        2,
        [1],
      );
      fireEvent.contextMenu(screen.getByTestId("project-rail-temporary"));
      fireEvent.click(await screen.findByTestId("project-rail-menu-pin"));

      await waitFor(() => expect(app.store.get(userDockAtom)).toEqual([1, 2]));
      expect(titles()).toEqual(["Lore", "Club"]);
      expect(screen.queryByTestId("project-rail-temporary")).toBeNull();
    });

    it("disables Pin with a reason when the dock holds twenty", async ({
      expect,
    }) => {
      const projects = Array.from({ length: 21 }, (_, i) =>
        row(i + 1, `Project ${i + 1}`, `2026-01-${String(30 - i)}`),
      );
      await mount(
        projects,
        21,
        projects.slice(0, 20).map((it) => it.id),
      );
      fireEvent.contextMenu(screen.getByTestId("project-rail-temporary"));

      const pin = await screen.findByTestId("project-rail-menu-pin");
      expect(pin.getAttribute("aria-disabled")).toBe("true");
      expect(pin.textContent).toContain("The dock is full (20 projects)");
    });
  });
});
