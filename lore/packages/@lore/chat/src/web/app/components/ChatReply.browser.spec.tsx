import { DialogProvider, Toaster, TooltipProvider } from "@alepha/ui";
import {
  ComposerTrayRegistry,
  ElementReferenceRegistry,
  I18n,
  type ProjectUser,
  SpeechRecognitionProvider,
} from "@lore/core/web";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type {
  BotResource,
  ChatMessageResource,
  ChatRoomResource,
} from "../../../schemas/index.ts";
import { BotUiRegistry } from "../services/BotUiRegistry.ts";
import { ChatI18n } from "../services/ChatI18n.ts";
import { ToolTrace } from "../services/toolTrace.ts";
import type { ChatReplyDraft } from "./ChatComposer.tsx";
import Conversation, { type ConversationProps } from "./Conversation.tsx";

const ALICE = "00000000-0000-4000-8000-0000000000a1";
const BOB = "00000000-0000-4000-8000-0000000000b2";
const GONE = "00000000-0000-4000-8000-0000000000c3";
const JARVIS = "00000000-0000-4000-8000-0000000000d4";
const SECRET = "00000000-0000-4000-8000-0000000000e5";

const ROOM: ChatRoomResource = {
  id: "00000000-0000-4000-8000-000000000001",
  projectId: 1,
  name: "general",
  private: false,
  createdAt: "2026-12-17T08:00:00.000Z",
  memberCount: 2,
  joined: true,
};

const USERS = [
  { id: ALICE, username: "alice", firstName: "Alice", lastName: "Lovelace" },
  { id: BOB, username: "bob", firstName: "Bob", lastName: "Builder" },
] as ProjectUser[];

const BOTS = [
  { id: JARVIS, handle: "jarvis", name: "Jarvis" },
  { id: SECRET, handle: "secret", name: "Secret" },
] as BotResource[];

let clock = 0;
const msg = (
  id: string,
  extra: Partial<ChatMessageResource> = {},
): ChatMessageResource => ({
  id,
  roomId: ROOM.id,
  authorId: BOB,
  createdAt: new Date(2026, 11, 17, 10, clock++, 0).toISOString(),
  body: `body of ${id}`,
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  ...extra,
});

/**
 * Replying in a room (#Q5991): the bar above the text, whom the switch pings,
 * and the quoted line with its way back to the original.
 */
