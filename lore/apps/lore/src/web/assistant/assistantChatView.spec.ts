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
