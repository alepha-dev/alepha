import { DialogProvider, SidebarProvider } from "@alepha/ui";
import { ChatFeedHub, ChatShell, ToolTrace } from "@lore/chat/web";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  AssistantSuggestionRegistry,
  BotConsent,
  BrowserDownload,
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
  MemberFeedHub,
  ProjectLoaderRegistry,
  ProjectShellRegistry,
  SpeechRecognitionProvider,
} from "@lore/core/web";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Alepha, z } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact, useStore } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { $page, AlephaReactRouter, ReactRouter } from "alepha/react/router";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, beforeEach, describe, it } from "vitest";

import { AppI18n } from "../AppI18n.ts";
import { assistantStatusAtom } from "./assistantOpenAtom.ts";
import AssistantPanel from "./AssistantPanel.tsx";
import { AssistantProjectLoader } from "./AssistantProjectLoader.ts";
import { AssistantRouter } from "./AssistantRouter.ts";
import { publishAssistantRuntime } from "./assistantRuntime.ts";
import { LoreAssistantShell } from "./LoreAssistantShell.ts";

const YES = {
  enabled: true,
  allowed: true,
  jobsEnabled: true,
  jobsAllowed: true,
};
const NO = {
  enabled: false,
  allowed: false,
  jobsEnabled: false,
  jobsAllowed: false,
};

/**
 * The sidebar's Bots tab while `getAssistantStatus` is on its way (#Q6836):
 * it came 200 ms after Project and Chat, and pushed them aside.
 */
