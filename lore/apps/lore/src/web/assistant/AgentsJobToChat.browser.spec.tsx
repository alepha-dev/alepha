import { DialogProvider, SidebarProvider, Toaster } from "@alepha/ui";
import { ChatFeedHub, ToolTrace } from "@lore/chat/web";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  AssistantSuggestionRegistry,
  BotConsent,
  BrowserDownload,
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
  JobChildCardRegistry,
  MemberFeedHub,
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
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import AgentsPage from "./AgentsPage.tsx";
import AgentsSidebar from "./AgentsSidebar.tsx";
import AssistantPanel from "./AssistantPanel.tsx";
import { AssistantRouter } from "./AssistantRouter.ts";
import {
  publishAssistantRuntime,
  readAssistantRuntime,
} from "./assistantRuntime.ts";
import { useJobSummaryCards } from "./cards/useJobSummaryCards.tsx";
import { clearSessionGroupOpenState } from "./groupAgentSessions.ts";

const CHAT = "00000000-0000-4000-8000-0000000000a1";
const JOB = "00000000-0000-4000-8000-0000000000c3";
const CHAT_TURN = "00000000-0000-4000-8000-0000000000d1";
const RUN = "00000000-0000-4000-8000-0000000000d2";
// Today, whatever the day: the sidebar groups the sessions by day.
const NOW = new Date().toISOString();

const hostJob = (id: string, status: "succeeded" | "running") => ({
  id,
  projectId: 1,
  kind: "agent",
  status,
  queuedAt: NOW,
  startedAt: NOW,
  ...(status === "succeeded" ? { endedAt: NOW } : {}),
  input: { kind: "agent" },
});

const session = (roomId: string | undefined) => ({
  agent: roomId === JOB ? "runner" : "lore",
  title: roomId === JOB ? "Nightly Job" : "Plain Chat",
  model: "claude-sonnet-5-6",
  availableModels: [],
  source: "read" as const,
  defaultSource: "read" as const,
  sourceOverride: null,
  modelOverride: null,
  skills: [],
  warm: false,
  activeStatus: roomId === JOB ? ("running" as const) : ("idle" as const),
  // A plain chat's session names the host job of its last turn, no more.
  ...(roomId === CHAT ? { jobId: CHAT_TURN } : {}),
  ...(roomId === JOB
    ? {
        jobId: RUN,
        hostJob: {
          id: RUN,
          status: "running" as const,
          queuedAt: NOW,
          canSteer: true,
          steerPermission: "machine:update",
        },
      }
    : {}),
});

/**
 * Going from a job's session to a plain chat and back while the route's
 * loader is slow (#Q6625, feedback #P2869): the chat's messages show first,
 * and until the loader answered the page took the chat for a job's session.
 * It drew the host job of the chat's last turn as a "Job done" card.
 */
