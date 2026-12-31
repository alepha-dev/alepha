import { DialogProvider, SidebarProvider } from "@alepha/ui";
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
  screen,
  waitFor,
} from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaDateTime, DateTimeProvider } from "alepha/datetime";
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
import { rememberAssistantAgent } from "./assistantAgentChoice.ts";
import AssistantPanel from "./AssistantPanel.tsx";
import { AssistantRouter } from "./AssistantRouter.ts";
import { publishAssistantRuntime } from "./assistantRuntime.ts";

const DESIGNER = "00000000-0000-4000-8000-0000000000b1";
const OFFLINE = {
  code: "host_offline" as const,
  reason:
    'Agent host "atlas" is offline right now: start it again, or choose another machine.',
};
const NO_ACCOUNT = {
  code: "no_account" as const,
  reason: "This project has no default agent account for chat.",
};

/**
 * Runs what repeats on a period now, `travel()` leaving intervals alone.
 */
class TickingDateTimeProvider extends DateTimeProvider {
  public async runEvery(seconds: number) {
    const due = this.intervals.filter((it) => it.duration === seconds * 1000);
    await Promise.all(due.map((it) => it.run()));
    return due.length;
  }
}

/**
 * The New page of the Bots mode by what `getAssistantStatus` answers
 * (#Q6607, feedback #P2866): with no working engine Lore left every menu and
 * a job bot took its place, without a word.
 */
