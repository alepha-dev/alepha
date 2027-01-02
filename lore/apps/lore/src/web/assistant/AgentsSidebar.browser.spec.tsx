import { SidebarProvider } from "@alepha/ui";
import { ChatFeedHub, ChatI18n } from "@lore/chat/web";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  currentProjectAtom,
  I18n,
  jobCiRunsAtom,
  jobLiveAtom,
  MemberFeedHub,
} from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, AlephaError } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import AgentsSidebar from "./AgentsSidebar.tsx";
import {
  type AssistantRuntimeSnapshot,
  publishAssistantRuntime,
} from "./assistantRuntime.ts";
import {
  type AgentSessionListItem,
  clearSessionGroupOpenState,
  groupAgentSessions,
} from "./groupAgentSessions.ts";
import { RUNNER_AGENT_ID } from "./useAssistantAgents.ts";
import { clearLoadedSession } from "./useLoadedSession.ts";

const makeItem = (
  id: string,
  updatedAt: Date,
  over: Partial<AgentSessionListItem> = {},
): AgentSessionListItem => ({
  id,
  title: `Session ${id}`,
  updatedAt: updatedAt.toISOString(),
  agent: "lore",
  status: "idle",
  warm: false,
  ...over,
});

describe("groupAgentSessions (#Q5590)", () => {
  it("groups across local midnight into Pinned, Today, Yesterday, five day groups, and Older", ({
    expect,
  }) => {
    // Local 2026-12-18 00:30 — 1 hour earlier is local Yesterday (Dec 17 23:30).
    const now = new Date(2026, 11, 18, 0, 30, 0);
    const todayJustAfterMidnight = new Date(2026, 11, 18, 0, 5, 0);
    const yesterdayJustBeforeMidnight = new Date(2026, 11, 17, 23, 55, 0);
    const twoDaysAgo = new Date(2026, 11, 16, 14, 0, 0);
    const sixDaysAgo = new Date(2026, 11, 12, 9, 0, 0);
    const sevenDaysAgo = new Date(2026, 11, 11, 18, 0, 0);

    const pinnedOlder = makeItem("p1", sevenDaysAgo, {
      pinned: true,
      pinnedAt: new Date(2026, 11, 18, 0, 20, 0).toISOString(),
    });
    const pinnedNewer = makeItem("p2", todayJustAfterMidnight, {
      pinned: true,
      pinnedAt: new Date(2026, 11, 18, 0, 25, 0).toISOString(),
    });

    const groups = groupAgentSessions(
      [
        pinnedOlder,
        pinnedNewer,
        makeItem("t1", todayJustAfterMidnight),
        makeItem("y1", yesterdayJustBeforeMidnight, { status: "running" }),
        makeItem("d2", twoDaysAgo, { status: "paused" }),
        makeItem("d6", sixDaysAgo),
        makeItem("o1", sevenDaysAgo),
      ],
      { now, locale: "en-US" },
    );

    expect(groups.map((g) => g.kind)).toEqual([
      "pinned",
      "today",
      "yesterday",
      "day",
      "day",
      "older",
    ]);

    // Pinned items appear once, ordered newest pinnedAt first, never in Today/Older.
    expect(groups[0]!.items.map((i) => i.id)).toEqual(["p2", "p1"]);
    expect(groups[1]!.items.map((i) => i.id)).toEqual(["t1"]);
    expect(groups[2]!.items.map((i) => i.id)).toEqual(["y1"]);
    expect(groups[2]!.dot).toBe("running");
    expect(groups[3]!.label).toBe("Dec 16");
    expect(groups[3]!.dot).toBe("waiting");
    expect(groups[4]!.label).toBe("Dec 12");
    expect(groups[5]!.items.map((i) => i.id)).toEqual(["o1"]);
  });

  it("prioritizes waiting over running for a closed group's dot and includes empty Older when hasMore is true", ({
    expect,
  }) => {
    const now = new Date(2026, 11, 18, 12, 0, 0);
    const yesterday = new Date(2026, 11, 17, 10, 0, 0);

    const groups = groupAgentSessions(
      [
        makeItem("r1", yesterday, { status: "running" }),
        makeItem("w1", yesterday, { status: "paused" }),
      ],
      { now, locale: "en-US", hasMore: true },
    );

    expect(groups.map((g) => g.kind)).toEqual(["yesterday", "older"]);
    expect(groups[0]!.dot).toBe("waiting");
    expect(groups[1]!.items).toEqual([]);
  });
});

class Routes {
  projectAgents = $page({
    name: "projectAgents",
    path: "/:projectSlug/sessions",
    component: () => null,
  });
  projectAgentNew = $page({
    name: "projectAgentNew",
    path: "/:projectSlug/sessions/new",
    component: () => null,
  });
  projectAgentConversation = $page({
    name: "projectAgentConversation",
    path: "/:projectSlug/sessions/:conversationId",
    component: () => null,
  });
  projectSettingsBot = $page({
    name: "projectSettingsBot",
    path: "/:projectSlug/settings/bots/:botId",
    component: () => null,
  });
}

/**
 * jsdom lays nothing out: every header, row and drop target gets a height
 * here, one under the other, and a zone spans what it holds.
 */
const BLOCKS = [
  '[data-testid^="agents-group-toggle-"]',
  '[data-testid="agents-pinned-drop-target"]',
  '[data-testid="assistant-rail-item"]',
].join(",");
const ROW = 32;

const layOut = () => {
  const own = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const blocks = [...document.querySelectorAll(BLOCKS)];
    const held = blocks.filter((it) => this === it || this.contains(it));
    // With nothing in it, it sits under what comes before it.
    const above = blocks.filter(
      (it) =>
        it.compareDocumentPosition(this) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).length;
    const top = (held[0] ? blocks.indexOf(held[0]) : above) * ROW;
    return new DOMRect(0, top, 200, held.length * ROW);
  };
  return () => {
    Element.prototype.getBoundingClientRect = own;
  };
};

const pointer = { isPrimary: true, button: 0, pointerId: 1, clientX: 20 };

/**
 * A mouse drag, one step at a time: `over` goes to the middle of an element,
 * or just inside its top.
 */
const drag = {
  from: 0,
  start: (row: Element) => {
    const { top } = row.getBoundingClientRect();
    drag.from = top + 4;
    fireEvent.pointerDown(row, { ...pointer, clientY: drag.from });
    fireEvent.pointerMove(document, { ...pointer, clientY: drag.from + 8 });
  },
  over: (target: Element, at: "middle" | "top" | "bottom" = "middle") => {
    const { top, bottom } = target.getBoundingClientRect();
    const clientY =
      at === "top"
        ? top + 2
        : at === "bottom"
          ? bottom - 2
          : (top + bottom) / 2;
    fireEvent.pointerMove(document, { ...pointer, clientY });
  },
  drop: () => fireEvent.pointerUp(document, pointer),
  /**
   * Waits for a click to be heard again. `@dnd-kit` stops every click of the
   * document for 50 ms after a drop, so that the end of a drag is not one,
   * and a test clicks sooner than a hand does.
   */
  released: () =>
    waitFor(() => {
      let heard = false;
      const hear = () => {
        heard = true;
      };
      document.body.addEventListener("click", hear, { once: true });
      fireEvent.click(document.body);
      document.body.removeEventListener("click", hear);
      if (!heard) {
        throw new AlephaError("clicks are still stopped");
      }
    }),
};

