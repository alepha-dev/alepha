import { describe, expect, it } from "vitest";

import type { ChatMessageResource } from "../../../api/schemas/chatMessageResourceSchema.ts";
import { epicsUnderDiscussion } from "./epicsUnderDiscussion.ts";

const message = (over: Partial<ChatMessageResource>): ChatMessageResource =>
  ({
    id: "m",
    roomId: "r",
    createdAt: "2026-12-21T10:00:00.000Z",
    body: "",
    mentions: [],
    references: [],
    reactions: [],
    attachments: [],
    ...over,
  }) as ChatMessageResource;

describe("epicsUnderDiscussion (#Q5880)", () => {
  it("reads the epics the last bot answer names, by reference and in its text", () => {
    expect(
      epicsUnderDiscussion([
        message({ agent: "reviewer", body: "About #E3" }),
        message({ authorId: "u1", body: "and #E9?" }),
        message({
          agent: "reviewer",
          body: "The review of #E12 has two questions; see also #E12.",
          references: ["E14", "Q5"],
        }),
        message({ authorId: "u1", body: "ok" }),
      ]),
    ).toEqual([14, 12]);
  });

  it("names none when no bot answered, or the last answer names no epic", () => {
    expect(epicsUnderDiscussion([message({ body: "#E3" })])).toEqual([]);
    expect(
      epicsUnderDiscussion([
        message({ agent: "lore", body: "#E3" }),
        message({ agent: "lore", body: "Nothing here" }),
      ]),
    ).toEqual([]);
  });
});
