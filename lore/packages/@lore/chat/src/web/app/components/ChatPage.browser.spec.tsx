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
import { AlephaContext, AlephaReact, QueryCache } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import {
  AlephaReactRouter,
  ReactRouter,
  type ReactRouterState,
} from "alepha/react/router";
import { LinkProvider } from "alepha/server/links";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import {
  ChatFeedKind,
  ChatReplyQuote,
  type ChatMessageResource,
  type ChatRoomResource,
  type ChatServerFrame,
} from "../../../schemas/index.ts";
import { clearLastRoomHistory } from "../hooks/useChatRooms.ts";
import { BotUiRegistry } from "../services/BotUiRegistry.ts";
import { ChatFeedHub } from "../services/ChatFeedHub.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import { ChatRoomLists } from "../services/ChatRoomLists.ts";
import { ChatUnread } from "../services/ChatUnread.ts";
import ChatLiveConnection from "./ChatLiveConnection.tsx";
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

const SECRET_ROOM: ChatRoomResource = {
  ...GENERAL_ROOM,
  id: "00000000-0000-4000-8000-000000000002",
  name: "secret",
  private: true,
};

const messageIn = (
  room: ChatRoomResource,
  id: number,
  body: string,
): ChatMessageResource => ({
  id: `00000000-0000-7000-8000-00000000000${id}`,
  roomId: room.id,
  createdAt: "2026-12-18T12:00:00.000Z",
  authorId: "00000000-0000-4000-8000-0000000000a1",
  body,
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
});

const GONE = "This room does not exist, or it is private.";

class FakeLinkProvider extends LinkProvider {
  /**
   * The rooms the server lets the member see right now.
   */
  public rooms: ChatRoomResource[] = [GENERAL_ROOM];
  public roomReads = 0;
  /**
   * How a room's messages are read: a spec holds the answer here.
   */
  public messages: (roomId: string) => Promise<{
    items: ChatMessageResource[];
    hasMore: boolean;
  }> = async () => ({ items: [], hasMore: false });

