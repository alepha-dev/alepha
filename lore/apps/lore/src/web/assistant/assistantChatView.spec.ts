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
