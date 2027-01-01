import { DialogProvider, SidebarProvider, Toaster } from "@alepha/ui";
import { ChatFeedHub, ToolTrace } from "@lore/chat/web";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  BotConsent,
  AssistantSuggestionRegistry,
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
  JobChildCardRegistry,
  MemberFeedHub,
  pageCrumbAtom,
  SpeechRecognitionProvider,
} from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  $page,
  AlephaReactRouter,
  NestedView,
  ReactRouter,
} from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import AgentsLayout from "./AgentsLayout.tsx";
import AgentsPage from "./AgentsPage.tsx";
import AgentsSidebar from "./AgentsSidebar.tsx";
import { assistantStatusAtom } from "./assistantOpenAtom.ts";
import AssistantPanel from "./AssistantPanel.tsx";
import { AssistantRouter } from "./AssistantRouter.ts";
import { readAssistantRuntime } from "./assistantRuntime.ts";
import { publishAssistantRuntime } from "./assistantRuntime.ts";
import { clearSessionGroupOpenState } from "./groupAgentSessions.ts";

const ROOM_A = "00000000-0000-4000-8000-0000000000a1";
const ROOM_B = "00000000-0000-4000-8000-0000000000b2";
const ROOM_JOB = "00000000-0000-4000-8000-0000000000c3";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

const deferred = <T,>(): Deferred<T> => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

const makeSession = (title: string, agent = "lore") => ({
  agent,
  title,
  model: "claude-sonnet-4-6",
  availableModels: [],
  source: "read" as const,
  defaultSource: "read" as const,
  sourceOverride: null,
  modelOverride: null,
  skills: [],
  warm: false,
  activeStatus: "idle" as const,
});

/**
 * A sidebar button's classes, without the end padding a session row keeps for
 * its age or menu.
 */
const classesOf = (element: HTMLElement) =>
  [...element.classList].filter((it) => !/^pe-\d+$/.test(it)).sort();

/**
 * Agents mode session switching regression tests (#Q5667): verifies that when
 * `listChatMessages` resolves faster than `AssistantRouter`'s route loader,
 * clicking session B from session A transitions cleanly A -> B with no bounce
 * back to A, no duplicate `listChatMessages` fetch, and no redundant
 * `getAssistantStatus` round-trips within the same project.
 */
