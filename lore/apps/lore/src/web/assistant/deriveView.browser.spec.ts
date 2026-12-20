import type { ChatMessageResource } from "@lore/chat/api";
import { describe, it } from "vitest";

import { deriveView } from "./assistantChatView.ts";

const message = (
  over: Partial<ChatMessageResource> & Pick<ChatMessageResource, "id">,
): ChatMessageResource =>
  ({
    roomId: "room",
    createdAt: "2026-12-20T10:00:00.000Z",
    body: "",
    mentions: [],
    references: [],
    reactions: [],
    attachments: [],
    ...over,
  }) as ChatMessageResource;

describe("deriveView (#Q5756)", () => {
  it("carries each stored message's createdAt onto its user and assistant lines", ({
    expect,
  }) => {
    const view = deriveView([
      message({
        id: "q",
        authorId: "u1",
        body: "Is it done?",
        createdAt: "2026-12-20T10:00:00.000Z",
      }),
      message({
        id: "a",
        agent: "lore",
        body: "Yes.",
        createdAt: "2026-12-20T10:01:00.000Z",
        agentRun: { status: "done" } as ChatMessageResource["agentRun"],
      }),
    ]);

    expect(
      view.items.map((item) => [item.id, item.role, item.createdAt]),
    ).toEqual([
      ["q", "user", "2026-12-20T10:00:00.000Z"],
      ["a", "assistant", "2026-12-20T10:01:00.000Z"],
    ]);
  });
});