describe("the Bots tab, while the assistant's status loads (#Q6836)", () => {
  let alepha: Alepha | undefined;
  let answer: (status: typeof YES) => void = () => {};
  let reads = 0;
  /**
   * The tabs of every render, in order: one that leaves and comes back is a
   * tab that moved.
   */
  let seen: string[] = [];

  beforeAll(() => {
    setupJsdomMocks();
  });

  beforeEach(() => {
    reads = 0;
    seen = [];
    // The app opens on the URL the test before left.
    window.history.replaceState(null, "", "/");
  });

  afterEach(async () => {
    cleanup();
    publishAssistantRuntime(undefined);
    await alepha?.stop();
    alepha = undefined;
  });

  class FakeLinkProvider extends LinkProvider {
    override client(): any {
      return virtualClientFake({
        countInbox: async () => ({ count: 0 }),
        getAssistantStatus: () => {
          reads++;
          return new Promise((resolve) => {
            answer = resolve;
          });
        },
        listBots: async () => ({ enabled: true, items: [] }),
        listPrompts: async () => ({ items: [] }),
        listPromptHosts: async () => ({ hosts: [] }),
        listAssistantConversations: async () => ({ items: [], hasMore: false }),
        listChatMessages: async () => ({ items: [], hasMore: false }),
        getAssistantSession: async () => ({
          agent: "lore",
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
    dashboard = $page({
      name: "projectDashboard",
      parent: this.project,
      path: "/",
      component: () => null,
    });
    override projectAgentNew = $page({
      name: "projectAgentNew",
      parent: this.project,
      path: "/sessions/new",
      component: () => null,
      // The gate every page of the Bots mode goes through.
      loader: async () => this.gate(),
    }) as any;
    override projectAgentConversation = $page({
      name: "projectAgentConversation",
      parent: this.project,
      path: "/sessions/:conversationId",
      schema: { params: z.object({ conversationId: z.text() }) },
      component: () => null,
    }) as any;
  }

  const Tabs = () => {
    const [project] = useStore(currentProjectAtom);
    useStore(assistantStatusAtom);
    const keys = alepha!
      .inject(ProjectShellRegistry)
      .offeredModes(project!, {
        routeName: "projectDashboard",
        params: {},
        get: (atom) => alepha!.store.get(atom) as any,
      })
      .map((mode) => mode.key)
      .filter((key) => key !== "settings")
      .join(" ");
    seen.push(keys);
    return <nav data-testid="tabs">{keys}</nav>;
  };

  const project = (capabilities: Array<"chat" | "prompts">) =>
    projectFixture({
      id: 1,
      slug: "acme",
      title: "Acme",
      capabilities,
      permissions: ["project:read", "machine:read", "chat:read"],
    });

  const boot = async (capabilities: Array<"chat" | "prompts">) => {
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
      .with(SpeechRecognitionProvider)
      .with(AssistantSuggestionRegistry);
    alepha.inject(TestRouter);
    alepha.inject(ChatShell);
    alepha.inject(LoreAssistantShell);
    alepha.inject(AssistantProjectLoader);
    alepha.inject(I18n);
    alepha.inject(AppI18n);
    alepha.inject(BotConsent);
    alepha.inject(BrowserDownload);
    alepha.store.set(currentUserAtom, {
      id: "00000000-0000-4000-8000-000000000001",
      email: "member@example.app",
      name: "member",
      roles: ["user"],
    });
    alepha.store.set(currentProjectAtom, project(capabilities));
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return alepha;
  };

  const mount = () =>
    render(
      <AlephaContext.Provider value={alepha!}>
        <DialogProvider>
          <SidebarProvider>
            <AssistantPanel />
            <Tabs />
          </SidebarProvider>
        </DialogProvider>
      </AlephaContext.Provider>,
    );

  const settle = (status: typeof YES) =>
    act(async () => {
      // The panel's own read joins the one under way first.
      await new Promise((resolve) => setTimeout(resolve, 20));
      answer(status);
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

  it("shows Project, Chat and Bots from the first render, with Prompts on", async ({
    expect,
  }) => {
    const app = await boot(["chat", "prompts"]);
    await app.inject(ReactRouter).push("/acme");
    mount();
    await waitFor(() => expect(reads).toBe(1));
    await settle(YES);

    expect(new Set(seen)).toEqual(new Set(["project chat agents"]));
  });

  it("never hides Bots on /sessions/new, whose loader has the answer already", async ({
    expect,
  }) => {
    // Prompts off: the tab stands on that answer alone.
    const app = await boot(["chat"]);
    const opened = app.inject(ReactRouter).push("/acme/sessions/new");
    await waitFor(() => expect(reads).toBe(1));
    answer(YES);
    await opened;
    mount();
    await waitFor(() => expect(reads).toBe(2));
    await settle(YES);

    expect(new Set(seen)).toEqual(new Set(["project chat agents"]));
  });

  it("reads the status as the project opens, with Prompts off, in one request the page does not wait on", async ({
    expect,
  }) => {
    const app = await boot(["chat"]);
    await app.inject(ReactRouter).push("/acme");
    const loaders = app.inject(ProjectLoaderRegistry);
    const opened = project(["chat"]);
    // What the page waits for asks nothing.
    await loaders.fetch(opened);
    expect(reads).toBe(0);

    void loaders.deferred(opened, () => true);
    expect(reads).toBe(1);
    mount();
    expect(seen.at(-1)).toBe("project chat");
    await settle(YES);

    expect(seen.at(-1)).toBe("project chat agents");
    expect(reads).toBe(1);
  });

  it("takes Bots away from a reader who is not allowed, once the answer says so", async ({
    expect,
  }) => {
    const app = await boot(["chat", "prompts"]);
    await app.inject(ReactRouter).push("/acme");
    mount();
    expect(seen.at(-1)).toBe("project chat agents");
    await waitFor(() => expect(reads).toBe(1));
    await settle(NO);

    expect(seen.at(-1)).toBe("project chat");
  });

  it("never reads another project's answer as this one's", async ({
    expect,
  }) => {
    const app = await boot(["chat"]);
    app.store.set(assistantStatusAtom, { projectId: 2, ...YES });
    await app.inject(ReactRouter).push("/acme");
    mount();
    await waitFor(() => expect(reads).toBe(1));

    expect(new Set(seen)).toEqual(new Set(["project chat"]));
  });
});
