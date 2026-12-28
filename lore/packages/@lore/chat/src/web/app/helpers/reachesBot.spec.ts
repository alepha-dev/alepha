import { describe, it } from "vitest";

import type { ChatMessageResource } from "../../../schemas/index.ts";
import { reachesBot } from "./reachesBot.ts";

const bots = [{ handle: "lore" }, { handle: "Release-Bot" }];
const by = (author: Partial<ChatMessageResource>) =>
  author as ChatMessageResource;

describe("reachesBot", () => {
  it("is a message that names a bot", ({ expect }) => {
    for (const body of ["@lore hi", "hey @LORE.", "(@release-bot)"]) {
      expect(reachesBot(body, bots), body).toBe(true);
    }
    for (const body of ["hi", "@ada", "a@lore.app", "@lorem", "lore"]) {
      expect(reachesBot(body, bots), body).toBe(false);
    }
  });

  it("is a reply that pings the bot it answers", ({ expect }) => {
    const bot = by({ agent: "lore" });
    expect(reachesBot("yes", bots, { message: bot, ping: true })).toBe(true);
    expect(reachesBot("yes", bots, { message: bot, ping: false })).toBe(false);
    const ada = by({ authorId: "ada" });
    expect(reachesBot("yes", bots, { message: ada, ping: true })).toBe(false);
  });
});
