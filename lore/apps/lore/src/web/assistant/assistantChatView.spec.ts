import type { ChatMessageResource } from "@lore/chat/schemas";
import { describe, it } from "vitest";

import { deriveView, type OptimisticUserMessage } from "./assistantChatView.ts";

const KEY = "0b7c1d1e-5f7a-4c1b-9f55-7c8f3b0a1d2e";

const stored = (
  extra: Partial<ChatMessageResource> = {},
): ChatMessageResource => ({
  id: "0193f000-0000-7000-8000-000000000001",
  roomId: "r1",
  createdAt: "2026-12-20T18:00:00Z",
  authorId: "u1",
  body: "Hello",
  mentions: [],
  references: [],
  reactions: [],
  attachments: [],
  ...extra,
});

const optimistic: OptimisticUserMessage = {
  id: "local-1",
  idempotencyKey: KEY,
  body: "Hello",
};

describe("deriveView, the optimistic user message (#Q5754)", () => {
  it("draws the optimistic copy while nothing stored carries its key", ({
    expect,
  }) => {
    const view = deriveView([], optimistic);
    expect(view.items.map((it) => it.id)).toEqual(["local-1"]);
  });

  it("drops the optimistic copy once the live frame brings the stored message, before the reply", ({
    expect,
  }) => {
    const view = deriveView([stored({ idempotencyKey: KEY })], optimistic);
    expect(view.items.map((it) => it.id)).toEqual([
      "0193f000-0000-7000-8000-000000000001",
    ]);
  });

  it("draws the message once when the reply lands first and clears the optimistic copy", ({
    expect,
  }) => {
    const view = deriveView([stored({ idempotencyKey: KEY })], undefined);
    expect(view.items).toHaveLength(1);
  });

  it("matches on the key, not the body: a stored message with the same words keeps the copy", ({
    expect,
  }) => {
    const view = deriveView(
      [stored({ idempotencyKey: "another-key" })],
      optimistic,
    );
    expect(view.items.map((it) => it.id)).toEqual([
      "0193f000-0000-7000-8000-000000000001",
      "local-1",
    ]);
  });
});

describe("deriveView, a woken session (#Q5803)", () => {
  it("draws Lore's wake message as a notice, never as the member's bubble", ({
    expect,
  }) => {
    const view = deriveView(
      [
        stored({
          body: "Lore woke this session: the timer you set ran out.",
          wake: {
            wakeId: "0193f000-0000-7000-8000-0000000000aa",
            kind: "timer",
            note: "Check #Q12",
          },
        }),
      ],
      undefined,
      (wake) => `Woken: ${wake.note}`,
    );
    expect(view.items[0]).toMatchObject({
      role: "user",
      notice: "Woken: Check #Q12",
    });
  });
});

describe("deriveView, who wrote a message (#Q6598)", () => {
  it("marks what the reader did not write, a person's or a job's own prompt", ({
    expect,
  }) => {
    const { items } = deriveView(
      [
        stored({ id: "mine" }),
        stored({ id: "theirs", authorId: "u2" }),
        stored({ id: "prompt", authorId: undefined }),
      ],
      optimistic,
      undefined,
      "u1",
    );
    expect(items.map((it) => [it.id, it.byOther ?? false])).toEqual([
      ["mine", false],
      ["theirs", true],
      ["prompt", true],
      ["local-1", false],
    ]);
  });
});

describe("deriveView, a bot's cards (#E249, #Q5879)", () => {
  it("hangs each card on the card_show step that showed it, skipping a refused call", ({
    expect,
  }) => {
    const card = { v: 1, blocks: [{ type: "text", text: "A plan" }] };
    const view = deriveView([
      stored({
        id: "0193f000-0000-7000-8000-000000000002",
        authorId: undefined,
        agent: "lore",
        body: "Here.",
        cards: [card],
        agentRun: {
          status: "done",
          mentionerId: "u1",
          tools: [
            { name: "mcp__lore__card_show", state: "failed" },
            { name: "quest_list", state: "done" },
            { name: "mcp__lore__card_show", state: "done" },
          ],
        },
      }),
    ]);
    const steps = view.items.filter((it) => it.role === "tool");
    expect(steps.map((it) => it.card)).toEqual([
      undefined,
      undefined,
      {
        loreCard: {
          messageId: "0193f000-0000-7000-8000-000000000002",
          roomId: "r1",
          index: 0,
          card,
        },
      },
    ]);
  });
});

/**
 * A personal conversation reads in the order the bot wrote it (#Q5914).
 */
