import { DialogProvider, SidebarProvider, Toaster } from "@alepha/ui";
import { ChatFeedHub, ToolTrace } from "@lore/chat/web";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  BotConsent,
  AssistantSuggestionRegistry,
  BrowserDownload,
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
  JobChildCardRegistry,
  MemberFeedHub,
  SpeechRecognitionProvider,
} from "@lore/core/web";
import { cleanup, render, waitFor, within } from "@testing-library/react";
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
import AgentsPage from "./AgentsPage.tsx";
import AssistantPanel from "./AssistantPanel.tsx";
import { AssistantRouter } from "./AssistantRouter.ts";
import { publishAssistantRuntime } from "./assistantRuntime.ts";
import { clearSessionGroupOpenState } from "./groupAgentSessions.ts";

const ROOM_JOB = "00000000-0000-4000-8000-0000000000c3";
const JOB_ID = "00000000-0000-4000-8000-0000000000d4";
const MACHINE = "00000000-0000-4000-8000-00000000a001";

/**
 * What a job waits on shows on its page (#Q6540): a command in the background
 * keeps running after the turn that started it ended.
 */
describe("AgentsPage, a job waiting on a background command (#Q6540)", () => {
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

  it("says what it waits on in the top bar, above the box and in the pane", async ({
    expect,
  }) => {
    const now = new Date().toISOString();
    const project = projectFixture({
      id: 1,
      slug: "acme",
      title: "Acme",
      capabilities: ["chat", "prompts"],
      permissions: ["machine:read"],
    });
    const hostJob = () => ({
      id: JOB_ID,
      projectId: 1,
      machineId: MACHINE,
      machineSlug: "server-1",
      kind: "agent",
      status: "running",
      input: { source: { mode: "write" } },
      queuedAt: now,
      startedAt: now,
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
          listChatAgents: async () => [],
          listAssistantConversations: async () => ({
            items: [
              {
                id: ROOM_JOB,
                title: "Nightly Job",
                updatedAt: now,
                agent: "runner",
                status: "running",
                warm: false,
                pinned: false,
              },
            ],
            hasMore: false,
          }),
          listChatMessages: async () => ({
            items: [
              {
                id: "msg-ask",
                roomId: ROOM_JOB,
                createdAt: now,
                authorId: "u1",
                body: "Run the nightly",
                mentions: [],
                references: [],
                reactions: [],
                attachments: [],
              },
              {
                id: "msg-run",
                roomId: ROOM_JOB,
                createdAt: now,
                agent: "runner",
                body: "The suite runs.",
                mentions: [],
                references: [],
                reactions: [],
                attachments: [],
                agentRun: {
                  status: "running",
                  jobId: JOB_ID,
                  startedAt: now,
                  tools: [
                    {
                      id: "t1",
                      name: "host_bash",
                      kind: "shell",
                      state: "running",
                      background: true,
                      target: "yarn vitest run",
                      startedAt: now,
                      at: 0,
                    },
                  ],
                  waits: [{ from: now }],
                },
              },
            ],
            hasMore: false,
          }),
          getAssistantSession: async () => ({
            agent: "runner",
            title: "Nightly Job",
            model: "claude-sonnet-4-6",
            availableModels: [],
            source: "read" as const,
            defaultSource: "read" as const,
            sourceOverride: null,
            modelOverride: null,
            skills: [],
            warm: false,
            activeStatus: "running" as const,
            jobId: JOB_ID,
            hostJob: { id: JOB_ID, status: "running" as const, queuedAt: now },
          }),
          getJob: async () => hostJob(),
          listMachines: async () => ({
            items: [
              {
                id: MACHINE,
                slug: "server-1",
                online: true,
                modules: ["runners"],
                summary: {
                  jobs: {
                    width: { write: 1, read: 2, chat: 4 },
                    running: { write: 1, read: 0, chat: 0 },
                    queued: 1,
                  },
                },
              },
            ],
          }),
          listProjectJobs: async () => ({ items: [hostJob()] }),
        });
      }
    }

    class TestRouter extends AssistantRouter {
      project = $page({ name: "project", path: "/:projectSlug" });
      override projectAgentConversation = $page({
        name: "projectAgentConversation",
        parent: this.project,
        path: "/sessions/:conversationId",
        schema: { params: z.object({ conversationId: z.text() }) },
        component: AgentsPage,
        loader: async ({ params }) => this.gate(params.conversationId),
      }) as any;
    }

    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaReact)
      .with(BrowserDownload)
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
    await alepha.inject(ReactRouter).push(`/acme/sessions/${ROOM_JOB}`);

    const view = render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <SidebarProvider>
            {/* It publishes the runtime the page reads. */}
            <AssistantPanel />
            <NestedView />
          </SidebarProvider>
        </DialogProvider>
      </AlephaContext.Provider>,
    );
    const ui = within(view.container);

    const header = await waitFor(() => ui.getByTestId("session-live-header"));
    expect(header.dataset.phase).toBe("waiting");
    expect(header.textContent).toContain("Waiting on tests");

    const strip = ui.getByTestId("session-live-strip");
    expect(strip.textContent).toContain("Waiting on tests");
    expect(strip.textContent).toContain("yarn vitest run");

    const row = ui.getByTestId("session-running-step");
    expect(row.textContent).toContain("yarn vitest run");
    expect(ui.queryByText("Thinking…")).toBeNull();
    // Its run of steps still works, though text follows it.
    expect(ui.getByTestId("ai-chat-tool-trace-activity").textContent).toContain(
      "Running 1 in background",
    );
  });
});
