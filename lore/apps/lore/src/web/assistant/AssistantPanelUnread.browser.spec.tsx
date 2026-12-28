import { DialogProvider, SidebarProvider, Toaster } from "@alepha/ui";
import type { ChatMessageResource } from "@lore/chat/schemas";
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
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import { assistantActivityAtom } from "./assistantOpenAtom.ts";
import AssistantPanel from "./AssistantPanel.tsx";
import {
  type AssistantRuntimeSnapshot,
  publishAssistantRuntime,
  useAssistantRuntime,
} from "./assistantRuntime.ts";

const ROOM = "00000000-0000-4000-8000-0000000000c3";
const NOW = "2026-12-23T10:00:00.000Z";

/**
 * The unread dot belongs to the project whose answer landed (#Q6179): the
 * card is closed throughout, and the reader changes project.
 */
describe("AssistantPanel, the unread answer of another project", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha;
  let runtime: AssistantRuntimeSnapshot | undefined;

  const project = (id: number) =>
    projectFixture({
      id,
      slug: `project-${id}`,
      title: `Project ${id}`,
      capabilities: ["chat"],
    });

  const answer = (status: "running" | "done"): ChatMessageResource => ({
    id: "00000000-0000-4000-8000-0000000000a1",
    roomId: ROOM,
    createdAt: NOW,
    agent: "lore",
    body: status === "done" ? "Finished" : "",
    mentions: [],
    references: [],
    reactions: [],
    attachments: [],
    agentRun: {
      status,
      mentionerId: "00000000-0000-4000-8000-000000000001",
      tools: [],
    },
  });

  class FakeLinkProvider extends LinkProvider {
    override client(): any {
      return virtualClientFake({
        getAssistantStatus: async () => ({
          enabled: true,
          allowed: true,
          jobsEnabled: false,
          jobsAllowed: false,
        }),
        listChatAgents: async () => [],
        listAssistantConversations: async () => ({ items: [], hasMore: false }),
        listChatMessages: async () => ({
          items: [answer("running")],
          hasMore: false,
        }),
        getAssistantSession: async () => ({
          agent: "lore",
          availableModels: [],
          source: "read",
          defaultSource: "read",
          skills: [],
          warm: true,
          activeStatus: "running",
        }),
      });
    }
  }

  const Runtime = () => {
    runtime = useAssistantRuntime();
    return null;
  };

  beforeEach(async () => {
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
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.store.set(currentUserAtom, {
      id: "00000000-0000-4000-8000-000000000001",
      email: "owner@example.app",
      name: "owner",
      roles: ["admin"],
    });
    alepha.store.set(currentProjectAtom, project(1));
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <Toaster />
          <SidebarProvider>
            <AssistantPanel />
            <Runtime />
          </SidebarProvider>
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  });

  afterEach(async () => {
    cleanup();
    publishAssistantRuntime(undefined);
    runtime = undefined;
    await alepha.stop();
  });

  const activity = () => alepha.store.get(assistantActivityAtom);

  const answering = async (expect: any) => {
    await waitFor(() => expect(runtime?.available).toBe(true));
    await act(async () => {
      await runtime!.chat.open(ROOM);
    });
    await waitFor(() => expect(activity()).toBe("running"));
  };

  const switchTo = async (id: number) => {
    await act(async () => {
      alepha.store.set(currentProjectAtom, project(id));
    });
  };

  const land = async () => {
    await act(async () => {
      alepha.inject(ChatFeedHub).publish({
        type: "message.updated",
        projectId: 1,
        roomId: ROOM,
        message: answer("done"),
      });
    });
  };

  it("shows no dot on the project opened while the agent answers in another", async ({
    expect,
  }) => {
    await answering(expect);
    await switchTo(2);
    await waitFor(() => expect(runtime?.project.id).toBe(2));
    await waitFor(() => expect(activity()).toBe("idle"));
    // Nor when that answer lands.
    await land();
    expect(activity()).toBe("idle");
  });

  it("keeps an unread answer to its own project", async ({ expect }) => {
    await answering(expect);
    await land();
    await waitFor(() => expect(activity()).toBe("unread"));
    await switchTo(2);
    await waitFor(() => expect(runtime?.project.id).toBe(2));
    await waitFor(() => expect(activity()).toBe("idle"));
  });
});