describe("AgentsSidebar (#Q5590)", () => {
  beforeAll(() => {
    setupJsdomMocks();
    return layOut();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    // Or the next test starts with its clicks stopped.
    await drag.released();
    cleanup();
    clearSessionGroupOpenState();
    clearLoadedSession();
    publishAssistantRuntime(undefined);
    await alepha?.stop();
    alepha = undefined;
  });

  it("keeps Pinned and Today open by default, shows closed-group dot, persists open state across remounts, and pages Older on expand", async ({
    expect,
  }) => {
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const tenDaysAgo = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
    const cursor = tenDaysAgo.toISOString();
    const beforeCalls: Array<string | undefined> = [];

    const firstPage: AgentSessionListItem[] = [
      makeItem("00000000-0000-4000-8000-000000000001", now, {
        title: "Pinned session",
        pinned: true,
        pinnedAt: now.toISOString(),
      }),
      makeItem("00000000-0000-4000-8000-000000000002", now, {
        title: "Today session",
      }),
      makeItem("00000000-0000-4000-8000-000000000003", yesterday, {
        title: "Yesterday paused",
        status: "paused",
      }),
    ];
    const olderPage: AgentSessionListItem[] = [
      makeItem("00000000-0000-4000-8000-000000000004", tenDaysAgo, {
        title: "Older paged session",
      }),
    ];

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async (args: {
            query?: { before?: string };
          }) => {
            beforeCalls.push(args.query?.before);
            if (args.query?.before) {
              return { items: olderPage, hasMore: false };
            }
            return { items: firstPage, hasMore: true, nextCursor: cursor };
          },
          setAssistantConversationPinned: async (args: {
            params: { roomId: string };
            body: { pinned: boolean };
          }) => ({
            id: args.params.roomId,
            pinned: args.body.pinned,
          }),
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const ui = () => (
      <AlephaContext.Provider value={alepha!}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>
    );

    const view = render(ui());

    // Pinned and Today open by default; Yesterday closed with waiting dot.
    await waitFor(() => {
      expect(screen.getByText("Pinned session")).toBeTruthy();
      expect(screen.getByText("Today session")).toBeTruthy();
    });

    // Consecutive session groups do not render sidebar-group siblings, so the
    // tiled sidebar-group + sidebar-group border-top divider never appears
    // between them; below + New session is blank space, not a line (#Q5794).
    expect(screen.getByTestId("agents-sidebar-spacer")).toBeTruthy();
    expect(screen.queryByTestId("agents-sidebar-separator")).toBeNull();
    for (const key of ["pinned", "today", "yesterday", "older"]) {
      const groupEl = screen.getByTestId(`agents-group-${key}`);
      expect(groupEl.getAttribute("data-slot")).toBeNull();
    }
    expect(
      view.container.querySelectorAll('[data-slot="sidebar-group"]').length,
    ).toBe(0);
    expect(
      view.container.querySelectorAll('[data-slot="separator"]').length,
    ).toBe(0);
    expect(screen.queryByText("Yesterday paused")).toBeNull();

    // Every header is a full-width rounded button with a hover fill and a
    // focus ring, Pinned and the date groups alike (#Q5802): `@alepha/ui`'s
    // Button, with its press nudge (#Q5845).
    for (const key of ["pinned", "today", "yesterday", "older"]) {
      const header = screen.getByTestId(`agents-group-toggle-${key}`);
      expect(header.tagName).toBe("BUTTON");
      expect(header.getAttribute("data-slot")).toBe("button");
      expect(header.className).toContain("w-full");
      expect(header.className).toContain("rounded-md");
      expect(header.className).toContain("hover:bg-hover");
      expect(header.className).toContain("focus-visible:ring-3");
      expect(header.className).toContain(
        "active:not-aria-[haspopup]:translate-y-px",
      );
    }
    // An open group's header has no fill unless hovered (#Q5861): it keeps
    // aria-expanded, without the minimal Button's expanded fill.
    for (const key of ["pinned", "today"]) {
      const header = screen.getByTestId(`agents-group-toggle-${key}`);
      expect(header.getAttribute("aria-expanded")).toBe("true");
      expect(header.className).not.toContain("aria-expanded:bg-muted");
      expect(header.className).toContain("aria-expanded:bg-transparent");
      expect(header.className).toContain("aria-expanded:hover:bg-hover");
    }
    expect(
      screen
        .getByTestId("agents-group-toggle-yesterday")
        .getAttribute("aria-expanded"),
    ).toBe("false");
    // An open group's header keeps a gap above its first session (#Q5845).
    const gap = (key: string) =>
      screen
        .getByTestId(`agents-group-toggle-${key}`)
        .className.includes("mb-1");
    expect(gap("pinned")).toBe(true);
    expect(gap("today")).toBe(true);
    expect(gap("yesterday")).toBe(false);
    // An open group leaves room before the next header; a closed one stays
    // compact.
    const spacing = (key: string) => {
      const group = screen.getByTestId(`agents-group-${key}`);
      return [
        group.getAttribute("data-open"),
        group.className.includes("pb-3"),
      ];
    };
    expect(spacing("pinned")).toEqual(["true", true]);
    expect(spacing("today")).toEqual(["true", true]);
    expect(spacing("yesterday")).toEqual(["false", false]);
    expect(spacing("older")).toEqual(["false", false]);

    const yDot = screen.getByTestId("agents-group-dot-yesterday");
    expect(yDot.getAttribute("data-dot")).toBe("waiting");
    expect(yDot.className).toContain("bg-warning-text");

    // Expand Yesterday: row appears and closed-group dot disappears.
    fireEvent.click(screen.getByTestId("agents-group-toggle-yesterday"));
    expect(screen.getByText("Yesterday paused")).toBeTruthy();
    expect(screen.queryByTestId("agents-group-dot-yesterday")).toBeNull();
    expect(spacing("yesterday")).toEqual(["true", true]);

    // Expand Older: fetches past the first 50 using `before` cursor.
    fireEvent.click(screen.getByTestId("agents-group-toggle-older"));
    await waitFor(() => {
      expect(screen.getByText("Older paged session")).toBeTruthy();
    });
    expect(beforeCalls).toContain(cursor);

    // Remount preserves open state from sessionStorage (Yesterday stays open).
    view.unmount();
    render(ui());
    await waitFor(() => {
      expect(screen.getByText("Yesterday paused")).toBeTruthy();
    });
  });

  it("shows skeleton group headers and session rows while the sessions load, then the real rows in their place (#Q5799)", async ({
    expect,
  }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const now = new Date();

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => {
            await held;
            return {
              items: [
                makeItem("00000000-0000-4000-8000-000000000001", now, {
                  title: "Loaded session",
                }),
              ],
              hasMore: false,
            };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha!}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    // Loading: placeholders, never the blank list nor "No conversation yet".
    await waitFor(() =>
      expect(screen.getByTestId("agents-sidebar-skeleton")).toBeTruthy(),
    );
    const rows = screen.getAllByTestId("agents-session-skeleton");
    expect(rows.length).toBeGreaterThan(0);
    // The height of a real session row (h-8), so nothing shifts.
    for (const row of rows) {
      expect(row.className).toContain("h-8");
    }
    expect(screen.queryByText("No conversation yet")).toBeNull();

    release();
    await waitFor(() =>
      expect(screen.getByText("Loaded session")).toBeTruthy(),
    );
    expect(screen.queryByTestId("agents-sidebar-skeleton")).toBeNull();
  });

  interface MountOptions {
    permissions?: string[];
    runtime?: Partial<AssistantRuntimeSnapshot>;
    items?: AgentSessionListItem[];
    api?: Record<string, (args: any) => Promise<unknown>>;
    path?: `/${string}`;
  }

  /**
   * The sidebar of a member of "Acme", with the bots and rights given, and
   * what it asked the server.
   */
  const mount = async (options: MountOptions = {}) => {
    const queries: Array<Record<string, unknown>> = [];
    const picked: Array<string | undefined> = [];
    const opened: string[] = [];
    let created = 0;

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async (args: {
            query: Record<string, unknown>;
          }) => {
            queries.push(args.query);
            return { items: options.items ?? [], hasMore: false };
          },
          createBot: async (args: { body: { name: string } }) => {
            created += 1;
            return {
              id: "00000000-0000-4000-8000-0000000000c3",
              handle: args.body.name,
              name: args.body.name,
              builtin: false,
            };
          },
          ...options.api,
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.inject(ChatI18n);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        title: "Acme",
        slug: "acme",
        capabilities: ["chat", "prompts"],
        permissions: options.permissions ?? ["project:read", "machine:read"],
      }),
    );
    const publish = (over: Partial<AssistantRuntimeSnapshot> = {}) =>
      publishAssistantRuntime({
        project: { id: 1, slug: "acme", title: "Acme" },
        available: true,
        chatAllowed: true,
        floatAvailable: true,
        jobsAllowed: true,
        agents: [{ id: "agent-1", name: "Triager" }],
        jobAgents: [
          { id: "runner", name: "Runner", builtin: "runner", mode: "job" },
          { id: "lander", name: "Lander", builtin: "lander", mode: "job" },
        ],
        selectAgent: (id) => picked.push(id),
        syncAgentForConversation: () => {},
        chat: { loading: false } as never,
        effectiveSource: "read",
        restarting: false,
        inspectorOpen: true,
        setInspectorOpen: () => {},
        toggleInspector: () => {},
        focusStep: () => {},
        panelKey: 0,
        title: "Lore",
        panelProps: {} as never,
        expandedEmptyHero: null,
        renderMessageActions: () => null,
        onQuote: () => {},
        onRestartWarmSession: () => {},
        onNewSession: () => {},
        onOpenConversation: (id) => opened.push(id),
        ...options.runtime,
        ...over,
      });
    publish();
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    if (options.path) await alepha.inject(ReactRouter).push(options.path);
    const ui = (
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>
    );
    const view = render(ui);
    return {
      publish,
      remount: () => {
        view.unmount();
        render(ui);
      },
      queries,
      picked,
      opened,
      created: () => created,
      router: alepha.inject(ReactRouter),
    };
  };

  const texts = (testId: string) =>
    screen.getAllByTestId(testId).map((it) => it.textContent);

  describe("a loaded session (#Q6855)", () => {
    const DAY = 24 * 60 * 60 * 1000;
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
    const openGroups = () =>
      [
        ...document.querySelectorAll(
          '[data-testid^="agents-group-toggle-"][aria-expanded="true"]',
        ),
      ].map((it) =>
        it.getAttribute("data-testid")!.slice("agents-group-toggle-".length),
      );
    const selected = () =>
      [
        ...document.querySelectorAll(
          '[data-testid="assistant-rail-conversation"][aria-current="page"]',
        ),
      ].map((it) => it.getAttribute("data-conversation-id"));
    const chatOf = (conversationId: string, lastAt?: Date) =>
      ({
        loading: false,
        conversationId,
        messages: lastAt ? [{ createdAt: lastAt.toISOString() }] : [],
      }) as never;
    const session = (over: object = {}) =>
      ({
        agent: "lore",
        title: "The open one",
        activeStatus: "idle",
        warm: false,
        ...over,
      }) as never;
    const items = () => [
      makeItem(id(1), daysAgo(3), { pinned: true }),
      makeItem(id(2), new Date()),
      makeItem(id(3), daysAgo(1)),
      makeItem(id(4), daysAgo(1)),
    ];

    it("unfolds its group, selects its row in view and folds the others", async ({
      expect,
    }) => {
      const shown: Array<string | null> = [];
      const own = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (this: Element) {
        shown.push(this.getAttribute("data-conversation-id"));
      };
      try {
        const world = await mount({
          items: items(),
          path: `/acme/sessions/${id(3)}`,
          runtime: { chat: chatOf(id(3)) },
        });
        await waitFor(() => expect(openGroups()).toEqual(["yesterday"]));
        expect(selected()).toEqual([id(3)]);
        expect(shown).toEqual([id(3)]);

        // A link elsewhere, to a pinned one: Pinned alone.
        await act(async () => {
          await world.router.push(`/acme/sessions/${id(1)}`);
          world.publish({ chat: chatOf(id(1)) });
        });
        await waitFor(() => expect(openGroups()).toEqual(["pinned"]));
        expect(selected()).toEqual([id(1)]);
      } finally {
        Element.prototype.scrollIntoView = own;
      }
    });

    it("leaves the groups to the member afterwards, and to a click on a row", async ({
      expect,
    }) => {
      const world = await mount({
        items: items(),
        path: `/acme/sessions/${id(3)}`,
        runtime: { chat: chatOf(id(3)) },
      });
      await waitFor(() => expect(openGroups()).toEqual(["yesterday"]));
      fireEvent.click(screen.getByTestId("agents-group-toggle-today"));
      fireEvent.click(screen.getByTestId("agents-group-toggle-yesterday"));
      expect(openGroups()).toEqual(["today"]);

      // The list read again, and the sidebar mounted again on the page, as a
      // phone's sheet is.
      const reads = world.queries.length;
      await act(async () => {
        alepha!.inject(QueryCache).invalidate(["assistant-conversations", 1]);
      });
      await waitFor(() => expect(world.queries.length).toBeGreaterThan(reads));
      expect(openGroups()).toEqual(["today"]);
      world.remount();
      await screen.findByTestId("agents-group-toggle-today");
      expect(openGroups()).toEqual(["today"]);

      // A row clicked: both groups stay.
      fireEvent.click(screen.getByTestId("agents-group-toggle-yesterday"));
      fireEvent.click(screen.getByText(`Session ${id(2)}`));
      expect(world.opened).toEqual([id(2)]);
      await act(async () => world.publish({ chat: chatOf(id(2)) }));
      await waitFor(() =>
        expect(world.router.pathname).toBe(`/acme/sessions/${id(2)}`),
      );
      expect(openGroups()).toEqual(["today", "yesterday"]);
      expect(selected()).toEqual([id(2)]);
    });

    it("folds nothing for a session started from New", async ({ expect }) => {
      const world = await mount({ items: items(), path: "/acme/sessions/new" });
      await waitFor(() => expect(openGroups()).toEqual(["pinned", "today"]));
      await act(async () => {
        world.publish({ chat: chatOf(id(2)) });
        await world.router.push(`/acme/sessions/${id(2)}`);
      });
      expect(selected()).toEqual([id(2)]);
      expect(openGroups()).toEqual(["pinned", "today"]);
    });

    it("lists one past the first page under Older, and once when its page is read", async ({
      expect,
    }) => {
      const asked: unknown[] = [];
      await mount({
        path: `/acme/sessions/${id(9)}`,
        runtime: { chat: chatOf(id(9), daysAgo(30)), session: session() },
        api: {
          listAssistantConversations: async (args) => {
            asked.push(args.query.before);
            return args.query.before
              ? {
                  items: [
                    makeItem(id(8), daysAgo(20)),
                    makeItem(id(9), daysAgo(30), { title: "The open one" }),
                  ],
                  hasMore: false,
                }
              : {
                  items: items(),
                  hasMore: true,
                  nextCursor: daysAgo(1).toISOString(),
                };
          },
        },
      });
      await waitFor(() => expect(openGroups()).toEqual(["older"]));
      await screen.findByText(`Session ${id(8)}`);
      expect(asked).toEqual([undefined, expect.any(String)]);
      expect(screen.getAllByText("The open one")).toHaveLength(1);
      expect(selected()).toEqual([id(9)]);
    });

    it("lists an automated job's session while it is open, with Automated off", async ({
      expect,
    }) => {
      const world = await mount({
        items: items(),
        path: `/acme/sessions/${id(7)}`,
        runtime: {
          chat: chatOf(id(7)),
          session: session({
            agent: "runner",
            title: undefined,
            hostJob: {
              id: id(6),
              status: "succeeded",
              title: "Nightly triage",
              queuedAt: daysAgo(1).toISOString(),
              endedAt: daysAgo(1).toISOString(),
            },
          }),
        },
      });
      await waitFor(() => expect(openGroups()).toEqual(["yesterday"]));
      expect(screen.getByText("Nightly triage")).toBeTruthy();
      expect(selected()).toEqual([id(7)]);

      // Another one opened, it is gone from the list.
      fireEvent.click(screen.getByText(`Session ${id(3)}`));
      await act(async () =>
        world.publish({ chat: chatOf(id(3)), session: session() }),
      );
      expect(screen.queryByText("Nightly triage")).toBeNull();
    });
  });

  it("draws New as one outlined split button whose menu groups the bots and picks one (#Q5958)", async ({
    expect,
  }) => {
    const ui = await mount();
    const button = screen.getByTestId("assistant-harness-new-session");
    const menu = screen.getByTestId("agents-bot-menu");
    expect(button.textContent).toBe("New session");
    expect(menu.parentElement).toBe(button.parentElement);
    expect(menu.parentElement?.className).toContain("w-full");
    for (const part of [button, menu]) {
      expect(part.className).toContain("h-8");
      expect(part.className).toMatch(/(^| )border-(border|input)( |$)/);
    }
    expect(menu.getAttribute("aria-label")).toBe("Choose who answers: Lore");

    fireEvent.click(menu);
    await screen.findAllByTestId("agents-bot-option");
    expect(texts("agents-bot-option")).toEqual([
      "Lore",
      "Runner",
      "Lander",
      "Triager",
    ]);
    // One flat list, no heading (#Q6607).
    expect(screen.getByRole("menu").textContent).toBe(
      "LoreRunnerLanderTriager",
    );
    expect(
      screen
        .getAllByTestId("agents-bot-option")
        .map((it) => it.getAttribute("aria-checked")),
    ).toEqual(["true", "false", "false", "false"]);
    // Nothing to create without `bot:manage`.
    expect(screen.queryByTestId("agents-new-bot")).toBeNull();
    expect(document.querySelector('[role="separator"]')).toBeNull();

    const before = ui.queries.length;
    fireEvent.click(screen.getAllByTestId("agents-bot-option")[2]!);
    expect(ui.picked).toEqual(["lander"]);
    await waitFor(() => expect(ui.router.pathname).toBe("/acme/sessions/new"));
    // Picking New's bot leaves the list as it is.
    expect(ui.queries).toHaveLength(before);
    expect(screen.getByTestId("agents-filter-bot").textContent).toBe(
      "All bots",
    );
  });

  it("shows a plain New with one bot and no bot:manage (#Q5958)", async ({
    expect,
  }) => {
    const ui = await mount({ runtime: { agents: [] } });
    expect(screen.getByTestId("agents-bot-menu")).toBeTruthy();
    act(() => ui.publish({ jobsAllowed: false, jobAgents: [] }));
    expect(screen.queryByTestId("agents-bot-menu")).toBeNull();
    expect(screen.queryByTestId("agents-filters")).toBeNull();
    const button = screen.getByTestId("assistant-harness-new-session");
    expect(button.textContent).toBe("New session");
    expect(button.querySelector('[data-testid="bot-avatar"]')).toBeNull();
  });

  it("creates a bot from the menu, even with a single one, and opens its settings without picking it (#Q5958)", async ({
    expect,
  }) => {
    const ui = await mount({
      permissions: ["project:read", "bot:manage"],
      runtime: { agents: [], jobAgents: [], jobsAllowed: false },
    });
    fireEvent.click(screen.getByTestId("agents-bot-menu"));
    const newBot = await screen.findByTestId("agents-new-bot");
    expect(newBot.textContent).toBe("New bot");
    expect(newBot.className).toContain("text-primary");
    expect(newBot.previousElementSibling?.getAttribute("role")).toBe(
      "separator",
    );
    expect(newBot.nextElementSibling).toBeNull();
    fireEvent.click(newBot);

    const name = (await screen.findByTestId("bot-name")).querySelector(
      "input",
    )!;
    fireEvent.change(name, { target: { value: "scribe" } });
    fireEvent.click(screen.getByTestId("bot-save"));
    await waitFor(() =>
      expect(ui.router.pathname).toBe(
        "/acme/settings/bots/00000000-0000-4000-8000-0000000000c3",
      ),
    );
    expect(ui.created()).toBe(1);
    expect(ui.picked).toEqual([]);
    expect(screen.queryByTestId("bot-create-dialog")).toBeNull();
  });

  it("filters by bot and by Automated on the server (#Q5958)", async ({
    expect,
  }) => {
    const ui = await mount();
    const automated = () =>
      screen
        .getByTestId("agents-filter-automated")
        .getAttribute("aria-pressed");
    const pick = async (name: string) => {
      // The menu picked from before is still closing.
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      fireEvent.click(screen.getByTestId("agents-filter-bot"));
      fireEvent.click(await screen.findByRole("menuitemradio", { name }));
    };
    await waitFor(() =>
      expect(ui.queries).toEqual([{ all: true, automated: false }]),
    );
    expect(automated()).toBe("false");

    fireEvent.click(screen.getByTestId("agents-filter-bot"));
    expect(await screen.findByTestId("agents-filter-all")).toBeTruthy();
    expect(screen.queryByTestId("agents-new-bot")).toBeNull();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Lander" }));
    await waitFor(() =>
      expect(ui.queries.at(-1)).toEqual({ agentId: "lander", automated: true }),
    );
    expect(automated()).toBe("true");
    expect(ui.picked).toEqual([]);

    await pick("Lore");
    await waitFor(() => expect(ui.queries.at(-1)).toEqual({ automated: true }));

    await pick("All bots");
    expect(automated()).toBe("false");
    fireEvent.click(screen.getByTestId("agents-filter-automated"));
    await waitFor(() =>
      expect(ui.queries.at(-1)).toEqual({ all: true, automated: true }),
    );
  });

  it("starts each row with its bot, named with who sees the session, and gives rights per row (#Q5958)", async ({
    expect,
  }) => {
    const now = new Date();
    const ui = await mount({
      items: [
        makeItem("00000000-0000-4000-8000-000000000071", now),
        makeItem("00000000-0000-4000-8000-000000000072", now, {
          agent: "agent-1",
        }),
        makeItem("00000000-0000-4000-8000-000000000073", now, {
          agent: "lander",
          hostJobId: "00000000-0000-4000-8000-0000000000d1",
          jobStatus: "succeeded",
        }),
      ],
    });
    await screen.findAllByTestId("assistant-rail-conversation");
    expect(
      screen
        .getAllByTestId("assistant-rail-bot")
        .map((it) => it.getAttribute("aria-label")),
    ).toEqual(["Lore, Only you", "Triager, Only you", "Lander, Project, Done"]);

    // `machine:update` is missing: the job's row alone cannot be changed.
    const rows = screen.getAllByTestId("assistant-rail-conversation");
    expect(
      rows.map(
        (row) =>
          within(row.closest("li")!).queryByTestId("assistant-rail-actions") !==
          null,
      ),
    ).toEqual([true, true, false]);

    fireEvent.click(rows[2]!);
    expect(ui.opened).toEqual(["00000000-0000-4000-8000-000000000073"]);
    expect(ui.picked).toEqual([]);
    expect(
      screen.getByTestId("assistant-harness-new-session").textContent,
    ).toBe("New session");
  });

  it("says a job's state on its bot's bolt and keeps the dot for a chat (#Q6118)", async ({
    expect,
  }) => {
    const now = new Date();
    const job = (
      id: number,
      over: Partial<AgentSessionListItem>,
    ): AgentSessionListItem =>
      makeItem(`00000000-0000-4000-8000-0000000000${id}`, now, {
        agent: "lander",
        hostJobId: `00000000-0000-4000-8000-0000000001${id}`,
        ...over,
      });
    await mount({
      items: [
        job(81, { title: "Queued", jobStatus: "queued", status: "running" }),
        job(82, {
          title: "Running",
          jobStatus: "running",
          status: "running",
          warm: true,
        }),
        job(83, {
          title: "Waiting",
          jobStatus: "running",
          status: "paused",
          warm: true,
        }),
        job(84, { title: "Done", jobStatus: "succeeded" }),
        job(85, { title: "Failed", jobStatus: "failed" }),
        job(86, { title: "Timed out", jobStatus: "timed_out" }),
        job(87, { title: "Cancelled", jobStatus: "cancelled" }),
        makeItem("00000000-0000-4000-8000-000000000088", now, {
          title: "Chat",
          status: "running",
        }),
      ],
    });
    await screen.findByText("Chat");
    const said = (title: string) => {
      const row = within(screen.getByText(title).closest("li")!);
      return [
        row.queryByTestId("assistant-rail-bolt")?.getAttribute("data-state"),
        row.getByTestId("assistant-rail-bot").getAttribute("aria-label"),
        row.queryByTestId("assistant-rail-dot") !== null,
      ];
    };
    expect(said("Queued")).toEqual([
      "queued",
      "Lander, Project, Queued",
      false,
    ]);
    expect(said("Running")).toEqual([
      "running",
      "Lander, Project, Running",
      false,
    ]);
    expect(said("Waiting")).toEqual([
      "waiting",
      "Lander, Project, Waiting on a person",
      false,
    ]);
    expect(said("Done")).toEqual(["done", "Lander, Project, Done", false]);
    for (const title of ["Failed", "Timed out"]) {
      expect(said(title)).toEqual(["failed", "Lander, Project, Failed", false]);
    }
    expect(said("Cancelled")).toEqual([
      "cancelled",
      "Lander, Project, Cancelled",
      false,
    ]);
    expect(said("Chat")).toEqual([undefined, "Lore, Only you", true]);
  });

  it("says what a running job does in place of its age (#Q6544)", async ({
    expect,
  }) => {
    const now = new Date();
    const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
    const job = (n: number, over: Partial<AgentSessionListItem>) =>
      makeItem(id(n), now, {
        agent: "lander",
        hostJobId: `00000000-0000-4000-8000-0000000001${n}`,
        jobStatus: "running",
        status: "running",
        ...over,
      });
    await mount({
      items: [
        job(91, { title: "Checking", lastEventAt: now.toISOString() }),
        job(92, {
          title: "Quiet",
          lastEventAt: new Date(now.getTime() - 17 * 60_000).toISOString(),
        }),
        job(93, {
          title: "Asking",
          status: "paused",
          lastEventAt: new Date(now.getTime() - 17 * 60_000).toISOString(),
        }),
      ],
    });
    await screen.findByText("Asking");
    act(() => {
      alepha!.store.set(jobLiveAtom, {
        [id(91)]: {
          running: true,
          step: "test",
          percent: 43,
          progress: 40,
          failed: true,
          at: now.getTime(),
        },
      });
    });
    const said = (title: string) => {
      const row = within(screen.getByText(title).closest("li")!);
      const live = row.queryByTestId("assistant-rail-live");
      return [
        live?.textContent,
        live?.dataset.tone,
        row.getByTestId("assistant-rail-bolt").getAttribute("data-state"),
        row.queryByTestId("assistant-rail-age") !== null,
      ];
    };
    await waitFor(() =>
      expect(said("Checking")).toEqual(["test 43%", "bad", "running", false]),
    );
    expect(said("Quiet")).toEqual(["silent 17m", "warn", "silent", false]);
    // Its machine does not count the time a job waits on a person.
    expect(said("Asking")).toEqual([undefined, undefined, "waiting", true]);

    // A CI run one of them started, and waits on (#Q6574).
    act(() => {
      alepha!.store.set(jobLiveAtom, {});
      alepha!.store.set(jobCiRunsAtom, [
        {
          ci: "lore",
          id: "run",
          jobId: `00000000-0000-4000-8000-000000000191`,
          name: "Release",
          ref: "main",
          status: "running",
          requestedAt: now.toISOString(),
          jobs: [
            { id: "1", name: "a", state: "passed", steps: [] },
            { id: "2", name: "b", state: "running", steps: [] },
          ],
        },
      ]);
    });
    await waitFor(() =>
      expect(said("Checking")).toEqual([
        "release 1/2",
        "live",
        "running",
        false,
      ]),
    );
  });

  it("keeps + Run prompt and + New session clickable while the open session is running (#Q5895)", async ({
    expect,
  }) => {
    let opened = 0;

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => ({
            items: [],
            hasMore: false,
          }),
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    const publish = (selected?: { id: string; name: string }) =>
      publishAssistantRuntime({
        project: { id: 1, slug: "acme", title: "Acme" },
        available: true,
        chatAllowed: true,
        floatAvailable: true,
        jobsAllowed: true,
        agents: [],
        jobAgents: [{ id: RUNNER_AGENT_ID, name: "Worker" }],
        newAgent: selected,
        selectAgent: () => {},
        syncAgentForConversation: () => {},
        // The open session is running.
        chat: {
          conversationId: "00000000-0000-4000-8000-000000000001",
          loading: true,
        } as never,
        effectiveSource: "read",
        restarting: false,
        inspectorOpen: true,
        setInspectorOpen: () => {},
        toggleInspector: () => {},
        focusStep: () => {},
        panelKey: 0,
        title: "Worker",
        panelProps: {} as never,
        expandedEmptyHero: null,
        renderMessageActions: () => null,
        onQuote: () => {},
        onRestartWarmSession: () => {},
        onNewSession: () => {
          opened += 1;
        },
        onOpenConversation: () => {},
      });
    publish({ id: RUNNER_AGENT_ID, name: "Worker" });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    const router = alepha.inject(ReactRouter);

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    const button = () =>
      screen.getByTestId("assistant-harness-new-session") as HTMLButtonElement;
    expect(button().textContent).toContain("Run prompt");
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    expect(opened).toBe(1);
    await waitFor(() => {
      expect(router.pathname).toBe("/acme/sessions/new");
    });

    // The Lore chat's own button has no guard either.
    act(() => publish());
    expect(button().textContent).toContain("New session");
    expect(button().disabled).toBe(false);
    fireEvent.click(button());
    expect(opened).toBe(2);
  });

  it("pins an unpinned session and unpins a pinned one on middle click, without opening either (#Q5760)", async ({
    expect,
  }) => {
    const now = new Date();
    const pinCalls: Array<{ roomId: string; pinned: boolean }> = [];
    const opened: string[] = [];
    const items: AgentSessionListItem[] = [
      makeItem("00000000-0000-4000-8000-000000000031", now, {
        title: "Pinned one",
        pinned: true,
        pinnedAt: now.toISOString(),
      }),
      makeItem("00000000-0000-4000-8000-000000000032", now, {
        title: "Unpinned one",
      }),
    ];

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => ({
            items,
            hasMore: false,
          }),
          setAssistantConversationPinned: async (args: {
            params: { roomId: string };
            body: { pinned: boolean };
          }) => {
            pinCalls.push({
              roomId: args.params.roomId,
              pinned: args.body.pinned,
            });
            return { id: args.params.roomId, pinned: args.body.pinned };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    publishAssistantRuntime({
      project: { id: 1, slug: "acme", title: "Acme" },
      available: true,
      chatAllowed: true,
      floatAvailable: true,
      jobsAllowed: false,
      agents: [],
      selectedAgent: undefined,
      selectAgent: () => {},
      syncAgentForConversation: () => {},
      chat: { loading: false } as never,
      effectiveSource: "read",
      restarting: false,
      inspectorOpen: true,
      setInspectorOpen: () => {},
      toggleInspector: () => {},
      focusStep: () => {},
      panelKey: 0,
      title: "Lore",
      panelProps: {} as never,
      expandedEmptyHero: null,
      renderMessageActions: () => null,
      onQuote: () => {},
      onRestartWarmSession: () => {},
      onNewSession: () => {},
      onOpenConversation: (id) => opened.push(id),
    });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    const row = async (title: string) =>
      (await screen.findByText(title)).closest("button")!;

    // The mouse down is cancelled: no autoscroll starts.
    expect(fireEvent.mouseDown(await row("Unpinned one"), { button: 1 })).toBe(
      false,
    );
    fireEvent(
      await row("Unpinned one"),
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      }),
    );
    await waitFor(() => {
      expect(pinCalls).toEqual([
        { roomId: "00000000-0000-4000-8000-000000000032", pinned: true },
      ]);
    });

    fireEvent(
      await row("Pinned one"),
      new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      }),
    );
    await waitFor(() => {
      expect(pinCalls).toEqual([
        { roomId: "00000000-0000-4000-8000-000000000032", pinned: true },
        { roomId: "00000000-0000-4000-8000-000000000031", pinned: false },
      ]);
    });
    expect(opened).toEqual([]);
  });

  it("shows empty Pinned Drop here target during drag and pins on drop (#Q5609)", async ({
    expect,
  }) => {
    const now = new Date();
    const pinCalls: Array<{ roomId: string; pinned: boolean }> = [];
    const opened: string[] = [];
    const items: AgentSessionListItem[] = [
      makeItem("00000000-0000-4000-8000-000000000010", now, {
        title: "Unpinned today",
      }),
    ];

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => ({
            items,
            hasMore: false,
          }),
          setAssistantConversationPinned: async (args: {
            params: { roomId: string };
            body: { pinned: boolean };
          }) => {
            pinCalls.push({
              roomId: args.params.roomId,
              pinned: args.body.pinned,
            });
            return { id: args.params.roomId, pinned: args.body.pinned };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    publishAssistantRuntime({
      project: { id: 1, slug: "acme", title: "Acme" },
      available: true,
      chatAllowed: true,
      floatAvailable: true,
      jobsAllowed: false,
      agents: [],
      selectedAgent: undefined,
      selectAgent: () => {},
      syncAgentForConversation: () => {},
      chat: { loading: false } as never,
      effectiveSource: "read",
      restarting: false,
      inspectorOpen: true,
      setInspectorOpen: () => {},
      toggleInspector: () => {},
      focusStep: () => {},
      panelKey: 0,
      title: "Lore",
      panelProps: {} as never,
      expandedEmptyHero: null,
      renderMessageActions: () => null,
      onQuote: () => {},
      onRestartWarmSession: () => {},
      onNewSession: () => {},
      onOpenConversation: (id) => opened.push(id),
    });
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    const rowButton = await screen.findByText("Unpinned today");
    const rowItem = rowButton.closest("li")!;
    expect(rowItem.getAttribute("data-draggable")).toBe("true");

    // Idle with no pinned sessions: Pinned section is omitted.
    expect(screen.queryByTestId("agents-group-pinned")).toBeNull();
    expect(screen.queryByTestId("agents-pinned-drop-target")).toBeNull();

    // Drag start reveals expanded Pinned section with "Drop here" target.
    drag.start(rowItem);
    const dropTarget = await screen.findByTestId("agents-pinned-drop-target");
    expect(dropTarget.textContent).toContain("Drop here");

    // Escape hides the empty Pinned target again.
    fireEvent.keyDown(document, { code: "Escape", key: "Escape" });
    expect(screen.queryByTestId("agents-group-pinned")).toBeNull();

    // Dragging and dropping onto the empty Pinned target calls pin(id, true).
    drag.start(rowItem);
    const pinnedZone = await screen.findByTestId("agents-group-pinned");
    drag.over(pinnedZone);
    expect(pinnedZone.getAttribute("data-drop-active")).toBe("true");
    drag.drop();

    await waitFor(() => {
      expect(pinCalls).toEqual([
        { roomId: "00000000-0000-4000-8000-000000000010", pinned: true },
      ]);
    });

    // Clicking the draggable row and opening its ellipsis menu still work.
    await drag.released();
    fireEvent.click(screen.getByText("Unpinned today"));
    expect(opened).toEqual(["00000000-0000-4000-8000-000000000010"]);
    fireEvent.click(screen.getByTestId("assistant-rail-actions"));
    expect(await screen.findByTestId("assistant-rail-pin-action")).toBeTruthy();
  });

  it("supports drag-to-pin when Pinned is non-empty, drag-to-unpin, and ignores same-zone drops (#Q5609)", async ({
    expect,
  }) => {
    const now = new Date();
    const pinCalls: Array<{ roomId: string; pinned: boolean }> = [];
    const items: AgentSessionListItem[] = [
      makeItem("00000000-0000-4000-8000-000000000021", now, {
        title: "Already pinned",
        pinned: true,
        pinnedAt: now.toISOString(),
      }),
      makeItem("00000000-0000-4000-8000-000000000022", now, {
        title: "Still unpinned",
      }),
    ];

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => ({
            items,
            hasMore: false,
          }),
          setAssistantConversationPinned: async (args: {
            params: { roomId: string };
            body: { pinned: boolean };
          }) => {
            pinCalls.push({
              roomId: args.params.roomId,
              pinned: args.body.pinned,
            });
            return { id: args.params.roomId, pinned: args.body.pinned };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    const pinnedItem = (await screen.findByText("Already pinned")).closest(
      "li",
    )!;
    const unpinnedItem = screen.getByText("Still unpinned").closest("li")!;
    const pinnedZone = screen.getByTestId("agents-group-pinned");
    const unpinnedZone = screen.getByTestId("agents-unpinned-zone");

    // Dropping an already-pinned session onto Pinned is a no-op.
    drag.start(pinnedItem);
    drag.over(pinnedZone);
    expect(pinnedZone.getAttribute("data-drop-active")).toBe("false");
    drag.drop();
    expect(pinCalls).toEqual([]);

    // Dropping an unpinned session onto Unpinned is a no-op.
    drag.start(unpinnedItem);
    drag.over(unpinnedZone);
    expect(unpinnedZone.getAttribute("data-drop-active")).toBe("false");
    drag.drop();
    expect(pinCalls).toEqual([]);

    // Drag unpinned session onto non-empty Pinned zone -> pins it.
    drag.start(unpinnedItem);
    await waitFor(() => {
      expect(unpinnedItem.className).toContain("opacity-50");
    });
    drag.over(pinnedZone);
    expect(pinnedZone.getAttribute("data-drop-active")).toBe("true");
    drag.drop();
    await waitFor(() => {
      expect(pinCalls).toEqual([
        { roomId: "00000000-0000-4000-8000-000000000022", pinned: true },
      ]);
      expect(
        screen
          .getByText("Already pinned")
          .closest("li")
          ?.getAttribute("data-draggable"),
      ).toBe("true");
    });

    // Drag pinned session onto Unpinned zone -> unpins it.
    const refreshedPinnedItem = screen
      .getByText("Already pinned")
      .closest("li")!;
    const refreshedUnpinnedZone = screen.getByTestId("agents-unpinned-zone");
    drag.start(refreshedPinnedItem);
    await waitFor(() => {
      expect(refreshedPinnedItem.className).toContain("opacity-50");
    });
    drag.over(refreshedUnpinnedZone);
    expect(refreshedUnpinnedZone.getAttribute("data-drop-active")).toBe("true");
    drag.drop();
    await waitFor(() => {
      expect(pinCalls).toEqual([
        { roomId: "00000000-0000-4000-8000-000000000022", pinned: true },
        { roomId: "00000000-0000-4000-8000-000000000021", pinned: false },
      ]);
    });
  });

  it("moves dropped session into empty Pinned immediately while PATCH is pending without invalidating or flashing empty state, and rolls back on failure (#Q5641)", async ({
    expect,
  }) => {
    const now = new Date();
    const id = "00000000-0000-4000-8000-000000000031";
    let listCalls = 0;
    let resolvePin!: (value: {
      id: string;
      pinned: boolean;
      pinnedAt?: string;
    }) => void;
    let rejectPin!: (error: Error) => void;

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => {
            listCalls += 1;
            return {
              items: [makeItem(id, now, { title: "Optimistic session" })],
              hasMore: false,
            };
          },
          setAssistantConversationPinned: async () =>
            new Promise((resolve, reject) => {
              resolvePin = resolve;
              rejectPin = reject;
            }),
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    const row = (await screen.findByText("Optimistic session")).closest("li")!;
    expect(listCalls).toBe(1);
    expect(screen.queryByTestId("agents-group-pinned")).toBeNull();

    // Drag onto empty Pinned target and drop.
    drag.start(row);
    const pinnedZone = await screen.findByTestId("agents-group-pinned");
    drag.over(pinnedZone);
    drag.drop();

    // Immediately in the drop frame (while PATCH is still pending):
    // moved into Pinned, never blanks or flashes "No conversation yet".
    const pinnedAfterDrop = screen.getByTestId("agents-group-pinned");
    expect(
      within(pinnedAfterDrop).getByText("Optimistic session"),
    ).toBeTruthy();
    expect(
      within(pinnedAfterDrop)
        .getByTestId("assistant-rail-conversation")
        .getAttribute("data-pinned"),
    ).toBe("true");
    expect(screen.queryByText("No conversation yet")).toBeNull();
    expect(listCalls).toBe(1);

    // Resolve PATCH: stays in Pinned with reconciled pinnedAt, no refetch/invalidate.
    const serverPinnedAt = new Date(now.getTime() + 5000).toISOString();
    await act(async () => {
      resolvePin({ id, pinned: true, pinnedAt: serverPinnedAt });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen
          .getByTestId("assistant-rail-conversation")
          .closest("li")
          ?.getAttribute("data-draggable"),
      ).toBe("true");
    });
    expect(listCalls).toBe(1);
    expect(screen.queryByText("No conversation yet")).toBeNull();
    expect(
      within(screen.getByTestId("agents-group-pinned")).getByText(
        "Optimistic session",
      ),
    ).toBeTruthy();

    // Now drag back to unpinned and reject PATCH -> rolls back into Pinned.
    const pinnedRow = within(screen.getByTestId("agents-group-pinned"))
      .getByText("Optimistic session")
      .closest("li")!;
    const unpinnedZone = screen.getByTestId("agents-unpinned-zone");
    drag.start(pinnedRow);
    drag.over(unpinnedZone);
    drag.drop();

    // Optimistically moved out of Pinned while in flight.
    expect(screen.queryByTestId("agents-group-pinned")).toBeNull();
    expect(
      within(screen.getByTestId("agents-unpinned-zone")).getByText(
        "Optimistic session",
      ),
    ).toBeTruthy();

    // Reject PATCH -> cleanly rolled back into Pinned.
    await act(async () => {
      rejectPin(new AlephaError("Pin update failed"));
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(
        within(screen.getByTestId("agents-group-pinned")).getByText(
          "Optimistic session",
        ),
      ).toBeTruthy();
    });
    expect(screen.queryByText("No conversation yet")).toBeNull();
  });

  it("keeps a session pinned when a list read sent before the pin answers after it (#Q5892)", async ({
    expect,
  }) => {
    const now = new Date();
    const id = "00000000-0000-4000-8000-000000000041";
    let pinnedAt: string | undefined;
    let listCalls = 0;
    let answerLateRead!: () => void;

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => {
            listCalls += 1;
            const page = {
              items: [
                makeItem(id, now, {
                  title: "Raced session",
                  pinned: Boolean(pinnedAt),
                  pinnedAt,
                }),
              ],
              hasMore: false,
            };
            // The second read has its answer, but it is slow to arrive.
            if (listCalls === 2) {
              await new Promise<void>((resolve) => {
                answerLateRead = resolve;
              });
            }
            return page;
          },
          setAssistantConversationPinned: async () => {
            pinnedAt = new Date(now.getTime() + 5000).toISOString();
            return { id, pinned: true, pinnedAt };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByText("Raced session");

    act(() => {
      alepha!.inject(QueryCache).invalidate(["assistant-conversations"]);
    });
    await waitFor(() => expect(listCalls).toBe(2));

    const row = screen.getByTestId("assistant-rail-conversation");
    fireEvent(row, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    await waitFor(() => expect(pinnedAt).toBeDefined());
    await waitFor(() =>
      expect(
        screen
          .getByTestId("assistant-rail-conversation")
          .closest("li")
          ?.getAttribute("data-draggable"),
      ).toBe("true"),
    );

    await act(async () => {
      answerLateRead();
    });
    // The late answer is dropped, and the list is read once more instead.
    await waitFor(() => expect(listCalls).toBe(3));
    await act(async () => {});
    expect(
      within(screen.getByTestId("agents-group-pinned")).getByText(
        "Raced session",
      ),
    ).toBeTruthy();
  });

  it("keeps a session of the Older pages pinned when a list read before the pin was written lands first", async ({
    expect,
  }) => {
    const now = new Date();
    const id = "00000000-0000-4000-8000-000000000041";
    let listCalls = 0;

    const first = "00000000-0000-4000-8000-000000000042";
    let writePin!: () => void;
    const old = new Date(now.getTime() - 40 * 86_400_000);
    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async (args: {
            query?: { before?: string };
          }) => {
            if (args.query?.before) {
              return {
                items: [makeItem(id, old, { title: "Raced session" })],
                hasMore: false,
              };
            }
            listCalls += 1;
            return {
              items: [makeItem(first, now, { title: "Recent session" })],
              hasMore: true,
              nextCursor: old.toISOString(),
            };
          },
          setAssistantConversationPinned: async () => {
            await new Promise<void>((resolve) => {
              writePin = resolve;
            });
            return { id, pinned: true, pinnedAt: now.toISOString() };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );
    await screen.findByText("Recent session");
    fireEvent.click(screen.getByTestId("agents-group-toggle-older"));
    const row = await screen.findByText("Raced session");

    fireEvent(
      row.closest('[data-testid="assistant-rail-conversation"]')!,
      new MouseEvent("auxclick", { bubbles: true, button: 1 }),
    );
    await waitFor(() => expect(writePin).toBeDefined());
    // The list is read again before the server wrote the pin.
    await act(async () => {
      alepha!.inject(QueryCache).invalidate(["assistant-conversations"]);
    });
    await waitFor(() => expect(listCalls).toBeGreaterThan(1));
    await act(async () => writePin());
    await waitFor(() =>
      expect(
        within(screen.getByTestId("agents-group-pinned")).getByText(
          "Raced session",
        ),
      ).toBeTruthy(),
    );
  });

  it("moves a job's session in and out of Pinned when the feed says its room changed (#Q6595)", async ({
    expect,
  }) => {
    const now = new Date();
    let pinned = true;
    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => ({
            items: [
              makeItem("00000000-0000-4000-8000-0000000000c1", now, {
                title: "Nightly check",
                pinned,
                ...(pinned ? { pinnedAt: now.toISOString() } : {}),
              }),
            ],
            hasMore: false,
          }),
        });
      }
    }
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 1, slug: "acme", capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );
    const group = async (name: string) =>
      within(await screen.findByTestId(`agents-group-${name}`));
    expect((await group("pinned")).getByText("Nightly check")).toBeTruthy();

    pinned = false;
    act(() =>
      alepha!.inject(ChatFeedHub).publish({
        type: "room.changed",
        projectId: 1,
        roomId: "00000000-0000-4000-8000-0000000000c1",
      }),
    );
    expect((await group("today")).getByText("Nightly check")).toBeTruthy();
    expect(screen.queryByTestId("agents-group-pinned")).toBeNull();
  });

  describe("the order of Pinned (#Q6599)", () => {
    const now = new Date();
    const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
    const pin = (
      n: number,
      title: string,
      over: Partial<AgentSessionListItem> = {},
    ) =>
      makeItem(id(n), now, {
        title,
        pinned: true,
        pinnedAt: new Date(now.getTime() - n * 1000).toISOString(),
        ...over,
      });

    const open = async (
      items: AgentSessionListItem[],
      over: {
        order?: () => Promise<unknown>;
        permissions?: string[];
      } = {},
    ) => {
      const calls: Array<Record<string, unknown>> = [];
      await mount({
        ...(over.permissions ? { permissions: over.permissions } : {}),
        items,
        api: {
          setAssistantConversationPinned: async (args: {
            params: { roomId: string };
            body: { pinned: boolean; order?: string[] };
          }) => {
            calls.push({ pin: args.params.roomId, ...args.body });
            return {
              id: args.params.roomId,
              pinned: args.body.pinned,
              ...(args.body.pinned ? { pinnedAt: now.toISOString() } : {}),
            };
          },
          orderAssistantConversations: async (args: {
            body: { order: string[] };
          }) => {
            calls.push({ order: args.body.order });
            await over.order?.();
            return { ok: true };
          },
        },
      });
      await screen.findByText(items[0]!.title!);
      return calls;
    };
    const shown = () =>
      within(screen.getByTestId("agents-group-pinned"))
        .getAllByTestId("assistant-rail-conversation")
        .map((it) => it.textContent);
    const row = (title: string) => screen.getByText(title).closest("li")!;
    const settled = (title: string) =>
      waitFor(() => {
        if (row(title).getAttribute("data-draggable") !== "true") {
          throw new AlephaError("still saving");
        }
      });

    it("drags a pinned session to another place, with a line where it lands", async ({
      expect,
    }) => {
      const calls = await open([pin(11, "A"), pin(12, "B"), pin(13, "C")]);
      drag.start(row("A"));
      // Just above or under itself changes nothing: no line.
      drag.over(row("B"), "top");
      expect(screen.queryByTestId("agents-drop-line")).toBeNull();

      drag.over(row("C"), "top");
      expect(within(row("C")).getByTestId("agents-drop-line")).toBeTruthy();
      drag.over(row("C"), "bottom");
      expect(screen.getAllByTestId("agents-drop-line")).toHaveLength(1);
      expect(within(row("C")).queryByTestId("agents-drop-line")).toBeNull();
      drag.drop();

      // In the frame of the drop, before the server answers.
      expect(shown()).toEqual(["B", "C", "A"]);
      await settled("A");
      expect(calls).toEqual([{ order: [id(12), id(13), id(11)] }]);
      expect(shown()).toEqual(["B", "C", "A"]);
      expect(screen.queryByTestId("agents-drop-line")).toBeNull();
    });

    it("puts the order back when the save is refused", async ({ expect }) => {
      let refuse!: (error: Error) => void;
      await open([pin(11, "A"), pin(12, "B")], {
        order: () =>
          new Promise((_resolve, reject) => {
            refuse = reject;
          }),
      });
      drag.start(row("B"));
      drag.over(row("A"), "top");
      drag.drop();
      expect(shown()).toEqual(["B", "A"]);
      await waitFor(() => expect(refuse).toBeDefined());
      await act(async () => refuse(new AlephaError("Refused")));
      await waitFor(() => expect(shown()).toEqual(["A", "B"]));
    });

    it("pins a session dragged in from below where it is dropped, and one pinned from its menu on top", async ({
      expect,
    }) => {
      const calls = await open([
        pin(11, "A", { pinPosition: 0 }),
        pin(12, "B", { pinPosition: 1 }),
        makeItem(id(21), now, { title: "Below" }),
        makeItem(id(22), now, { title: "Menu" }),
      ]);
      drag.start(row("Below"));
      drag.over(row("B"), "top");
      drag.drop();
      expect(shown()).toEqual(["A", "Below", "B"]);
      await settled("Below");
      expect(calls).toEqual([
        { pin: id(21), pinned: true, order: [id(11), id(21), id(12)] },
      ]);

      await drag.released();
      fireEvent.click(
        within(row("Menu")).getByTestId("assistant-rail-actions"),
      );
      fireEvent.click(await screen.findByTestId("assistant-rail-pin-action"));
      await waitFor(() => expect(shown()).toEqual(["Menu", "A", "Below", "B"]));
      await settled("Menu");
      expect(calls.at(-1)).toEqual({ pin: id(22), pinned: true });
    });

    it("moves a job's session without machine:update, but does not unpin it", async ({
      expect,
    }) => {
      const calls = await open(
        [
          pin(11, "A"),
          pin(12, "Nightly", { agent: RUNNER_AGENT_ID, hostJobId: id(90) }),
          makeItem(id(21), now, { title: "Below" }),
        ],
        { permissions: ["project:read", "machine:read"] },
      );
      drag.start(row("Nightly"));
      drag.over(row("Below"));
      expect(
        screen
          .getByTestId("agents-unpinned-zone")
          .getAttribute("data-drop-active"),
      ).toBe("false");
      drag.drop();
      await waitFor(() =>
        expect(screen.queryByTestId("agents-session-dragged")).toBeNull(),
      );
      expect(calls).toEqual([]);

      drag.start(row("Nightly"));
      drag.over(row("A"), "top");
      drag.drop();
      await settled("Nightly");
      expect(shown()).toEqual(["Nightly", "A"]);
      expect(calls).toEqual([{ order: [id(12), id(11)] }]);
    });

    it("moves a pinned session from the keyboard", async ({ expect }) => {
      const calls = await open([pin(11, "A"), pin(12, "B"), pin(13, "C")]);
      const press = (key: string) =>
        fireEvent.keyDown(screen.getByText("A").closest("button")!, { key });
      press(" ");
      press("ArrowDown");
      press("ArrowDown");
      expect(shown()).toEqual(["B", "C", "A"]);
      press("Escape");
      expect(shown()).toEqual(["A", "B", "C"]);
      expect(calls).toEqual([]);

      press(" ");
      press("ArrowDown");
      press("Enter");
      expect(shown()).toEqual(["B", "A", "C"]);
      await settled("A");
      expect(calls).toEqual([{ order: [id(12), id(11), id(13)] }]);
    });

    it("drags by touch after a long press, and leaves a swipe to the scroll", async ({
      expect,
    }) => {
      const calls = await open([pin(11, "A"), pin(12, "B")]);
      const at = (y: number) => [{ identifier: 1, clientX: 20, clientY: y }];
      const button = screen.getByText("B").closest("button")!;
      const from = row("B").getBoundingClientRect().top + 4;
      const over = row("A").getBoundingClientRect().top + 2;

      fireEvent.touchStart(button, { touches: at(from) });
      fireEvent.touchMove(button, { touches: at(over) });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
      });
      expect(screen.queryByTestId("agents-session-dragged")).toBeNull();
      fireEvent.touchEnd(button);

      fireEvent.touchStart(button, { touches: at(from) });
      await screen.findByTestId("agents-session-dragged");
      fireEvent.touchMove(button, { touches: at(over) });
      fireEvent.touchEnd(button);
      expect(shown()).toEqual(["B", "A"]);
      await settled("B");
      expect(calls).toEqual([{ order: [id(12), id(11)] }]);
    });
  });

  it("retains sessions across same-scope invalidation without leaking across bot filters (#Q5641, #Q5958)", async ({
    expect,
  }) => {
    const now = new Date();
    const agentA = {
      id: "00000000-0000-4000-8000-0000000000a1",
      name: "Agent A",
      handle: "agent-a",
      projectId: 1,
    };
    const agentB = {
      id: "00000000-0000-4000-8000-0000000000b2",
      name: "Agent B",
      handle: "agent-b",
      projectId: 1,
    };
    let gate!: () => void;
    let holdNext = false;

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async (args: {
            query?: { agentId?: string };
          }) => {
            if (holdNext) {
              await new Promise<void>((resolve) => {
                gate = resolve;
              });
            }
            if (args.query?.agentId === agentB.id) {
              return {
                items: [
                  makeItem("00000000-0000-4000-8000-0000000000b9", now, {
                    title: "Agent B session",
                  }),
                ],
                hasMore: false,
              };
            }
            return {
              items: [
                makeItem("00000000-0000-4000-8000-0000000000a9", now, {
                  title: "Agent A session",
                }),
              ],
              hasMore: false,
            };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    const project = projectFixture({
      id: 1,
      slug: "acme",
      capabilities: ["chat"],
    });
    alepha.store.set(currentProjectAtom, project);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const makeRuntime = (selected: typeof agentA) => ({
      project: { id: 1, slug: "acme" },
      agents: [agentA as never, agentB as never],
      newAgent: selected as never,
      selectAgent: () => {},
      onNewSession: () => {},
      onOpenConversation: () => {},
      chat: { loading: false },
    });
    publishAssistantRuntime(makeRuntime(agentA) as never);

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    expect(await screen.findByText("Agent A session")).toBeTruthy();

    // Invalidating the same scope holds Agent A's sessions while refetching.
    holdNext = true;
    await act(async () => {
      alepha!.inject(QueryCache).invalidate(["assistant-conversations", 1]);
      await Promise.resolve();
    });
    expect(screen.getByText("Agent A session")).toBeTruthy();
    expect(screen.queryByText("No conversation yet")).toBeNull();
    await act(async () => {
      gate();
      await Promise.resolve();
    });

    // Setting New to Agent B leaves the list as it is.
    await act(async () => {
      publishAssistantRuntime(makeRuntime(agentB) as never);
      await Promise.resolve();
    });
    expect(screen.getByText("Agent A session")).toBeTruthy();

    // Filtering by Agent B while its list is pending must NOT show Agent A's session.
    holdNext = true;
    fireEvent.click(screen.getByTestId("agents-filter-bot"));
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: "Agent B" }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText("Agent A session")).toBeNull();
    expect(screen.queryByText("No conversation yet")).toBeNull();

    await act(async () => {
      gate();
      await Promise.resolve();
    });
    expect(await screen.findByText("Agent B session")).toBeTruthy();
  });

  it("renames a session via the ellipsis menu and double-click, disables drag while editing, and respects machine:update for Job sessions (#Q5664)", async ({
    expect,
  }) => {
    const now = new Date();
    const renameCalls: Array<{ roomId: string; title: string | null }> = [];
    const items: AgentSessionListItem[] = [
      makeItem("00000000-0000-4000-8000-000000000031", now, {
        title: "land",
      }),
    ];

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => ({
            items,
            hasMore: false,
          }),
          renameAssistantConversation: async (args: {
            params: { roomId: string };
            body: { title: string | null };
          }) => {
            renameCalls.push({
              roomId: args.params.roomId,
              title: args.body.title,
            });
            const trimmed = args.body.title?.trim() || undefined;
            items[0] = { ...items[0]!, title: trimmed };
            return {
              id: args.params.roomId,
              ...(trimmed ? { title: trimmed } : {}),
            };
          },
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat", "prompts"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    // 1. Open `...` menu -> click Rename -> inline input appears, focused, drag disabled.
    await screen.findByText("land");
    fireEvent.click(screen.getByTestId("assistant-rail-actions"));
    const renameMenuItem = await screen.findByTestId(
      "assistant-rail-rename-action",
    );
    fireEvent.click(renameMenuItem);

    const input = await screen.findByTestId("assistant-rail-rename-input");
    expect((input as HTMLInputElement).value).toBe("land");
    expect(input.closest("li")?.getAttribute("data-draggable")).toBe("false");
    expect(document.activeElement).toBe(input);

    // Submit with Enter.
    fireEvent.change(input, { target: { value: "PR lander run" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      expect(renameCalls).toEqual([
        {
          roomId: "00000000-0000-4000-8000-000000000031",
          title: "PR lander run",
        },
      ]);
      expect(screen.getByText("PR lander run")).toBeTruthy();
    });

    // 2. Double-click activates inline rename; Escape cancels without an API call.
    const rowButton = screen.getByTestId("assistant-rail-conversation");
    fireEvent.doubleClick(rowButton);
    const input2 = await screen.findByTestId("assistant-rail-rename-input");
    fireEvent.change(input2, { target: { value: "Should cancel" } });
    fireEvent.keyDown(input2, { key: "Escape" });
    expect(screen.queryByTestId("assistant-rail-rename-input")).toBeNull();
    expect(renameCalls).toHaveLength(1);

    // 3. Double-click again -> blur submits cleanly.
    fireEvent.doubleClick(screen.getByTestId("assistant-rail-conversation"));
    const input3 = await screen.findByTestId("assistant-rail-rename-input");
    fireEvent.change(input3, { target: { value: "Final title" } });
    fireEvent.blur(input3);
    await waitFor(() => {
      expect(renameCalls).toHaveLength(2);
      expect(renameCalls[1]).toEqual({
        roomId: "00000000-0000-4000-8000-000000000031",
        title: "Final title",
      });
    });

    // 4. Job session without `machine:update` hides Rename and ignores double-click.
    view.unmount();
    items[0] = { ...items[0]!, agent: "runner", hostJobId: "job-1" };
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        capabilities: ["prompts"],
        permissions: ["project:read", "machine:read"],
      }),
    );
    publishAssistantRuntime({
      project: { id: 1, slug: "acme", title: "Acme" },
      available: true,
      chatAllowed: false,
      floatAvailable: false,
      jobsAllowed: true,
      agents: [],
      newAgent: { id: "runner", name: "Runner", builtin: "runner" },
      selectAgent: () => {},
      syncAgentForConversation: () => {},
      chat: { loading: false } as never,
      effectiveSource: "none",
      restarting: false,
      inspectorOpen: true,
      setInspectorOpen: () => {},
      toggleInspector: () => {},
      focusStep: () => {},
      panelKey: 0,
      title: "Runner",
      panelProps: {} as never,
      expandedEmptyHero: null,
      renderMessageActions: () => null,
      onQuote: () => {},
      onRestartWarmSession: () => {},
      onNewSession: () => {},
      onOpenConversation: () => {},
    });

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    // Pinning takes the right too (#Q5958): the row has no menu to offer.
    const jobRow = await screen.findByTestId("assistant-rail-conversation");
    fireEvent.doubleClick(jobRow);
    expect(screen.queryByTestId("assistant-rail-rename-input")).toBeNull();
    expect(screen.queryByTestId("assistant-rail-actions")).toBeNull();
    expect(jobRow.closest("li")?.getAttribute("data-draggable")).toBe("false");
  });

  it("shows each unselected row's compact age at its end, sharing one slot with the ... menu (#Q5759)", async ({
    expect,
  }) => {
    // Midday, so that both rows are in today's group whenever the spec runs.
    const now = new Date(2026, 11, 18, 12, 0, 0);
    const items: AgentSessionListItem[] = [
      makeItem("00000000-0000-4000-8000-000000000031", now, {
        title: "Just now",
      }),
      makeItem(
        "00000000-0000-4000-8000-000000000032",
        new Date(now.getTime() - 2 * 60 * 60 * 1000),
        { title: "Earlier", status: "running" },
      ),
    ];

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          listAssistantConversations: async () => ({
            items,
            hasMore: false,
          }),
        });
      }
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    const dateTime = alepha.inject(DateTimeProvider);
    await dateTime.travel(now.getTime() - dateTime.pause().valueOf());
    alepha.inject(Routes);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(ChatFeedHub);
    alepha.inject(MemberFeedHub);
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ capabilities: ["chat"] }),
    );
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <SidebarProvider>
          <AgentsSidebar />
        </SidebarProvider>
      </AlephaContext.Provider>,
    );

    await screen.findByText("Just now");
    const rowOf = (title: string) => screen.getByText(title).closest("li")!;

    const fresh = within(rowOf("Just now")).getByTestId("assistant-rail-age");
    expect(fresh.textContent).toBe("now");
    const earlier = within(rowOf("Earlier")).getByTestId("assistant-rail-age");
    expect(earlier.textContent).toBe("2h");
    // The full date rides along as the title.
    expect(earlier.querySelector("[title]")?.getAttribute("title")).toMatch(
      /\d{4}/,
    );
    // On the row too, which the pointer reaches while the age gives way to
    // the menu (#Q6941).
    expect(
      within(rowOf("Earlier"))
        .getByTestId("assistant-rail-conversation")
        .getAttribute("title"),
    ).toMatch(/\d{4}/);
    // The status dot stays beside the slot.
    expect(
      within(rowOf("Earlier")).getByTestId("assistant-rail-dot"),
    ).toBeTruthy();

    // One grid cell for both: hovering, focusing the row or opening the
    // menu hides the age and shows the trigger, with nothing moving.
    const trigger = within(rowOf("Earlier")).getByTestId(
      "assistant-rail-actions",
    );
    expect(earlier.parentElement).toBe(trigger.parentElement);
    for (const cls of ["col-start-1", "row-start-1"]) {
      expect(earlier.className).toContain(cls);
      expect(trigger.className).toContain(cls);
    }
    for (const state of ["group-hover/session", "group-focus-within/session"]) {
      expect(earlier.className).toContain(`${state}:opacity-0`);
      expect(trigger.className).toContain(`${state}:opacity-100`);
    }
    expect(earlier.className).toContain(
      "group-has-[[data-popup-open]]/session:opacity-0",
    );
    expect(trigger.className).toContain("data-popup-open:opacity-100");
  });
});
