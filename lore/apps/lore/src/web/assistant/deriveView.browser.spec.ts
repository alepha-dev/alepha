import type { ChatMessageResource } from "@lore/chat/api";
import { describe, it } from "vitest";

import { deriveView } from "./useAssistantChat.ts";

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
  it("dates a user line by its message and a reply by when its run finished", ({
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
        agentRun: {
          status: "done",
          finishedAt: "2026-12-20T10:04:00.000Z",
        } as ChatMessageResource["agentRun"],
      }),
      message({
        id: "b",
        agent: "lore",
        body: "Nothing ran.",
        createdAt: "2026-12-20T10:05:00.000Z",
      }),
    ]);

    expect(
      view.items.map((item) => [item.id, item.role, item.createdAt]),
    ).toEqual([
      ["q", "user", "2026-12-20T10:00:00.000Z"],
      ["a", "assistant", "2026-12-20T10:04:00.000Z"],
      ["b", "assistant", "2026-12-20T10:05:00.000Z"],
    ]);
  });
});
