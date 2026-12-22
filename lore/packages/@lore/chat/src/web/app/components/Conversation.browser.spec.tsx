import { DialogProvider, TooltipProvider } from "@alepha/ui";
import {
  ElementReferenceRegistry,
  I18n,
  type ProjectUser,
} from "@lore/core/web";
import { cleanup, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type {
  ChatMessageResource,
  ChatRoomResource,
} from "../../../schemas/index.ts";
import { BotUiRegistry } from "../services/BotUiRegistry.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import { ToolTrace } from "../services/toolTrace.ts";
import Conversation from "./Conversation.tsx";

const ROOM: ChatRoomResource = {
  id: "00000000-0000-4000-8000-000000000001",
  projectId: 1,
  name: "general",
  private: false,
  createdAt: "2026-12-17T08:00:00.000Z",
  memberCount: 2,
  joined: true,
};

const ALICE_ID = "00000000-0000-4000-8000-0000000000a1";
const BOB_ID = "00000000-0000-4000-8000-0000000000b2";

const USERS: ProjectUser[] = [
  {
    id: ALICE_ID,
    username: "alice",
    firstName: "Alice",
    lastName: "Lovelace",
  } as ProjectUser,
  {
    id: BOB_ID,
    username: "bob",
    firstName: "Bob",
    lastName: "Builder",
  } as ProjectUser,
];

const msg = (
  id: string,
  authorId: string,
  createdAt: string,
  body: string,
  extra: Partial<ChatMessageResource> = {},
): ChatMessageResource => ({
  id,
  roomId: ROOM.id,
  authorId,
  createdAt,
  body,
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  ...extra,
});

describe("Conversation Discord-style polish (#Q5620)", () => {
  beforeAll(() => {
    setupJsdomMocks();
  });

  let alepha: Alepha | undefined;

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    messages: ChatMessageResource[],
    typing: string[] = [],
    lang = "en",
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter);
    alepha.inject(ElementReferenceRegistry);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    alepha.inject(BotUiRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang(lang);

    return render(
      <AlephaContext.Provider value={alepha}>
        <TooltipProvider>
          <DialogProvider>
            <Conversation
              room={ROOM}
              projectId={1}
              projectSlug="acme"
              me={ALICE_ID}
              users={USERS}
              members={[ALICE_ID, BOB_ID]}
              messages={messages}
              hasMore={false}
              loading={false}
              canWrite={false}
              canManage={false}
              candidates={[]}
              onEdit={async () => true}
              onDelete={async () => {}}
              onReact={() => {}}
              onDecide={() => {}}
              agentLabels={{}}
              onUpload={async () => undefined}
              typing={typing}
              onSend={async () => true}
              onTyping={() => {}}
              onLoadOlder={() => {}}
            />
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>,
    );
  };

  it("says who is typing between the messages and the box (#Q6125)", async ({
    expect,
  }) => {
    const text = () => screen.getByTestId("chat-typing").textContent;
    const line = () => screen.getByTestId("chat-typing-line");

    // Nobody: the line is there, empty, so it has no height to gain.
    await mount([]);
    expect(text()).toBe("");
    expect(screen.queryAllByTestId("chat-typing-dot")).toHaveLength(0);
    expect(line().previousElementSibling).toBe(
      screen.getByTestId("chat-scroller"),
    );
    expect(line().nextElementSibling).toBe(
      screen.getByTestId("chat-composer-band"),
    );
    const { className } = line();
    cleanup();
    await alepha?.stop();

    await mount([], [BOB_ID]);
    expect(text()).toBe("Bob Builder is typing…");
    expect(screen.getByText("Bob Builder").tagName).toBe("STRONG");
    const dots = screen.getAllByTestId("chat-typing-dot");
    expect(dots).toHaveLength(3);
    expect(new Set(dots.map((dot) => dot.style.animationDelay)).size).toBe(3);
    expect(dots[0]!.closest("[aria-hidden=true]")).toBeTruthy();
    expect(line().className).toBe(className);
    cleanup();
    await alepha?.stop();

    await mount([], [BOB_ID, ALICE_ID]);
    expect(text()).toBe("2 people are typing…");
    expect(screen.getAllByTestId("chat-typing-dot")).toHaveLength(3);
    cleanup();
    await alepha?.stop();

    await mount([], [BOB_ID], "fr");
    expect(text()).toBe("Bob Builder est en train d'écrire…");
    expect(screen.getByText("Bob Builder").tagName).toBe("STRONG");
  });

  it("inserts day dividers, groups same-author messages across >5min within a day, and breaks grouping across days and authors", async ({
    expect,
  }) => {
    const day1a = new Date(2026, 11, 17, 10, 0, 0).toISOString();
    // 25 minutes later on the same local day -> still grouped.
    const day1b = new Date(2026, 11, 17, 10, 25, 0).toISOString();
    // Next local calendar day by same author -> new day divider, not continued.
    const day2a = new Date(2026, 11, 18, 9, 15, 0).toISOString();
    // Different author on day 2 -> not continued.
    const day2b = new Date(2026, 11, 18, 9, 16, 0).toISOString();

    await mount([
      msg("m1", ALICE_ID, day1a, "First on day 1"),
      msg("m2", ALICE_ID, day1b, "25m later same author"),
      msg("m5", ALICE_ID, day2a, "First on day 2"),
      msg("m6", BOB_ID, day2b, "Bob replies"),
    ]);

    const dividers = screen.getAllByTestId("chat-day-divider");
    expect(dividers).toHaveLength(2);
    expect(dividers[0]!.textContent).toContain("17 December 2026");
    expect(dividers[1]!.textContent).toContain("18 December 2026");

    const rows = screen.getAllByTestId("chat-message");
    expect(rows).toHaveLength(4);
    expect(rows[0]!.getAttribute("data-continued")).toBeNull();
    expect(rows[1]!.getAttribute("data-continued")).toBe("true");
    expect(rows[2]!.getAttribute("data-continued")).toBeNull();
    expect(rows[3]!.getAttribute("data-continued")).toBeNull();
  });

  it("hides a deleted message nothing replies to, and a deleted bot answer with it (#Q5894)", async ({
    expect,
  }) => {
    const at = (minute: number) =>
      new Date(2026, 11, 17, 10, minute, 0).toISOString();
    await mount([
      msg("m1", ALICE_ID, at(0), "Before"),
      msg("m2", ALICE_ID, at(1), "", { deletedAt: at(2) }),
      msg("m3", ALICE_ID, at(1), "", {
        authorId: undefined,
        agent: "berry",
        deletedAt: at(2),
        agentRun: {
          status: "done",
          mentionerId: ALICE_ID,
          tools: [{ name: "quest_get", state: "done" }],
        } as ChatMessageResource["agentRun"],
      }),
      msg("m4", BOB_ID, at(3), "After"),
    ]);

    const rows = screen.getAllByTestId("chat-message");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Before"),
      expect.stringContaining("After"),
    ]);
    expect(screen.queryByText("This message was deleted.")).toBeNull();
  });

  it("keeps a deleted message's tombstone while a bot answer to its author still stands (#Q5894)", async ({
    expect,
  }) => {
    const at = (minute: number) =>
      new Date(2026, 11, 17, 10, minute, 0).toISOString();
    await mount([
      msg("m1", ALICE_ID, at(0), "", { deletedAt: at(2) }),
      msg("m2", ALICE_ID, at(1), "Here is the answer", {
        authorId: undefined,
        agent: "berry",
        agentRun: {
          status: "done",
          mentionerId: ALICE_ID,
        } as ChatMessageResource["agentRun"],
      }),
    ]);

    const rows = screen.getAllByTestId("chat-message");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("This message was deleted.");
    expect(rows[1]!.textContent).toContain("Here is the answer");
  });

  it("shows the empty state when every message is a hidden deleted one (#Q5894)", async ({
    expect,
  }) => {
    const at = new Date(2026, 11, 17, 10, 0, 0).toISOString();
    await mount([msg("m1", ALICE_ID, at, "", { deletedAt: at })]);

    expect(screen.queryAllByTestId("chat-message")).toHaveLength(0);
    expect(screen.getByTestId("chat-room-empty")).toBeTruthy();
  });

  it("anchors messages to the bottom with solid bg-background and keeps empty state centered", async ({
    expect,
  }) => {
    await mount([]);

    const conversation = screen.getByTestId("chat-conversation");
    expect(conversation.className).toContain("bg-background");

    const scroller = screen.getByTestId("chat-scroller");
    expect(scroller.className).toContain("flex");
    expect(scroller.className).toContain("flex-col");

    const log = screen.getByRole("log");
    expect(log.className).toContain("mt-auto");

    const empty = screen.getByTestId("chat-room-empty");
    expect(empty.className).toContain("items-center");
    expect(empty.className).toContain("justify-center");
  });
});