describe("Conversation, replies", () => {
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
    over: Partial<ConversationProps> = {},
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n)
      .with(AlephaReactRouter)
      .with(SpeechRecognitionProvider);
    alepha.inject(ElementReferenceRegistry);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(ToolTrace);
    alepha.inject(BotUiRegistry);
    // The tray above the composer reads it (#Q5880).
    alepha.inject(ComposerTrayRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    const sent: Array<{ body: string; key: string; reply?: ChatReplyDraft }> =
      [];
    const outcome = { ok: true };
    const view = (props: Partial<ConversationProps>) => (
      <AlephaContext.Provider value={alepha!}>
        <TooltipProvider>
          <DialogProvider>
            <Toaster />
            <Conversation
              room={ROOM}
              projectId={1}
              projectSlug="acme"
              me={ALICE}
              users={USERS}
              members={[ALICE, BOB]}
              messages={messages}
              hasMore={false}
              loading={false}
              canWrite={true}
              canManage={false}
              candidates={[
                { handle: "jarvis", label: "Jarvis", agent: true },
                { handle: "bob", label: "Bob Builder" },
              ]}
              bots={BOTS}
              onEdit={async () => true}
              onDelete={async () => {}}
              onReact={() => {}}
              onDecide={() => {}}
              agentLabels={{ jarvis: "Jarvis" }}
              onUpload={async () => undefined}
              typing={[]}
              onSend={async (body, _files, key, reply) => {
                sent.push({ body, key, reply });
                return outcome.ok;
              }}
              onTyping={() => {}}
              onLoadOlder={() => {}}
              {...over}
              {...props}
            />
          </DialogProvider>
        </TooltipProvider>
      </AlephaContext.Provider>
    );
    const rendered = render(view({}));
    return {
      sent,
      outcome,
      update: (props: Partial<ConversationProps>) =>
        rendered.rerender(view(props)),
    };
  };

  const row = (id: string) =>
    document.querySelector<HTMLElement>(`[data-message-id="${id}"]`)!;
  const input = () =>
    screen.getByTestId("chat-composer") as HTMLTextAreaElement;
  const pressReply = (id: string) =>
    fireEvent.click(within(row(id)).getByRole("button", { name: "Reply" }));
  const bar = () => screen.queryByTestId("chat-reply-bar");
  const ping = () => screen.queryByTestId("chat-reply-ping");
  const type = (text: string) => {
    fireEvent.change(input(), {
      target: { value: text, selectionStart: text.length },
    });
    input().setSelectionRange(text.length, text.length);
    fireEvent.select(input());
  };
  const enter = async () => {
    await act(async () => {
      fireEvent.keyDown(input(), { key: "Enter" });
    });
  };

  it("opens the bar on the author, takes the focus and keeps the text", async ({
    expect,
  }) => {
    await mount([msg("m1"), msg("m2", { authorId: ALICE })]);
    type("half a thought");

    pressReply("m1");
    expect(bar()!.textContent).toContain("Replying to Bob Builder");
    expect(ping()!.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(input());

    // Another message takes its place.
    pressReply("m2");
    expect(bar()!.textContent).toContain("Replying to Alice Lovelace");

    fireEvent.click(screen.getByTestId("chat-reply-cancel"));
    expect(bar()).toBeNull();
    expect(input().value).toBe("half a thought");
  });

  it("cancels on Escape, after an open popup", async ({ expect }) => {
    await mount([msg("m1")]);
    pressReply("m1");
    type("hi @b");
    expect(input().getAttribute("aria-expanded")).toBe("true");

    fireEvent.keyDown(input(), { key: "Escape" });
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(bar()).not.toBeNull();

    fireEvent.keyDown(input(), { key: "Escape" });
    expect(bar()).toBeNull();
    expect(input().value).toBe("hi @b");
  });

  it("shows the switch only when there is somebody to ping", async ({
    expect,
  }) => {
    const bot = (agentId: string, agent: string) => ({
      authorId: undefined,
      agent,
      agentId,
      agentName: agent,
    });
    const rows = [
      msg("person"),
      msg("own", { authorId: ALICE }),
      msg("removed", { authorId: GONE }),
      msg("nobody", { authorId: undefined }),
      msg("bot", bot(JARVIS, "jarvis")),
      // Renamed since it answered: found by its row.
      msg("renamed", bot(JARVIS, "former")),
      msg("closed", bot(SECRET, "secret")),
    ];
    const { update } = await mount(rows);
    const shown = () =>
      rows
        .map((it) => it.id)
        .filter((id) => {
          pressReply(id);
          return ping() !== null;
        });
    expect(shown()).toEqual(["person", "bot", "renamed"]);

    // Every direct message is for the other member already.
    update({ room: { ...ROOM, direct: { userId: BOB } } });
    expect(shown()).toEqual(["bot", "renamed"]);

    // Removed from a private room, though still in the project.
    update({ room: { ...ROOM, private: true }, members: [ALICE] });
    expect(shown()).toEqual(["bot", "renamed"]);
  });

  it("sends the target and the switch, and gives them back when the send fails", async ({
    expect,
  }) => {
    const { sent, outcome } = await mount([msg("m1"), msg("m2")]);
    outcome.ok = false;
    pressReply("m1");
    fireEvent.click(ping()!);
    expect(ping()!.getAttribute("aria-checked")).toBe("false");
    type("quietly");
    await enter();

    expect(sent[0]!.reply).toMatchObject({
      message: { id: "m1" },
      ping: false,
    });
    expect(input().value).toBe("quietly");
    expect(bar()!.textContent).toContain("Bob Builder");
    expect(ping()!.getAttribute("aria-checked")).toBe("false");

    // Unchanged, it is the same message; answering another is a new one.
    await enter();
    expect(sent[1]!.key).toBe(sent[0]!.key);
    pressReply("m2");
    outcome.ok = true;
    await enter();
    expect(sent[2]!.key).not.toBe(sent[0]!.key);
    // Each reply starts with the switch on.
    expect(sent[2]!.reply).toMatchObject({ message: { id: "m2" }, ping: true });

    expect(bar()).toBeNull();
    type("and a plain one");
    await enter();
    expect(sent[3]!.reply).toBeUndefined();
  });

  it("ends the reply when the room changes or the original is deleted", async ({
    expect,
  }) => {
    const original = msg("m1");
    const { update } = await mount([original]);
    type("kept");
    pressReply("m1");
    update({ room: { ...ROOM, id: crypto.randomUUID(), name: "other" } });
    expect(bar()).toBeNull();
    update({ room: ROOM });
    expect(bar()).toBeNull();

    pressReply("m1");
    expect(bar()).not.toBeNull();
    update({ messages: [{ ...original, body: "", deletedAt: "2026-12-18" }] });
    expect(bar()).toBeNull();
    expect(input().value).toBe("kept");
  });

  it("offers no reply to a reader, on a deleted message or on one still sending", async ({
    expect,
  }) => {
    const rows = [msg("m1"), msg("m2")];
    const { update } = await mount(rows, { sending: new Set(["m2"]) });
    const offered = () =>
      screen.queryAllByRole("button", { name: "Reply" }).length;
    expect(offered()).toBe(1);
    update({ canWrite: false });
    expect(offered()).toBe(0);
  });

  it("quotes the original above the reply, whatever it holds, and never groups a reply", async ({
    expect,
  }) => {
    const quote = (id: string, extra: object) => ({
      replyTo: { id, deleted: false, authorId: BOB, excerpt: "", ...extra },
    });
    await mount([
      msg("m1"),
      msg("text", quote("m1", { excerpt: "body of m1" })),
      msg("image", quote("m1", { file: "image" })),
      msg("file", quote("m1", { file: "file", excerpt: "the notes" })),
      msg(
        "bot",
        quote("a", {
          authorId: undefined,
          agent: "jarvis",
          agentId: JARVIS,
          agentName: "Jarvis",
          excerpt: "3 open quests",
        }),
      ),
      msg("deleted", { replyTo: { id: "x", deleted: true, excerpt: "" } }),
    ]);
    const line = (id: string) => within(row(id)).getByTestId("chat-reply-line");
    // The avatar's initials come first.
    expect(line("text").textContent).toBe("BB@Bob Builderbody of m1");
    expect(line("image").textContent).toBe("BB@Bob BuilderImage");
    expect(within(line("image")).getByTestId("chat-reply-image")).toBeTruthy();
    expect(line("file").textContent).toBe("BB@Bob Builderthe notes");
    expect(within(line("file")).getByTestId("chat-reply-file")).toBeTruthy();
    expect(line("bot").textContent).toBe("@Jarvis3 open quests");
    expect(line("deleted").textContent).toBe("Message deleted");
    expect(within(line("deleted")).queryByRole("button")).toBeNull();
    expect(row("text").getAttribute("data-continued")).toBeNull();
  });

  it("jumps to the original and highlights it, or says it is too far back", async ({
    expect,
  }) => {
    let pages = 0;
    const older = () => {
      pages += 1;
      setTimeout(() => view.update({ messages: [...rows] }), 0);
    };
    const rows = [
      msg("m1", { mentions: [ALICE] }),
      msg("near", {
        replyTo: { id: "m1", deleted: false, authorId: BOB, excerpt: "m1" },
      }),
      msg("far", {
        replyTo: { id: "old", deleted: false, authorId: BOB, excerpt: "old" },
      }),
    ];
    const view = await mount(rows, { hasMore: true, onLoadOlder: older });
    const jump = (id: string) =>
      fireEvent.click(within(row(id)).getByTestId("chat-reply-jump"));

    jump("near");
    await waitFor(() =>
      expect(row("m1").getAttribute("data-highlighted")).toBe("true"),
    );
    expect(row("m1").className).toContain("bg-hover");
    expect(pages).toBe(0);

    jump("far");
    expect(
      await screen.findByText(
        "That message is too far back to show.",
        {},
        // Ten pages, each a render of its own.
        { timeout: 10_000 },
      ),
    ).toBeTruthy();
    expect(pages).toBe(10);
  });

  it("shows a tapped message's bar until a tap elsewhere, and never for a mouse", async ({
    expect,
  }) => {
    await mount([msg("m1"), msg("m2")]);
    const hidden = (id: string) =>
      within(row(id))
        .getByTestId("chat-message-actions")
        .className.includes("opacity-0");
    const press = (target: Element, pointerType: string) => {
      const down = new MouseEvent("pointerdown", { bubbles: true });
      Object.defineProperty(down, "pointerType", { value: pointerType });
      fireEvent(target, down);
      fireEvent.click(target);
    };

    press(row("m1"), "mouse");
    expect(hidden("m1")).toBe(true);
    press(row("m1"), "touch");
    expect([hidden("m1"), hidden("m2")]).toEqual([false, true]);
    press(row("m2"), "touch");
    expect([hidden("m1"), hidden("m2")]).toEqual([true, false]);
    press(input(), "touch");
    expect(hidden("m2")).toBe(true);
  });
});