describe("AgentsNavigation (#Q5667)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    clearSessionGroupOpenState();
    publishAssistantRuntime(undefined);
    await alepha?.stop();
    alepha = undefined;
  });

  it("switches A -> B without bouncing back to A or fetching listChatMessages twice when the route loader is slower", async ({
    expect,
  }) => {
    const now = new Date().toISOString();
    const listMessageCalls: string[] = [];
    let statusCalls = 0;
    const pendingSessionLoaders = new Map<string, Deferred<unknown>[]>();

    const nextLoaderDeferred = (roomId: string) => {
      const d = deferred<unknown>();
      const list = pendingSessionLoaders.get(roomId) ?? [];
      list.push(d);
      pendingSessionLoaders.set(roomId, list);
      return d.promise;
    };

    const resolveSessionLoaders = async (roomId: string, title: string) => {
      const list = pendingSessionLoaders.get(roomId) ?? [];
      pendingSessionLoaders.delete(roomId);
      await act(async () => {
        for (const d of list) {
          d.resolve(makeSession(title));
        }
        await Promise.resolve();
      });
    };

    const project = projectFixture({
      id: 1,
      slug: "acme",
      title: "Acme",
      capabilities: ["chat"],
    });

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          getProjectBySlug: async () => ({
            ...project,
            member: undefined,
            quests: [],
          }),
          countInbox: async () => ({ count: 0 }),
          getAssistantStatus: async () => {
            statusCalls += 1;
            return {
              enabled: true,
              allowed: true,
              jobsEnabled: false,
              jobsAllowed: false,
            };
          },
          listBots: async () => [],
          listAssistantConversations: async () => ({
            items: [
              {
                id: ROOM_A,
                title: "Session Alpha",
                updatedAt: now,
                agent: "lore",
                status: "idle",
                warm: false,
                pinned: false,
              },
              {
                id: ROOM_B,
                title: "Session Beta",
                updatedAt: now,
                agent: "lore",
                status: "idle",
                warm: false,
                pinned: false,
              },
            ],
            hasMore: false,
          }),
          listChatMessages: async (args: { params: { roomId: string } }) => {
            const roomId = args.params.roomId;
            listMessageCalls.push(roomId);
            return {
              items: [
                {
                  id: `msg-${roomId}`,
                  roomId,
                  createdAt: now,
                  authorId: "u1",
                  body:
                    roomId === ROOM_A ? "Hello from Alpha" : "Hello from Beta",
                  mentions: [],
                  references: [],
                  reactions: [],
                  attachments: [],
                },
              ],
              hasMore: false,
            };
          },
          getAssistantSession: async (args: {
            query?: { roomId?: string };
          }) => {
            const roomId = args.query?.roomId;
            if (roomId && (roomId === ROOM_A || roomId === ROOM_B)) {
              return nextLoaderDeferred(roomId);
            }
            return makeSession("Lore");
          },
        });
      }
    }

    class TestRouter extends AssistantRouter {
      project = $page({
        name: "project",
        path: "/:projectSlug",
      });
      projectDashboard = $page({
        name: "projectDashboard",
        path: "/:projectSlug/dashboard",
        component: () => null,
      });
      override projectAgents = $page({
        name: "projectAgents",
        parent: this.project,
        path: "/sessions",
        component: () => null,
        loader: async () => this.gate(),
      }) as any;
      override projectAgentNew = $page({
        name: "projectAgentNew",
        parent: this.project,
        path: "/sessions/new",
        component: () => null,
        loader: async () => this.gate(),
      }) as any;
      override projectAgentConversation = $page({
        name: "projectAgentConversation",
        parent: this.project,
        path: "/sessions/:conversationId",
        schema: { params: z.object({ conversationId: z.text() }) },
        component: () => null,
        loader: async ({ params }) => this.gate(params.conversationId),
      }) as any;
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(ChatFeedHub)
      .with(ToolTrace)
      .with(MemberFeedHub)
      .with(ElementReferenceRegistry)
      .with(JobChildCardRegistry)
      .with(SpeechRecognitionProvider)
      .with(AssistantSuggestionRegistry);
    alepha.inject(TestRouter);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.store.set(currentUserAtom, {
      id: "00000000-0000-4000-8000-000000000001",
      email: "owner@example.app",
      name: "owner",
      roles: ["admin"],
    });
    alepha.store.set(currentProjectAtom, project);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const router = alepha.inject(ReactRouter);
    await router.push("/acme/sessions/new");

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <SidebarProvider>
            <AssistantPanel />
            <AgentsSidebar />
            <AgentsPage />
          </SidebarProvider>
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const ui = within(view.container);
    const rowA = await ui.findByText("Session Alpha");
    const rowB = await ui.findByText("Session Beta");
    const statusCallsBeforeClicks = statusCalls;
    expect(alepha.store.get(assistantStatusAtom)?.projectId).toBe(1);

    // On /sessions/new, + New session is the active item and no row is
    // (#Q5855), said to a screen reader only: it keeps its look (#Q6844).
    const newSession = ui.getByTestId("assistant-harness-new-session");
    expect(newSession.getAttribute("aria-current")).toBe("page");
    expect(classesOf(newSession)).not.toContain("bg-hover");
    expect(
      view.container.querySelectorAll(
        '[data-testid="assistant-rail-conversation"][aria-current="page"]',
      ).length,
    ).toBe(0);

    // 1. From /sessions/new, click session A while its route loader is slow.
    fireEvent.click(rowA);

    // Fast listChatMessages(A) resolves BEFORE getAssistantSession(A).
    await waitFor(() => {
      expect(ui.getAllByText("Hello from Alpha").length).toBeGreaterThan(0);
    });
    expect(listMessageCalls).toEqual([ROOM_A]);

    // Now the route loader for A finishes and commits /sessions/:ROOM_A.
    await resolveSessionLoaders(ROOM_A, "Session Alpha");
    await waitFor(() => {
      expect(router.pathname).toBe(`/acme/sessions/${ROOM_A}`);
    });
    expect(listMessageCalls).toEqual([ROOM_A]);
    // The breadcrumb ends with the short id, the tab keeps the name (#Q6710).
    await waitFor(() => {
      expect(alepha!.store.get(pageCrumbAtom)).toEqual({
        routeName: "projectAgentConversation",
        label: ROOM_A.slice(0, 8),
        title: "Session Alpha",
        onPage: true,
      });
    });

    // 2. Click session B while its route loader is held pending.
    fireEvent.click(rowB);

    // Fast listChatMessages(B) resolves BEFORE /sessions/:ROOM_B commits.
    await waitFor(() => {
      expect(ui.getAllByText("Hello from Beta").length).toBeGreaterThan(0);
    });
    const btnB = rowB.closest("button")!;
    const btnA = rowA.closest("button")!;
    expect(btnB.getAttribute("aria-current")).toBe("page");
    expect(btnA.getAttribute("aria-current")).toBeNull();
    // Opening a session moves the active state to its row (#Q5855).
    expect(newSession.getAttribute("aria-current")).toBeNull();
    expect(classesOf(newSession)).not.toContain("bg-hover");
    expect(btnB.hasAttribute("data-active")).toBe(true);
    // As tall as a session row (#Q5883), outlined (#Q5958).
    expect(classesOf(newSession)).toContain("h-8");
    expect(classesOf(btnA)).toContain("h-8");

    // Critical check: no bounce back to A while URL is still /sessions/:ROOM_A.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(ui.getAllByText("Hello from Beta").length).toBeGreaterThan(0);
    expect(btnB.getAttribute("aria-current")).toBe("page");
    expect(listMessageCalls).toEqual([ROOM_A, ROOM_B]);

    // Now the route loader for B finishes and commits /sessions/:ROOM_B.
    await resolveSessionLoaders(ROOM_B, "Session Beta");
    await waitFor(() => {
      expect(router.pathname).toBe(`/acme/sessions/${ROOM_B}`);
    });
    expect(ui.getAllByText("Hello from Beta").length).toBeGreaterThan(0);
    expect(btnB.getAttribute("aria-current")).toBe("page");

    // No duplicate listChatMessages(B), and no redundant getAssistantStatus on A -> B.
    expect(listMessageCalls).toEqual([ROOM_A, ROOM_B]);
    expect(statusCalls).toBe(statusCallsBeforeClicks);

    // 3. Clicking + New session from /sessions/:ROOM_B does not bounce back to B.
    fireEvent.click(ui.getByTestId("assistant-harness-new-session"));
    await waitFor(() => {
      expect(router.pathname).toBe("/acme/sessions/new");
    });
    expect(listMessageCalls).toEqual([ROOM_A, ROOM_B]);
    await waitFor(() => {
      expect(
        ui
          .getByTestId("assistant-harness-new-session")
          .getAttribute("aria-current"),
      ).toBe("page");
    });
    expect(btnB.getAttribute("aria-current")).toBeNull();
  });

  it("syncs selected agent when navigating by URL across agents while messages are in flight", async ({
    expect,
  }) => {
    const now = new Date().toISOString();
    const jobMessagesDeferred = deferred<{
      items: Array<{
        id: string;
        roomId: string;
        createdAt: string;
        authorId: string;
        body: string;
        mentions: [];
        references: [];
        reactions: [];
        attachments: [];
      }>;
      hasMore: boolean;
    }>();

    const project = projectFixture({
      id: 1,
      slug: "acme",
      title: "Acme",
      capabilities: ["chat", "prompts"],
    });

    class FakeLinkProvider extends LinkProvider {
      override client(): any {
        return virtualClientFake({
          getProjectBySlug: async () => ({
            ...project,
            member: undefined,
            quests: [],
          }),
          countInbox: async () => ({ count: 0 }),
          getAssistantStatus: async () => ({
            enabled: true,
            allowed: true,
            jobsEnabled: true,
            jobsAllowed: true,
          }),
          listBots: async () => [],
          listAssistantConversations: async (args: {
            query?: { all?: boolean };
          }) => ({
            // The sidebar asks for every bot's (#Q5958).
            items: args.query?.all
              ? [
                  {
                    id: ROOM_JOB,
                    title: "Nightly Job",
                    updatedAt: now,
                    agent: "runner",
                    status: "idle",
                    warm: false,
                    pinned: false,
                  },
                  {
                    id: ROOM_A,
                    title: "Session Alpha",
                    updatedAt: now,
                    agent: "lore",
                    status: "idle",
                    warm: false,
                    pinned: false,
                  },
                ]
              : [],
            hasMore: false,
          }),
          listChatMessages: async (args: { params: { roomId: string } }) => {
            if (args.params.roomId === ROOM_JOB) {
              return jobMessagesDeferred.promise;
            }
            return {
              items: [
                {
                  id: `msg-${args.params.roomId}`,
                  roomId: args.params.roomId,
                  createdAt: now,
                  authorId: "u1",
                  body: "Hello from Alpha",
                  mentions: [],
                  references: [],
                  reactions: [],
                  attachments: [],
                },
              ],
              hasMore: false,
            };
          },
          getAssistantSession: async (args: {
            query?: { roomId?: string; agentId?: string };
          }) => {
            if (
              args.query?.roomId === ROOM_JOB ||
              args.query?.agentId === "runner"
            ) {
              return makeSession("Nightly Job", "runner");
            }
            return makeSession("Session Alpha", "lore");
          },
        });
      }
    }

    class TestRouter extends AssistantRouter {
      project = $page({
        name: "project",
        path: "/:projectSlug",
      });
      projectDashboard = $page({
        name: "projectDashboard",
        path: "/:projectSlug/dashboard",
        component: () => null,
      });
      // The layout every Agents page is drawn by, as in the app (#Q5956).
      override agentsLayout = $page({
        name: "agentsLayout",
        parent: this.project,
        path: "/sessions",
        component: AgentsLayout,
      }) as any;
      override projectAgents = $page({
        name: "projectAgents",
        parent: this.agentsLayout,
        path: "/",
        component: () => null,
        loader: async () => this.gate(),
      }) as any;
      override projectAgentNew = $page({
        name: "projectAgentNew",
        parent: this.agentsLayout,
        path: "/new",
        component: () => null,
        loader: async () => this.gate(),
      }) as any;
      override projectAgentConversation = $page({
        name: "projectAgentConversation",
        parent: this.agentsLayout,
        path: "/:conversationId",
        schema: { params: z.object({ conversationId: z.text() }) },
        component: () => null,
        loader: async ({ params }) => this.gate(params.conversationId),
      }) as any;
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(ChatFeedHub)
      .with(ToolTrace)
      .with(MemberFeedHub)
      .with(ElementReferenceRegistry)
      .with(JobChildCardRegistry)
      .with(SpeechRecognitionProvider)
      .with(AssistantSuggestionRegistry);
    alepha.inject(TestRouter);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.store.set(currentUserAtom, {
      id: "00000000-0000-4000-8000-000000000001",
      email: "owner@example.app",
      name: "owner",
      roles: ["admin"],
    });
    alepha.store.set(currentProjectAtom, project);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const router = alepha.inject(ReactRouter);
    await router.push(`/acme/sessions/${ROOM_A}`);

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <SidebarProvider>
            <AssistantPanel />
            <AgentsSidebar />
            <NestedView />
          </SidebarProvider>
        </DialogProvider>
      </AlephaContext.Provider>,
    );

    const ui = within(view.container);
    await waitFor(() => {
      expect(ui.getAllByText("Hello from Alpha").length).toBeGreaterThan(0);
    });

    // Navigate directly by URL to a Job session while its messages are still pending.
    await act(async () => {
      await router.push(`/acme/sessions/${ROOM_JOB}`);
    });

    // The panel follows the Job bot from the route loader's session instead of
    // locking `syncedConversationRef` to the stale "lore" agent, and New stays
    // with the bot it was set to (#Q5958).
    await waitFor(() => {
      expect(readAssistantRuntime()?.selectedAgent?.id).toBe("runner");
    });
    expect(readAssistantRuntime()?.newAgent).toBeUndefined();
    expect(
      ui.getByTestId("assistant-harness-new-session").textContent,
    ).toContain("New session");

    // Resolving the job session messages displays its transcript cleanly.
    await act(async () => {
      jobMessagesDeferred.resolve({
        items: [
          {
            id: `msg-${ROOM_JOB}`,
            roomId: ROOM_JOB,
            createdAt: now,
            authorId: "u1",
            body: "Hello from Job",
            mentions: [],
            references: [],
            reactions: [],
            attachments: [],
          },
        ],
        hasMore: false,
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(ui.getAllByText("Hello from Job").length).toBeGreaterThan(0);
    });

    // New from the job's session is a chat with Lore, not a prompt run.
    fireEvent.click(ui.getByTestId("assistant-harness-new-session"));
    await waitFor(() => {
      expect(router.pathname).toBe("/acme/sessions/new");
      expect(readAssistantRuntime()?.selectedAgent).toBeUndefined();
    });

    // Opening the same session again is with its bot again.
    fireEvent.click(ui.getByText("Nightly Job").closest("button")!);
    await waitFor(() => {
      expect(router.pathname).toBe(`/acme/sessions/${ROOM_JOB}`);
      expect(readAssistantRuntime()?.selectedAgent?.id).toBe("runner");
    });
  });
});