describe("Agents page, by the state of the bot engine (#Q6607)", () => {
  let alepha: Alepha | undefined;
  let status: Record<string, unknown>;
  let sessionUnavailable: { code: string; reason: string } | undefined;
  let sent = 0;

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    sent = 0;
    sessionUnavailable = undefined;
    globalThis.localStorage?.clear();
  });

  afterEach(async () => {
    cleanup();
    publishAssistantRuntime(undefined);
    await alepha?.stop();
    alepha = undefined;
  });

  class FakeLinkProvider extends LinkProvider {
    override client(): any {
      const builtin = (handle: string, name: string) => ({
        id: handle,
        handle,
        name,
        builtin: true,
        mode: handle === "lore" ? "interactive" : "job",
      });
      return virtualClientFake({
        countInbox: async () => ({ count: 0 }),
        getAssistantStatus: async () => ({
          jobsEnabled: true,
          jobsAllowed: true,
          ...status,
        }),
        listBots: async () => ({
          enabled: true,
          items: [
            builtin("lore", "Lore"),
            builtin("runner", "Runner"),
            builtin("triager", "Triager"),
            { id: DESIGNER, handle: "designer", name: "Designer" },
          ],
        }),
        listPrompts: async () => ({ items: [] }),
        listPromptHosts: async () => ({ hosts: [] }),
        listAssistantConversations: async () => ({ items: [], hasMore: false }),
        listChatMessages: async () => ({ items: [], hasMore: false }),
        sendAssistantMessage: async () => {
          sent++;
          return {};
        },
        getAssistantSession: async (args: {
          query?: { agentId?: string };
        }) => ({
          agent: args.query?.agentId ?? "lore",
          ...(sessionUnavailable ? { unavailable: sessionUnavailable } : {}),
          model: "default",
          availableModels: [],
          source: "none",
          defaultSource: "none",
          sourceOverride: null,
          modelOverride: null,
          skills: [],
          warm: false,
          activeStatus: "idle",
        }),
      });
    }
  }

  class TestRouter extends AssistantRouter {
    project = $page({ name: "project", path: "/:projectSlug" });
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
    }) as any;
    projectSettingsMachines = $page({
      name: "projectSettingsMachines",
      parent: this.project,
      path: "/settings/machines",
      component: () => null,
    });
    projectSettingsAccounts = $page({
      name: "projectSettingsAccounts",
      parent: this.project,
      path: "/settings/accounts",
      component: () => null,
    });
    projectSettingsBot = $page({
      name: "projectSettingsBot",
      parent: this.project,
      path: "/settings/bots/:botId",
      schema: { params: z.object({ botId: z.text() }) },
      component: () => null,
    });
  }

  const mount = async (
    permissions = ["project:read", "machine:read", "account:read"],
  ) => {
    alepha = Alepha.create()
      .with({ provide: DateTimeProvider, use: TickingDateTimeProvider })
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
      email: "member@example.app",
      name: "member",
      roles: ["user"],
    });
    alepha.store.set(
      currentProjectAtom,
      projectFixture({
        id: 1,
        slug: "acme",
        title: "Acme",
        capabilities: ["prompts"],
        permissions,
      }),
    );
    alepha.inject(BotConsent);
    alepha.inject(BrowserDownload);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    await alepha.inject(ReactRouter).push("/acme/sessions/new");
    render(
      <AlephaContext.Provider value={alepha}>
        <DialogProvider>
          <SidebarProvider>
            <AssistantPanel />
            <AgentsSidebar />
            <AgentsPage />
          </SidebarProvider>
        </DialogProvider>
      </AlephaContext.Provider>,
    );
  };

  const bots = async () => {
    fireEvent.click(await screen.findByTestId("agents-bot-menu"));
    await screen.findByText("Designer");
    return screen
      .getAllByTestId("agents-bot-option")
      .map((it) => it.textContent);
  };
  const box = () =>
    screen
      .getByTestId("ai-chat-composer")
      .querySelector("textarea") as HTMLTextAreaElement;

  it("says why Lore cannot answer, with its settings, and sends nothing", async ({
    expect,
  }) => {
    status = { enabled: false, allowed: false, unavailable: OFFLINE };
    sessionUnavailable = OFFLINE;
    await mount();

    const notice = await screen.findByTestId("assistant-unavailable");
    expect(notice.textContent).toBe(`${OFFLINE.reason} Machine settings`);
    expect(
      screen.getByTestId("assistant-unavailable-settings").getAttribute("href"),
    ).toBe("/acme/settings/machines");
    expect(screen.getByTestId("assistant-harness-empty").textContent).toContain(
      "What should Lore do?",
    );
    expect(
      screen.getByTestId("assistant-harness-new-session").textContent,
    ).toBe("New session");

    expect(box().disabled).toBe(true);
    fireEvent.change(box(), { target: { value: "Hello" } });
    fireEvent.keyDown(box(), { key: "Enter" });
    expect(sent).toBe(0);

    expect(await bots()).toEqual(["Lore", "Runner", "Triager", "Designer"]);
  });

  it("opens the box again once the machine is back, the page left open", async ({
    expect,
  }) => {
    status = { enabled: false, allowed: false, unavailable: OFFLINE };
    sessionUnavailable = OFFLINE;
    await mount();
    await screen.findByTestId("assistant-unavailable");
    expect(box().disabled).toBe(true);

    status = { enabled: true, allowed: true };
    sessionUnavailable = undefined;
    const time = alepha!.inject(DateTimeProvider) as TickingDateTimeProvider;
    // The session, and the status the rest of the page reads.
    let asked = 0;
    await act(async () => {
      asked = await time.runEvery(15);
    });
    expect(asked).toBe(2);
    await waitFor(() => expect(box().disabled).toBe(false));
    expect(screen.queryByTestId("assistant-unavailable")).toBeNull();
    // Nothing to wait for any more: it stops asking.
    await waitFor(async () => expect(await time.runEvery(15)).toBe(0));
  });

  it("names the account settings, and whom to ask without the right to open them", async ({
    expect,
  }) => {
    status = { enabled: false, allowed: false, unavailable: NO_ACCOUNT };
    sessionUnavailable = NO_ACCOUNT;
    await mount(["project:read", "machine:read"]);
    const notice = await screen.findByTestId("assistant-unavailable");
    expect(notice.textContent).toBe(
      `${NO_ACCOUNT.reason} Ask a project administrator to fix it.`,
    );
    expect(notice.querySelector("a")).toBeNull();
  });

  it("follows the session read last: a bot whose own machine answers is not held", async ({
    expect,
  }) => {
    status = { enabled: false, allowed: false, unavailable: OFFLINE };
    rememberAssistantAgent(1, DESIGNER);
    await mount();
    await waitFor(() =>
      expect(
        screen.getByTestId("assistant-harness-empty").textContent,
      ).toContain("What should Designer do?"),
    );
    await waitFor(() => expect(box().disabled).toBe(false));
    expect(screen.queryByTestId("assistant-unavailable")).toBeNull();
  });

  it("opens on Lore with a working engine, its box open and no notice", async ({
    expect,
  }) => {
    status = { enabled: true, allowed: true };
    await mount();
    await waitFor(() =>
      expect(
        screen.getByTestId("assistant-harness-empty").textContent,
      ).toContain("What should Lore do?"),
    );
    expect(box().disabled).toBe(false);
    expect(screen.queryByTestId("assistant-unavailable")).toBeNull();
    expect(await bots()).toEqual(["Lore", "Runner", "Triager", "Designer"]);
  });

  it("keeps a job bot picked before, the engine missing", async ({
    expect,
  }) => {
    status = { enabled: false, allowed: false, unavailable: OFFLINE };
    rememberAssistantAgent(1, "triager");
    await mount();
    await waitFor(() =>
      expect(
        screen.getByTestId("agents-bot-menu").getAttribute("aria-label"),
      ).toBe("Choose who answers: Triager"),
    );
    expect(
      screen.getByTestId("assistant-harness-new-session").textContent,
    ).toBe("Run prompt");
    expect(screen.queryByTestId("assistant-unavailable")).toBeNull();
  });

  it("leaves a member without ai:chat with the job bots, the first by default", async ({
    expect,
  }) => {
    status = { enabled: true, allowed: false, reason: "role" };
    await mount();
    await waitFor(() =>
      expect(
        screen.getByTestId("agents-bot-menu").getAttribute("aria-label"),
      ).toBe("Choose who answers: Runner"),
    );
    fireEvent.click(screen.getByTestId("agents-bot-menu"));
    await screen.findAllByTestId("agents-bot-option");
    expect(
      screen.getAllByTestId("agents-bot-option").map((it) => it.textContent),
    ).toEqual(["Runner", "Triager"]);
  });
});
