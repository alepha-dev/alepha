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

import type { DockStatusItem } from "../../../../api/schemas/dockStatusResponseSchema.ts";
import { HOST_JOB_CHANGED } from "../../../../api/schemas/hostJobValues.ts";
import { projectFixture } from "../../../../testing/projectFixture.ts";
import { virtualClientFake } from "../../../../testing/virtualClientFake.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";
import { userDockAtom } from "../../atoms/userDockAtom.ts";
import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";
import { I18n } from "../../services/I18n.ts";
import { MemberFeedHub } from "../../services/MemberFeedHub.ts";
import { PublicUrl } from "../../services/PublicUrl.ts";
import ProjectRail from "./ProjectRail.tsx";
import { DOCK_STATUS_KEY } from "./useDockStatus.ts";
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
  statusByProject: {} as Record<number, Partial<DockStatusItem>>,
  statusCalls: [] as number[][],
  getDockStatus: async (input: { body: { projectIds: number[] } }) => {
    dockApi.statusCalls.push(input.body.projectIds);
    return {
      items: input.body.projectIds.map((projectId) => ({
        projectId,
        runningJobs: 0,
        stalledJobs: 0,
        openErrors: 0,
        downMonitors: 0,
        openFeedback: 0,
        unreadChat: 0,
        ...dockApi.statusByProject[projectId],
      })),
    };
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
      getDockStatus: dockApi.getDockStatus,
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
  let rendered: ReturnType<typeof render> | undefined;

  afterEach(async () => {
    rendered = undefined;
    granted.permissions = new Set(["project:create"]);
    dockApi.saved = [];
    dockApi.fail = false;
    dockApi.statusByProject = {};
    dockApi.statusCalls = [];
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
      .with(PublicUrl)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(MemberFeedHub);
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

    rendered = render(
      <AlephaContext.Provider value={alepha}>
        <ProjectRail key={currentId} />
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

  describe("hover card and live status (#Q5394)", () => {
    it("opens a hover card with title, live attention links, and capability-gated quick-jump links", async ({
      expect,
    }) => {
      inboxApi.unread = { "project:1": 2 };
      dockApi.statusByProject = {
        1: {
          runningJobs: 2,
          stalledJobs: 1,
          openErrors: 4,
          downMonitors: 1,
          openFeedback: 3,
          unreadChat: 5,
        },
      };
      const lore: ReturnType<typeof row> = {
        ...row(1, "Lore", "2026-01-01"),
        openQuestCount: 7,
        capabilities: [
          {
            key: "plan",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: { feedback: true },
          },
          {
            key: "ship",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: { track: true, uptime: true },
          },
          {
            key: "chat",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: {},
          },
          {
            key: "prompts",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: {},
          },
        ],
      };
      await mount([lore], 1, [1]);

      await waitFor(() =>
        expect(screen.getByTestId("project-rail-status-dot")).toBeTruthy(),
      );
      expect(
        screen
          .getByTestId("project-rail-status-dot")
          .getAttribute("data-state"),
      ).toBe("alert");

      const trigger = screen.getByTestId("project-rail-item");
      expect(trigger.getAttribute("aria-label")).toContain("Lore");
      expect(trigger.getAttribute("aria-label")).toContain("2 running");
      expect(trigger.getAttribute("aria-label")).toContain("1 stalled");
      expect(trigger.getAttribute("aria-label")).toContain("1 down monitor");

      // Focus opens the HoverCard immediately without waiting for hover delay.
      fireEvent.focus(trigger);
      const card = await screen.findByTestId("project-rail-hover-card");
      expect(card.textContent).toContain("Lore");
      const arrow = card.querySelector('[data-slot="hover-card-arrow"]');
      expect(arrow).toBeTruthy();
      expect(arrow?.getAttribute("data-side")).toBe("right");

      const agentsLink = screen.getByTestId("project-rail-card-agents");
      expect(agentsLink.getAttribute("href")).toBe(
        "/lore/settings/prompts/jobs",
      );
      expect(agentsLink.textContent).toContain("2 running · 1 stalled");

      const unreadLink = screen.getByTestId("project-rail-card-unread");
      expect(unreadLink.getAttribute("href")).toBe("/lore?account=inbox");
      expect(unreadLink.textContent).toContain("2 unread");

      const monitorsLink = screen.getByTestId("project-rail-card-monitors");
      expect(monitorsLink.getAttribute("href")).toBe("/lore/apps");
      expect(monitorsLink.textContent).toContain("1 down monitor");

      const errorsLink = screen.getByTestId("project-rail-card-errors");
      expect(errorsLink.getAttribute("href")).toBe("/lore/errors");
      expect(errorsLink.textContent).toContain("4 unresolved errors");

      const chatLink = screen.getByTestId("project-rail-card-chat");
      expect(chatLink.getAttribute("href")).toBe("/lore/chat");
      expect(chatLink.textContent).toContain("5 unread chat");

      const questsJump = screen.getByTestId("project-rail-jump-quests");
      expect(questsJump.getAttribute("href")).toBe("/lore/quests");
      expect(questsJump.textContent).toContain("7");

      const feedbackJump = screen.getByTestId("project-rail-jump-feedback");
      expect(feedbackJump.getAttribute("href")).toBe("/lore/feedback");
      expect(feedbackJump.textContent).toContain("3");
    });

    it("hides capability-gated rows and suppresses the hover card while keyboard reordering", async ({
      expect,
    }) => {
      dockApi.statusByProject = {
        1: {
          runningJobs: 1,
          openErrors: 3,
          downMonitors: 2,
          unreadChat: 4,
        },
      };
      const minimal: ReturnType<typeof row> = {
        ...row(1, "Minimal", "2026-01-01"),
        openQuestCount: 2,
        capabilities: [
          {
            key: "plan",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: {},
          },
          {
            key: "ship",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: { track: false, uptime: false },
          },
          {
            key: "prompts",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: {},
          },
        ],
      };
      await mount([minimal, row(2, "Other", "2026-01-02")], 1, [1, 2]);

      await waitFor(() =>
        expect(
          screen
            .getByTestId("project-rail-status-dot")
            .getAttribute("data-state"),
        ).toBe("running"),
      );

      const trigger = screen.getAllByTestId("project-rail-item")[0]!;
      fireEvent.focus(trigger);
      await screen.findByTestId("project-rail-hover-card");

      expect(screen.getByTestId("project-rail-card-agents")).toBeTruthy();
      expect(screen.queryByTestId("project-rail-card-monitors")).toBeNull();
      expect(screen.queryByTestId("project-rail-card-errors")).toBeNull();
      expect(screen.queryByTestId("project-rail-card-chat")).toBeNull();
      expect(screen.getByTestId("project-rail-jump-quests")).toBeTruthy();
      expect(screen.queryByTestId("project-rail-jump-feedback")).toBeNull();

      // Picking up the item with Space suppresses the hover card during reorder,
      // and dropping with Space does not pop the stale card back open.
      fireEvent.keyDown(trigger, { key: " " });
      await waitFor(() =>
        expect(screen.queryByTestId("project-rail-hover-card")).toBeNull(),
      );
      expect(trigger.getAttribute("aria-pressed")).toBe("true");

      fireEvent.keyDown(trigger, { key: " " });
      await waitFor(() =>
        expect(trigger.getAttribute("aria-pressed")).toBeNull(),
      );
      expect(screen.queryByTestId("project-rail-hover-card")).toBeNull();
    });

    it("refreshes dock status via MemberFeed when a docked project's job changes", async ({
      expect,
    }) => {
      dockApi.statusByProject = { 1: { runningJobs: 0 } };
      const loreWithPrompts: ReturnType<typeof row> = {
        ...row(1, "Lore", "2026-01-01"),
        capabilities: [
          {
            key: "prompts",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: {},
          },
        ],
      };
      const app = await mount([loreWithPrompts], 1, [1]);
      await waitFor(() => expect(dockApi.statusCalls).toEqual([[1]]));
      expect(screen.queryByTestId("project-rail-status-dot")).toBeNull();

      // Frame for an undocked project does not refetch.
      const hub = app.inject(MemberFeedHub);
      await act(async () => {
        hub.publish({
          kind: HOST_JOB_CHANGED,
          data: { projectId: 999, status: "running" },
        });
      });
      expect(dockApi.statusCalls).toHaveLength(1);

      // Frame for docked project 1 triggers a refresh and updates the dot.
      dockApi.statusByProject = { 1: { runningJobs: 1 } };
      await act(async () => {
        hub.publish({
          kind: HOST_JOB_CHANGED,
          data: { projectId: 1, status: "running" },
        });
      });
      await waitFor(() => expect(dockApi.statusCalls).toHaveLength(2));
      await waitFor(() =>
        expect(
          screen
            .getByTestId("project-rail-status-dot")
            .getAttribute("data-state"),
        ).toBe("running"),
      );
    });

    it("keeps the same running dot across a dock status refresh, as opening a chat room does (#Q5806)", async ({
      expect,
    }) => {
      dockApi.statusByProject = { 1: { runningJobs: 1 } };
      const loreWithPrompts: ReturnType<typeof row> = {
        ...row(1, "Lore", "2026-01-01"),
        capabilities: [
          {
            key: "prompts",
            enabledAt: "2026-01-01T00:00:00.000Z",
            options: {},
          },
        ],
      };
      const app = await mount([loreWithPrompts], 1, [1]);
      const dot = await screen.findByTestId("project-rail-status-dot");
      expect(dot.getAttribute("data-state")).toBe("running");

      // Every insertion of a dot, so one dropped and drawn again between two
      // reads is caught too: a new node restarts the pulse.
      const added: Node[] = [];
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (
              node instanceof Element &&
              node.matches('[data-testid="project-rail-status-dot"]')
            ) {
              added.push(node);
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });

      // What a chat room does when it opens and marks itself read (the
      // Project ↔ Chat switch): the dock status is invalidated and read again.
      await act(async () => {
        app.inject(QueryCache).invalidate([DOCK_STATUS_KEY]);
      });
      await waitFor(() => expect(dockApi.statusCalls).toHaveLength(2));
      observer.disconnect();

      expect(added).toEqual([]);
      expect(screen.getByTestId("project-rail-status-dot")).toBe(dot);
    });

    it("closes the hover card on project click and keeps it closed until the pointer leaves (#Q5504)", async ({
      expect,
    }) => {
      await mount(
        [row(1, "Alpha", "2026-01-01"), row(2, "Beta", "2026-01-02")],
        1,
        [1, 2],
      );

      const trigger = screen.getAllByTestId("project-rail-item")[1]!;

      // Hover opens the card after the 250ms delay.
      fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
      fireEvent.mouseEnter(trigger);
      fireEvent.pointerMove(trigger, { pointerType: "mouse" });
      fireEvent.mouseMove(trigger);
      await screen.findByTestId("project-rail-hover-card");

      // Clicking the project link closes it immediately.
      fireEvent.click(trigger);
      await waitFor(() =>
        expect(screen.queryByTestId("project-rail-hover-card")).toBeNull(),
      );

      // Keeping the pointer on the button (or focusing/blurring it during
      // navigation) does not reopen it.
      fireEvent.pointerMove(trigger, { pointerType: "mouse" });
      fireEvent.mouseMove(trigger);
      fireEvent.focus(trigger);
      fireEvent.blur(trigger);
      fireEvent.pointerMove(trigger, { pointerType: "mouse" });
      fireEvent.mouseMove(trigger);
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(screen.queryByTestId("project-rail-hover-card")).toBeNull();

      // Leaving the button and re-entering allows the hover card to open again.
      fireEvent.pointerLeave(trigger, { pointerType: "mouse" });
      fireEvent.mouseLeave(trigger);
      fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
      fireEvent.mouseEnter(trigger);
      fireEvent.pointerMove(trigger, { pointerType: "mouse" });
      fireEvent.mouseMove(trigger);
      await screen.findByTestId("project-rail-hover-card");
    });

    it("keeps the hover card closed across a ProjectRail remount on project switch until the pointer leaves (#Q5572)", async ({
      expect,
    }) => {
      const projects = [
        row(1, "Alpha", "2026-01-01"),
        row(2, "Beta", "2026-01-02"),
      ];
      const app = await mount(projects, 1, [1, 2]);

      const trigger = screen.getAllByTestId("project-rail-item")[1]!;

      // Hover opens the card on Beta.
      fireEvent.pointerEnter(trigger, { pointerType: "mouse" });
      fireEvent.mouseEnter(trigger);
      fireEvent.pointerMove(trigger, { pointerType: "mouse" });
      fireEvent.mouseMove(trigger);
      await screen.findByTestId("project-rail-hover-card");

      // Click Beta: card closes immediately.
      fireEvent.click(trigger);
      await waitFor(() =>
        expect(screen.queryByTestId("project-rail-hover-card")).toBeNull(),
      );

      // Simulate `ProjectView` unmounting and remounting when `/:projectSlug`
      // commits the new project (a new React key remounts the rail subtree).
      app.store.set(currentProjectAtom, projects[1]);
      rendered!.rerender(
        <AlephaContext.Provider value={app}>
          <ProjectRail key={2} />
        </AlephaContext.Provider>,
      );

      const remountedTrigger = screen.getAllByTestId("project-rail-item")[1]!;

      // A stationary cursor over the remounted button dispatches enter/move on
      // the new DOM node; the hover card must stay closed.
      fireEvent.pointerEnter(remountedTrigger, { pointerType: "mouse" });
      fireEvent.mouseEnter(remountedTrigger);
      fireEvent.pointerMove(remountedTrigger, { pointerType: "mouse" });
      fireEvent.mouseMove(remountedTrigger);
      await new Promise((resolve) => setTimeout(resolve, 350));
      expect(screen.queryByTestId("project-rail-hover-card")).toBeNull();

      // Leaving the remounted button and re-entering re-enables the hover card.
      fireEvent.pointerLeave(remountedTrigger, { pointerType: "mouse" });
      fireEvent.mouseLeave(remountedTrigger);
      fireEvent.pointerEnter(remountedTrigger, { pointerType: "mouse" });
      fireEvent.mouseEnter(remountedTrigger);
      fireEvent.pointerMove(remountedTrigger, { pointerType: "mouse" });
      fireEvent.mouseMove(remountedTrigger);
      await screen.findByTestId("project-rail-hover-card");
    });

    it("clears click-dismissal when the pointer moves outside the slot after a remount (#Q5572)", async ({
      expect,
    }) => {
      const projects = [
        row(1, "Alpha", "2026-01-01"),
        row(2, "Beta", "2026-01-02"),
      ];
      const app = await mount(projects, 1, [1, 2]);

      const trigger = screen.getAllByTestId("project-rail-item")[1]!;
      fireEvent.click(trigger);

      // Simulate remount while pointer moved away mid-transition (no pointerleave).
      app.store.set(currentProjectAtom, projects[1]);
      rendered!.rerender(
        <AlephaContext.Provider value={app}>
          <ProjectRail key={2} />
        </AlephaContext.Provider>,
      );

      fireEvent.pointerMove(document.body, { pointerType: "mouse" });

      const remountedTrigger = screen.getAllByTestId("project-rail-item")[1]!;
      fireEvent.pointerEnter(remountedTrigger, { pointerType: "mouse" });
      fireEvent.mouseEnter(remountedTrigger);
      fireEvent.pointerMove(remountedTrigger, { pointerType: "mouse" });
      fireEvent.mouseMove(remountedTrigger);
      await screen.findByTestId("project-rail-hover-card");
    });
  });
});