describe("deriveView, a chat session in order (#Q5914)", () => {
  const ID = "0193f000-0000-7000-8000-000000000002";
  const plan = { v: 1, title: "Plan", blocks: [{ type: "text", text: "A" }] };
  const ask = {
    v: 1,
    title: "Create it?",
    blocks: [
      { type: "text", text: "Two quests." },
      { type: "actions", buttons: [{ label: "Yes", posts: "yes" }] },
    ],
  };
  type Run = NonNullable<ChatMessageResource["agentRun"]>;
  const answer = (
    body: string,
    cards: ChatMessageResource["cards"],
    tools: Run["tools"],
    status: Run["status"] = "done",
  ) =>
    stored({
      id: ID,
      authorId: undefined,
      agent: "lore",
      body,
      cards,
      agentRun: { status, mentionerId: "u1", tools },
    });
  const show = (at?: number, cardIndex?: number) => ({
    name: "card_show",
    state: "done" as const,
    ...(at !== undefined ? { at } : {}),
    ...(cardIndex !== undefined ? { cardIndex } : {}),
  });
  /**
   * The thread as a reader meets it: text, or the card drawn, by its place.
   */
  const read = (view: ReturnType<typeof deriveView>) =>
    view.items.map((it) => {
      if (it.role !== "tool") return it.content;
      const lore = (
        it.card as { loreCard: { index: number; input?: boolean } } | undefined
      )?.loreCard;
      return lore
        ? `${lore.input ? "input" : "card"} ${lore.index}`
        : `step ${it.name}`;
    });
  const cardAt = (view: ReturnType<typeof deriveView>, at: number) =>
    (view.items[at]!.card as { loreCard: { card: typeof ask } }).loreCard.card;

  it("draws text, card, text, card, text as they were written", ({
    expect,
  }) => {
    const view = deriveView([
      answer(
        "First.\n\nThen.\n\nDone.",
        [plan, plan],
        [show(6, 0), show(13, 1)],
      ),
    ]);
    expect(read(view)).toEqual([
      "First.",
      "card 0",
      "Then.",
      "card 1",
      "Done.",
    ]);
    // The last text carries the message's id, for its actions.
    expect(view.items.at(-1)!.id).toBe(ID);
  });

  it("puts a waiting card's input after the closing text, and its question there alone", ({
    expect,
  }) => {
    const view = deriveView([
      answer("Here.\n\nPick one.", [ask], [show(5, 0)]),
    ]);
    expect(read(view)).toEqual(["Here.", "card 0", "Pick one.", "input 0"]);
    expect(cardAt(view, 1)).toEqual({
      v: 1,
      blocks: [{ type: "text", text: "Two quests." }],
    });
    expect(cardAt(view, 3)).toEqual(ask);
  });

  it("asks nothing while the turn runs, and says the question once", ({
    expect,
  }) => {
    const view = deriveView([
      answer("Here.\n\nPick", [ask], [show(5, 0)], "running"),
    ]);
    expect(read(view)).toEqual(["Here.", "card 0"]);
    expect(view.streaming).toBe("Pick");
    expect(cardAt(view, 1)).toEqual({
      v: 1,
      title: "Create it?",
      blocks: [{ type: "text", text: "Two quests." }],
    });
  });

  it("leaves a plain step where a card held its input alone, and once answered too, live or reloaded (#Q6603)", ({
    expect,
  }) => {
    const bare = { v: 1, title: "Create it?", blocks: [ask.blocks[1]!] };
    expect(read(deriveView([answer("Here.", [bare], [show(5, 0)])]))).toEqual([
      "Here.",
      "step card_show",
      "input 0",
    ]);
    const answered = {
      ...bare,
      answer: {
        at: "2026-12-21T10:00:00.000Z",
        by: "u1",
        value: { posts: "yes" },
      },
    };
    for (const status of ["done", "running"] as const) {
      const view = deriveView([
        answer("Here.", [answered], [show(5, 0)], status),
      ]);
      expect(read(view)).toEqual(["Here.", "step card_show"]);
    }
  });

  it("keeps an answered card that also shows something, and asks nothing (#Q6603)", ({
    expect,
  }) => {
    const answered = {
      ...ask,
      answer: {
        at: "2026-12-21T10:00:00.000Z",
        by: "u1",
        value: { posts: "yes" },
      },
    };
    const view = deriveView([answer("Here.", [answered], [show(5, 0)])]);
    expect(read(view)).toEqual(["Here.", "card 0"]);
    expect(cardAt(view, 1)).toEqual(answered);
  });

  it("draws each card under the call that stored it, whatever order they ended in", ({
    expect,
  }) => {
    const view = deriveView([
      answer("Both.", [plan, plan], [show(5, 1), show(5, 0)]),
    ]);
    expect(read(view)).toEqual(["Both.", "card 1", "card 0"]);
  });

  it("gives a step that names no card the next one unclaimed", ({ expect }) => {
    const view = deriveView([
      answer("Both.", [plan, plan, plan], [show(5), show(5, 0), show(5)]),
    ]);
    expect(read(view)).toEqual(["Both.", "card 1", "card 0", "card 2"]);
  });

  it("keeps an older answer's steps first, its text after them", ({
    expect,
  }) => {
    const view = deriveView([
      answer("All of it.", [plan, plan], [show(), show()]),
    ]);
    expect(read(view)).toEqual(["card 0", "card 1", "All of it."]);
  });
});

describe("deriveView, when a line is dated (#Q5756, #Q6941)", () => {
  it("dates a reply by when its run finished, and by its message until then", ({
    expect,
  }) => {
    const reply = (id: string, finishedAt?: string) =>
      stored({
        id,
        authorId: undefined,
        agent: "lore",
        body: "Done.",
        agentRun: {
          status: finishedAt ? "done" : "failed",
          mentionerId: "u1",
          tools: [],
          ...(finishedAt ? { finishedAt } : {}),
        },
      });
    const { items } = deriveView([
      stored({ id: "asked" }),
      reply("finished", "2026-12-20T18:04:00Z"),
      reply("undated"),
      stored({ id: "next" }),
    ]);
    expect(
      items.map((it) => [it.id, (it as { createdAt?: string }).createdAt]),
    ).toEqual([
      ["asked", "2026-12-20T18:00:00Z"],
      ["finished", "2026-12-20T18:04:00Z"],
      ["undated", "2026-12-20T18:00:00Z"],
      ["next", "2026-12-20T18:00:00Z"],
    ]);
  });
});
