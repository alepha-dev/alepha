import { DialogProvider, SidebarProvider, Toaster } from "@alepha/ui";
import { ChatFeedHub, ToolTrace } from "@lore/chat/web";
import { HOST_JOB_CHANGED } from "@lore/core/schemas";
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
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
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
 * The Agents page swaps a queued job's "Waiting for a slot" card for its
 * transcript once the job runs (#Q5812, #Q5827): the job's own `job.changed`
 * frame reads the job and the session again, and the card goes.
 */
describe("AgentsPage, a queued Job session (#Q5827)", () => {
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

  it("drops the queued card for the transcript when the job starts", async ({
    expect,
  }) => {
    const now = new Date().toISOString();
    let status: "queued" | "running" = "queued";
    let sent = false;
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
      status,
      input: { source: { mode: "write" } },
      queuedAt: now,
      ...(sent
        ? { awaitsMachine: true }
        : status === "running"
          ? { startedAt: now }
          : {}),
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
                body: "",
                mentions: [],
                references: [],
                reactions: [],
                attachments: [],
                agentRun: { status: "running", jobId: JOB_ID, tools: [] },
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
            hostJob: {
              id: JOB_ID,
              status,
              queuedAt: now,
              ...(sent ? { awaitsMachine: true } : {}),
            },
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

    await waitFor(() => expect(ui.getByTestId("job-queued-card")).toBeTruthy());
    expect(ui.getByTestId("job-queued-reason").textContent).toBe(
      "On server-1, whose write lane is full (1 of 1 running): it starts when one ends.",
    );

    // Sent to its machine, which has not picked it up (#Q6536): the card
    // stays, and says so.
    status = "running";
    sent = true;
    await act(async () => {
      alepha!.inject(MemberFeedHub).publish({
        kind: HOST_JOB_CHANGED,
        data: { projectId: 1, jobId: JOB_ID, status: "running" },
      });
    });
    await waitFor(() =>
      expect(ui.getByTestId("job-queued-reason").textContent).toBe(
        "Sent to server-1, which has not picked it up yet: it starts once it does.",
      ),
    );

    // The job starts: Lore sends its frame, and the page reads it again.
    sent = false;
    await act(async () => {
      alepha!.inject(MemberFeedHub).publish({
        kind: HOST_JOB_CHANGED,
        data: { projectId: 1, jobId: JOB_ID, status: "running" },
      });
    });

    await waitFor(() => expect(ui.queryByTestId("job-queued-card")).toBeNull());
    expect(ui.getAllByText("Run the nightly").length).toBeGreaterThan(0);
  });
});