describe("Agents page, from a job's session to a chat (#Q6625)", () => {
  let alepha: Alepha | undefined;
  // Held back while set: what the route's loader waits on.
  let hold: Promise<void> | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    hold = undefined;
    globalThis.localStorage?.clear();
  });

  afterEach(async () => {
    cleanup();
    clearSessionGroupOpenState();
    publishAssistantRuntime(undefined);
    await alepha?.stop();
    alepha = undefined;
  });

  class FakeLinkProvider extends LinkProvider {
    override client(): any {
      const row = (id: string, title: string, agent: string) => ({
        id,
        title,
        updatedAt: NOW,
        agent,
        status: "idle",
        warm: false,
        pinned: false,
        ...(id === JOB ? { hostJobId: RUN, jobStatus: "running" } : {}),
      });
      return virtualClientFake({
        countInbox: async () => ({ count: 0 }),
        getAssistantStatus: async () => ({
          enabled: true,
          allowed: true,
          jobsEnabled: true,
          jobsAllowed: true,
        }),
        listBots: async () => [],
        listPrompts: async () => ({ items: [] }),
        listPromptHosts: async () => ({ hosts: [] }),
        listAssistantConversations: async () => ({
          items: [
            row(CHAT, "Plain Chat", "lore"),
            row(JOB, "Nightly Job", "runner"),
          ],
          hasMore: false,
        }),
        listChatMessages: async (args: { params: { roomId: string } }) => ({
          items: [
            {
              id: `msg-${args.params.roomId}`,
              roomId: args.params.roomId,
              createdAt: NOW,
              authorId: "u1",
              body:
                args.params.roomId === JOB
                  ? "Hello from Job"
                  : "Hello from Chat",
              mentions: [],
              references: [],
              reactions: [],
              attachments: [],
            },
          ],
          hasMore: false,
        }),
        getAssistantSession: async (args: { query?: { roomId?: string } }) =>
          session(args.query?.roomId),
        getJob: async (args: { params: { jobId: string } }) =>
          hostJob(
            args.params.jobId,
            args.params.jobId === RUN ? "running" : "succeeded",
          ),
        listCiRuns: async () => ({ items: [] }),
      });
    }
  }

  class TestRouter extends AssistantRouter {
    project = $page({ name: "project", path: "/:projectSlug" });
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
    }) as any;
    override projectAgentNew = $page({
      name: "projectAgentNew",
      parent: this.project,
      path: "/sessions/new",
      component: () => null,
    }) as any;
    override projectAgentConversation = $page({
      name: "projectAgentConversation",
      parent: this.project,
      path: "/sessions/:conversationId",
      schema: { params: z.object({ conversationId: z.text() }) },
      component: () => null,
      loader: async () => {
        await hold;
        return {};
      },
    }) as any;
  }

  const mount = async () => {
    const project = projectFixture({
      id: 1,
      slug: "acme",
      title: "Acme",
      capabilities: ["chat", "prompts"],
    });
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
    // The card itself, as `LoreAssistantShell` registers it.
    alepha.inject(JobChildCardRegistry).register({
      key: "job-summary",
      order: 100,
      useCards: useJobSummaryCards,
    });
    alepha.store.set(currentUserAtom, {
      id: "00000000-0000-4000-8000-000000000001",
      email: "owner@example.app",
      name: "owner",
      roles: ["admin"],
    });
    alepha.store.set(currentProjectAtom, project);
    alepha.inject(BotConsent);
    alepha.inject(BrowserDownload);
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
    return { router, view, ui: within(view.container) };
  };

  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

  it("never draws the chat's last turn as a job, and shows the job's own controls again", async ({
    expect,
  }) => {
    const { router, view, ui } = await mount();
    const open = async (title: string, body: string, roomId: string) => {
      fireEvent.click((await ui.findByText(title)).closest("button")!);
      await waitFor(() => {
        expect(ui.getAllByText(body).length).toBeGreaterThan(0);
        expect(router.pathname).toBe(`/acme/sessions/${roomId}`);
      });
      await settle();
    };

    // The chat, whose session is then in the cache, then the job's.
    await open("Plain Chat", "Hello from Chat", CHAT);
    expect(ui.queryByTestId("job-summary-card")).toBeNull();
    await open("Nightly Job", "Hello from Job", JOB);
    expect(ui.queryAllByTestId("job-session-actions")).toHaveLength(1);

    // The chat again, its loader held back. Every frame is watched, not only
    // the one it settles on.
    const seen: string[] = [];
    const observer = new MutationObserver(() => {
      if (!view.container.textContent?.includes("Hello from Chat")) return;
      for (const id of [
        "job-summary-card",
        "job-session-actions",
        "job-session-operational",
      ]) {
        if (ui.queryByTestId(id)) seen.push(id);
      }
    });
    observer.observe(view.container, { childList: true, subtree: true });
    let release!: () => void;
    hold = new Promise((resolve) => {
      release = resolve;
    });
    fireEvent.click(ui.getByText("Plain Chat").closest("button")!);
    await waitFor(() => {
      expect(ui.getAllByText("Hello from Chat").length).toBeGreaterThan(0);
    });
    await settle();
    expect(router.pathname).toBe(`/acme/sessions/${JOB}`);
    expect(seen).toEqual([]);
    expect(readAssistantRuntime()?.selectedAgent).toBeUndefined();
    await act(async () => release());
    await waitFor(() => {
      expect(router.pathname).toBe(`/acme/sessions/${CHAT}`);
    });
    await settle();
    observer.disconnect();
    expect(seen).toEqual([]);

    // The other way, held back too: the job's controls do not wait for it.
    hold = new Promise((resolve) => {
      release = resolve;
    });
    fireEvent.click(ui.getByText("Nightly Job").closest("button")!);
    await waitFor(() => {
      expect(ui.getAllByText("Hello from Job").length).toBeGreaterThan(0);
      expect(ui.queryAllByTestId("job-session-actions")).toHaveLength(1);
    });
    expect(router.pathname).toBe(`/acme/sessions/${CHAT}`);
    expect(readAssistantRuntime()?.selectedAgent?.id).toBe("runner");
    await act(async () => release());
  });

  it("opens the launcher on /sessions/new with a job-mode bot picked", async ({
    expect,
  }) => {
    const { ui } = await mount();
    expect(ui.queryByTestId("job-prompt-launcher")).toBeNull();
    await act(async () => readAssistantRuntime()?.selectAgent("runner"));
    await ui.findByTestId("job-prompt-launcher");
  });
});