  // matches the real client's own loose virtual-action shape
  override client(): any {
    return virtualClientFake({
      listChatRooms: async () => {
        this.roomReads += 1;
        return { items: this.rooms };
      },
      getChatUnreadCounts: async () => ({ items: [] }),
      listChatRoomMembers: async () => ({ items: [], agents: [] }),
      listChatMessages: (request: { params: { roomId: string } }) =>
        this.messages(request.params.roomId),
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
      .with(ChatRoomLists)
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

  /**
   * The member reads the private room and is removed from it, with the page
   * they see when the frame that says so arrives, and right after it
   * (#Q6920): the same one, another instance of it, or none.
   */
  const removedWhileReading = async (pages: {
    atFrame: "first" | undefined;
    after: "first" | "second";
  }) => {
    const { alepha: a } = await boot(
      makeRouterState("projectChatRoom", "/acme/chat/secret", {
        projectSlug: "acme",
        room: "secret",
      }),
    );
    const links = a.inject(LinkProvider) as FakeLinkProvider;
    links.rooms = [GENERAL_ROOM, SECRET_ROOM];

    // No page: the member is outside the project, where the layout mounts no
    // live connection either.
    const tree = (page: "first" | "second" | undefined) => (
      <AlephaContext.Provider value={a}>
        <TooltipProvider>
          <DialogProvider>
            {page ? (
              <>
                <ChatLiveConnection projectId={1} />
                <ChatPage key={page} />
              </>
            ) : null}
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>
    );
    const view = render(tree("first"));
    await view.findByTestId("chat-composer");
    const reads = links.roomReads;

    links.rooms = [GENERAL_ROOM];
    await act(async () => view.rerender(tree(pages.atFrame)));
    await act(async () => {
      a.inject(MemberFeedHub).publish({
        kind: ChatFeedKind.CHAT,
        data: {
          type: "room.changed",
          projectId: 1,
          roomId: SECRET_ROOM.id,
        },
      });
    });
    await act(async () => view.rerender(tree(pages.after)));
    return { view, links, reads };
  };

  it("drops a private room the member was removed from, read once", async ({
    expect,
  }) => {
    const { view, links, reads } = await removedWhileReading({
      atFrame: "first",
      after: "first",
    });

    await view.findByText(GONE, undefined, { timeout: 5000 });
    expect(view.queryByTestId("chat-composer")).toBeNull();
    expect(links.roomReads).toBe(reads + 1);
  });

  it("drops it too when the page is mounted anew right after the frame", async ({
    expect,
  }) => {
    const { view } = await removedWhileReading({
      atFrame: "first",
      after: "second",
    });

    await view.findByText(GONE, undefined, { timeout: 5000 });
    expect(view.queryByTestId("chat-composer")).toBeNull();
  });

  it("drops it too when the frame came while the member was outside the project", async ({
    expect,
  }) => {
    const { view } = await removedWhileReading({
      atFrame: undefined,
      after: "second",
    });

    await view.findByText(GONE, undefined, { timeout: 5000 });
    expect(view.queryByTestId("chat-composer")).toBeNull();
  });

  /**
   * The member is in the private room, and its messages are read when the
   * spec says: each read waits in `answers`, oldest first (#Q6929).
   */
  const readingSecret = async () => {
    const { alepha: a } = await boot(
      makeRouterState("projectChatRoom", "/acme/chat/secret", {
        projectSlug: "acme",
        room: "secret",
      }),
    );
    const links = a.inject(LinkProvider) as FakeLinkProvider;
    links.rooms = [GENERAL_ROOM, SECRET_ROOM];
    const answers: Array<
      (items: ChatMessageResource[], hasMore?: boolean) => void
    > = [];
    links.messages = () =>
      new Promise((resolve) => {
        answers.push((items, hasMore = false) => resolve({ items, hasMore }));
      });
    const view = render(
      <AlephaContext.Provider value={a}>
        <TooltipProvider>
          <DialogProvider>
            <ChatLiveConnection projectId={1} />
            <ChatPage />
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
    const frame = (data: ChatServerFrame) =>
      act(async () => {
        a.inject(MemberFeedHub).publish({ kind: ChatFeedKind.CHAT, data });
      });
    const shown = () =>
      view.queryAllByTestId("chat-message").map((it) => it.textContent ?? "");
    await view.findByTestId("chat-composer");
    return { a, view, answers, frame, shown };
  };

  const created = (message: ChatMessageResource): ChatServerFrame => ({
    type: "message.created",
    projectId: 1,
    roomId: message.roomId,
    message,
  });

  it("shows a message that arrived while the room's first read was in flight", async ({
    expect,
  }) => {
    const { answers, frame, shown } = await readingSecret();
    const before = messageIn(SECRET_ROOM, 1, "said before");
    const during = messageIn(SECRET_ROOM, 2, "members only");

    await frame(created(during));
    // Another room's message stays out of this one.
    await frame(created(messageIn(GENERAL_ROOM, 3, "elsewhere")));
    await act(async () => answers[0]([before]));

    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(shown()[0]).toContain("said before");
    expect(shown()[1]).toContain("members only");
  });

  it("draws it once when that read already had it", async ({ expect }) => {
    const { answers, frame, shown } = await readingSecret();
    const during = messageIn(SECRET_ROOM, 2, "members only");

    await frame(created(during));
    await act(async () => answers[0]([during]));

    await waitFor(() => expect(shown()).toHaveLength(1));
    expect(shown()[0]).toContain("members only");
  });

  it("keeps every change that arrived during the read, in order", async ({
    expect,
  }) => {
    const { answers, frame, shown } = await readingSecret();
    const before = messageIn(SECRET_ROOM, 1, "said before");
    const during = messageIn(SECRET_ROOM, 2, "members onl");

    await frame(created(during));
    await frame({
      ...created({ ...during, body: "members only" }),
      type: "message.updated",
    } as ChatServerFrame);
    await frame({
      type: "message.deleted",
      projectId: 1,
      roomId: SECRET_ROOM.id,
      messageId: before.id,
    });
    await act(async () => answers[0]([before]));

    // A deleted message nobody answered is not drawn.
    await waitFor(() => expect(shown()).toHaveLength(1));
    expect(shown()[0]).toContain("members only");
  });

  for (const { when, again } of [
    {
      when: "the feed reconnected",
      again: (a: Alepha) => a.inject(MemberFeedHub).resync(),
    },
    {
      // The entry stays on screen while it is read, and the answer replaces
      // it whole.
      when: "the network came back",
      again: (a: Alepha) => a.inject(QueryCache).refetchMounted("reconnect"),
    },
  ]) {
    it(`shows a message that arrived while the room was read again because ${when}`, async ({
      expect,
    }) => {
      const { a, answers, frame, shown } = await readingSecret();
      const before = messageIn(SECRET_ROOM, 1, "said before");
      const during = messageIn(SECRET_ROOM, 2, "members only");
      await act(async () => answers[0]([before]));
      await waitFor(() => expect(shown()).toHaveLength(1));

      await act(async () => again(a));
      await waitFor(() => expect(answers).toHaveLength(2));
      // What was read stays on screen meanwhile (#Q6933).
      expect(shown()).toHaveLength(1);
      await frame(created(during));
      await act(async () => answers[1]([before]));

      await waitFor(() => expect(shown()).toHaveLength(2));
      expect(shown()[1]).toContain("members only");

      // What a later read answers replaces it: nothing kept is put back.
      await act(async () => again(a));
      await waitFor(() => expect(answers).toHaveLength(3));
      await act(async () => answers[2]([before]));
      await waitFor(() => expect(shown()).toHaveLength(1));
    });
  }

  /**
   * The member scrolled up: the page that holds the old message was read on
   * the server, and its answer waits while the message changes (#Q6934).
   */
  const loadingOlder = async () => {
    const original = globalThis.IntersectionObserver;
    const reachTop: Array<() => void> = [];
    class TopObserver {
      constructor(callback: IntersectionObserverCallback) {
        reachTop.push(() =>
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      public observe() {}
      public unobserve() {}
      public disconnect() {}
    }
    globalThis.IntersectionObserver =
      TopObserver as unknown as typeof IntersectionObserver;
    restoreObserver = () => {
      globalThis.IntersectionObserver = original;
    };

    const reading = await readingSecret();
    const links = reading.a.inject(LinkProvider) as FakeLinkProvider;
    const old = messageIn(SECRET_ROOM, 1, "the old text");
    const recent = messageIn(SECRET_ROOM, 5, "said lately");
    let answer: () => void = () => {};
    links.messages = () =>
      new Promise((resolve) => {
        answer = () => resolve({ items: [old], hasMore: false });
      });
    await act(async () => reading.answers[0]([recent], true));
    await reading.view.findByTestId("chat-message");
    await act(async () => reachTop.at(-1)?.());
    return { ...reading, old, land: () => act(async () => answer()) };
  };
  let restoreObserver: (() => void) | undefined;
  afterEach(() => {
    restoreObserver?.();
    restoreObserver = undefined;
  });

  const updated = (message: ChatMessageResource): ChatServerFrame => ({
    type: "message.updated",
    projectId: 1,
    roomId: message.roomId,
    message,
  });

  it("shows an edit that arrived while the page of its message was loading", async ({
    expect,
  }) => {
    const { old, frame, land, shown } = await loadingOlder();

    await frame(updated({ ...old, body: "the new text" }));
    await land();

    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(shown()[0]).toContain("the new text");
    expect(shown()[1]).toContain("said lately");
  });

  it("shows a reaction that arrived while the page of its message was loading", async ({
    expect,
  }) => {
    const { old, frame, land, shown, view } = await loadingOlder();

    await frame(
      updated({ ...old, reactions: [{ emoji: "👍", userIds: ["someone"] }] }),
    );
    await land();

    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(view.getByTestId("chat-reactions").textContent).toContain("👍");
  });

  it("drops a message deleted while its page was loading", async ({
    expect,
  }) => {
    const { old, frame, land, shown, view } = await loadingOlder();

    await frame({
      type: "message.deleted",
      projectId: 1,
      roomId: SECRET_ROOM.id,
      messageId: old.id,
    });
    await land();

    await waitFor(() => expect(view.queryByText("said lately")).not.toBeNull());
    expect(shown()).toHaveLength(1);
    expect(view.container.textContent).not.toContain("the old text");
  });

  for (const { what, change } of [
    { what: "an edit", change: { body: "the new text" } },
    {
      what: "a reaction",
      change: { reactions: [{ emoji: "👍", userIds: ["someone"] }] },
    },
  ] as Array<{ what: string; change: Partial<ChatMessageResource> }>) {
    it(`keeps ${what} of a message older than every page loaded out of the room until its page is in (#Q6935)`, async ({
      expect,
    }) => {
      const { a, answers, frame, shown, view } = await readingSecret();
      const old = messageIn(SECRET_ROOM, 1, "the old text");
      const between = messageIn(SECRET_ROOM, 3, "said between");
      const reply = {
        ...messageIn(SECRET_ROOM, 5, "an answer"),
        replyTo: ChatReplyQuote.of(old),
      };
      await act(async () => answers[0]([reply], true));
      await waitFor(() => expect(shown()).toHaveLength(1));
      expect(shown()[0]).toContain("the old text");

      await frame(updated({ ...old, ...change }));
      expect(shown()).toHaveLength(1);
      expect(shown()[0]).toContain(change.body ?? "the old text");

      // Newer than the oldest held: its change came before its creation.
      await frame(updated(messageIn(SECRET_ROOM, 7, "said just now")));
      expect(shown()).toHaveLength(2);
      expect(shown()[1]).toContain("said just now");

      // The page that holds it brings it, in its place.
      await act(async () => a.inject(QueryCache).refetchMounted("reconnect"));
      await waitFor(() => expect(answers).toHaveLength(2));
      await act(async () =>
        answers[1]([reply, between, { ...old, ...change }]),
      );
      await waitFor(() => expect(shown()).toHaveLength(3));
      expect(shown()[0]).toContain(change.body ?? "the old text");
      expect(shown()[1]).toContain("said between");
      expect(view.queryAllByTestId("chat-reactions")).toHaveLength(
        change.reactions ? 1 : 0,
      );
    });
  }

  it("shows a message that arrived while its room was being read, after leaving one still reading its pages", async ({
    expect,
  }) => {
    const { a, old, frame, land, shown, view } = await loadingOlder();
    await land();
    await waitFor(() => expect(shown()).toHaveLength(2));

    // The room is read again, its two pages one after the other, and left
    // before the first one is answered.
    const links = a.inject(LinkProvider) as FakeLinkProvider;
    const asked: Array<{
      roomId: string;
      answer: (items: ChatMessageResource[], hasMore: boolean) => void;
    }> = [];
    links.messages = (roomId) =>
      new Promise((resolve) => {
        asked.push({
          roomId,
          answer: (items, hasMore) => resolve({ items, hasMore }),
        });
      });
    await act(async () => a.inject(QueryCache).refetchMounted("reconnect"));
    await act(async () =>
      a.store.set(
        "alepha.react.router.state",
        makeRouterState("projectChatRoom", "/acme/chat/general", {
          projectSlug: "acme",
          room: "general",
        }),
      ),
    );
    await waitFor(() =>
      expect(asked.map((it) => it.roomId)).toEqual([
        SECRET_ROOM.id,
        GENERAL_ROOM.id,
      ]),
    );
    await act(async () => asked[0].answer([old], true));
    await waitFor(() => expect(asked).toHaveLength(3));

    await frame(created(messageIn(GENERAL_ROOM, 7, "said meanwhile")));
    await act(async () => asked[1].answer([], false));

    await waitFor(() =>
      expect(view.queryByText("said meanwhile")).not.toBeNull(),
    );
  });
});
