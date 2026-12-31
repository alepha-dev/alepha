import { DialogProvider, TooltipProvider } from "@alepha/ui";
import { projectFixture, virtualClientFake } from "@lore/core/testing";
import {
  BotConsent,
  currentProjectAtom,
  ElementReferenceRegistry,
  I18n,
  MemberFeedHub,
  SpeechRecognitionProvider,
  ComposerTrayRegistry,
} from "@lore/core/web";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  AlephaReactRouter,
  ReactRouter,
  type ReactRouterState,
} from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { ChatRoomResource } from "../../../schemas/index.ts";
import { clearLastRoomHistory } from "../hooks/useChatRooms.ts";
import { BotUiRegistry } from "../services/BotUiRegistry.ts";
import { ChatFeedHub } from "../services/ChatFeedHub.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import { ChatUnread } from "../services/ChatUnread.ts";
import ChatPage from "./ChatPage.tsx";

const GENERAL_ROOM: ChatRoomResource = {
  id: "00000000-0000-4000-8000-000000000001",
  projectId: 1,
  name: "general",
  private: false,
  createdAt: "2026-12-18T12:00:00.000Z",
  memberCount: 2,
  joined: true,
};

class FakeLinkProvider extends LinkProvider {
  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      listChatRooms: async () => ({ items: [GENERAL_ROOM] }),
      getChatUnreadCounts: async () => ({ items: [] }),
      listChatRoomMembers: async () => ({ items: [], agents: [] }),
      listChatMessages: async () => ({ items: [], hasMore: false }),
      listBots: async () => ({ items: [], enabled: false, tools: [] }),
      getProjectUsers: async () => [],
      markChatRoomRead: async () => ({}),
    });
  }
}

const makeRouterState = (
  name: string,
  pathname: string,
  params: Record<string, string> = {},
): ReactRouterState =>
  ({
    name,
    url: new URL(`https://example.app${pathname}`),
    params,
    query: {},
    meta: {},
    layers: [],
  }) as unknown as ReactRouterState;

describe("ChatPage navigation (#Q5604)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    clearLastRoomHistory();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async (initialState: ReactRouterState) => {
    const pushed: Array<{ path: string; options: unknown }> = [];
    alepha = Alepha.create()
      .with({ provide: LinkProvider, use: FakeLinkProvider })
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(SpeechRecognitionProvider)
      .with(ElementReferenceRegistry)
      .with(MemberFeedHub)
      .with(ChatFeedHub)
      .with(ChatUnread)
      .with(BotUiRegistry);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    // The tray above the composer reads it (#Q5880).
    alepha.inject(ComposerTrayRegistry);
    alepha.inject(BotConsent);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    alepha.store.set(
      currentProjectAtom,
      projectFixture({ id: 1, slug: "acme" }),
    );
    alepha.store.set("alepha.react.router.state", initialState);
    const router = alepha.inject(ReactRouter);
    router.push = (async (path: string, options?: unknown) => {
      pushed.push({ path, options });
    }) as typeof router.push;
    return { alepha, pushed };
  };

  it("redirects desktop /chat to the fallback room when on projectChat", async ({
    expect,
  }) => {
    const { alepha: a, pushed } = await boot(
      makeRouterState("projectChat", "/acme/chat", { projectSlug: "acme" }),
    );

    render(
      <AlephaContext.Provider value={a}>
        <TooltipProvider>
          <DialogProvider>
            <ChatPage />
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    await waitFor(() => {
      expect(pushed).toEqual([
        {
          path: "projectChatRoom",
          options: {
            params: { projectSlug: "acme", room: "general" },
            replace: true,
          },
        },
      ]);
    });
  });

  it("does not bounce back to Chat when router state transitions to Project or Agents before unmount", async ({
    expect,
  }) => {
    const { alepha: a, pushed } = await boot(
      makeRouterState("projectChatRoom", "/acme/chat/general", {
        projectSlug: "acme",
        room: "general",
      }),
    );

    render(
      <AlephaContext.Provider value={a}>
        <TooltipProvider>
          <DialogProvider>
            <ChatPage />
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );

    // Wait for rooms to load while on `/acme/chat/general`.
    await waitFor(() => {
      expect(document.body.textContent).toContain("general");
    });
    expect(
      document.querySelector('[data-testid="chat-workspace"]')?.className,
    ).toContain("bg-background");
    expect(pushed).toEqual([]);

    // Simulate the outgoing transition: `alepha.react.router.state` updates to
    // Project (`projectDashboard`) before `NestedView` unmounts `ChatPage`.
    await act(async () => {
      a.store.set(
        "alepha.react.router.state",
        makeRouterState("projectDashboard", "/acme", {
          projectSlug: "acme",
        }),
      );
      await Promise.resolve();
    });

    expect(pushed).toEqual([]);

    // Same for navigating to Agents (`projectAgents`).
    await act(async () => {
      a.store.set(
        "alepha.react.router.state",
        makeRouterState("projectAgents", "/acme/sessions", {
          projectSlug: "acme",
        }),
      );
      await Promise.resolve();
    });

    expect(pushed).toEqual([]);
  });
});
