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
import type { ReactElement } from "react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import type { AssistantComposerProps } from "./AssistantComposer.tsx";
import { assistantOpenAtom } from "./assistantOpenAtom.ts";
import AssistantPanel from "./AssistantPanel.tsx";
import {
  type AssistantRuntimeSnapshot,
  publishAssistantRuntime,
  useAssistantRuntime,
} from "./assistantRuntime.ts";

/**
 * What is picked for a new session goes with its first message (#Q6477), and
 * Read-write can only be picked before it: a message that was not sent leaves
 * the choice where it was.
 */
describe("AssistantPanel, what is picked for a new session", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha;
  let runtime: AssistantRuntimeSnapshot | undefined;
  let sent: unknown[] = [];
  let hosts: unknown[] = [];
  let reads: unknown[] = [];
  let bodies: any[] = [];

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
        getAssistantSession: async (input: any) => ({
          ...(reads.push(input.query.hostId) && {}),
          agent: "lore",
          machineId: input.query.hostId ?? "m1",
          availableModels: [],
          source: "read",
          defaultSource: "read",
          skills: [],
          warm: false,
        }),
        sendAssistantMessage: async (input: any) => {
          sent.push(input.body.sourceOverride);
          hosts.push(input.body.hostOverride);
          bodies.push(input.body);
          throw new Error("Lore is away");
        },
      });
    }
  }

  const Runtime = () => {
    runtime = useAssistantRuntime();
    return null;
  };

  beforeEach(async () => {
    sent = [];
    hosts = [];
    reads = [];
    bodies = [];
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
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 1,
        slug: "acme",
        title: "Acme",
        capabilities: ["chat"],
        permissions: ["project:read", "machine:read", "quest:update"],
      }),
    );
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

  it("keeps Read-write when the first message is not sent", async ({
    expect,
  }) => {
    await waitFor(() => expect(runtime?.available).toBe(true));
    // The composer is drawn by the page: what the panel hands it is enough.
    const composer = () =>
      (
        runtime!.panelProps.renderComposer!(
          {} as never,
        ) as ReactElement<AssistantComposerProps>
      ).props;
    act(() => composer().onSelectSource!("write"));
    await waitFor(() => expect(runtime?.effectiveSource).toBe("write"));

    const send = () =>
      act(async () => {
        composer().onSendWithFiles!("Fix it", []);
      });
    await send();
    await waitFor(() => expect(sent).toEqual(["write"]));
    await waitFor(() => expect(runtime?.chat.error).toBeTruthy());
    await waitFor(() => expect(runtime?.effectiveSource).toBe("write"));
    await send();
    await waitFor(() => expect(sent).toEqual(["write", "write"]));
  });

  it("reads the session of the machine picked, drops the model picked before it, and sends both (#Q6746)", async ({
    expect,
  }) => {
    await waitFor(() => expect(runtime?.available).toBe(true));
    const composer = () =>
      (
        runtime!.panelProps.renderComposer!(
          {} as never,
        ) as ReactElement<AssistantComposerProps>
      ).props;
    // Its session is read once the assistant is open.
    act(() => void alepha.store.set(assistantOpenAtom, true));
    await waitFor(() => expect(composer().session).toBeTruthy());
    act(() => composer().onSelectModel!("claude-haiku-5-5"));
    act(() => composer().onSelectMachine!("m2"));
    await waitFor(() => expect(reads.at(-1)).toBe("m2"));
    // The pills stay while the picked machine's session is read.
    expect(composer().session).toBeTruthy();
    expect(composer().draftOverrides).toEqual({
      hostOverride: "m2",
      modelOverride: undefined,
    });

    await act(async () => {
      composer().onSendWithFiles!("Fix it", []);
    });
    await waitFor(() => expect(hosts).toEqual(["m2"]));
    await waitFor(() => expect(runtime?.chat.error).toBeTruthy());
    expect(composer().draftOverrides?.hostOverride).toBe("m2");
  });

  it("sends the picked agent with the machine it is on, and drops it with the machine (#Q6842)", async ({
    expect,
  }) => {
    await waitFor(() => expect(runtime?.available).toBe(true));
    const composer = () =>
      (
        runtime!.panelProps.renderComposer!(
          {} as never,
        ) as ReactElement<AssistantComposerProps>
      ).props;
    act(() => void alepha.store.set(assistantOpenAtom, true));
    await waitFor(() => expect(composer().session).toBeTruthy());

    act(() => composer().onSelectModel!("gemini-4", "antigravity"));
    await act(async () => {
      composer().onSendWithFiles!("Fix it", []);
    });
    // No machine was picked: the project has one, which the session names.
    await waitFor(() =>
      expect(bodies.at(-1)).toMatchObject({
        hostOverride: "m1",
        agentOverride: "antigravity",
        modelOverride: "gemini-4",
      }),
    );
    await waitFor(() => expect(runtime?.chat.error).toBeTruthy());

    act(() => composer().onSelectMachine!("m2"));
    expect(composer().draftOverrides).toEqual({ hostOverride: "m2" });
  });
});
