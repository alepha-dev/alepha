import { LoreCoreMcp } from "@lore/core/mcp";
import { $module } from "alepha";

import { BotMemoryTools } from "./tools/BotMemoryTools.ts";
import { BotTools } from "./tools/BotTools.ts";
import { ChatAskTools } from "./tools/ChatAskTools.ts";
import { ChatCardTools } from "./tools/ChatCardTools.ts";
import { ChatTools } from "./tools/ChatTools.ts";
import { SessionWakeTools } from "./tools/SessionWakeTools.ts";

/**
 * The MCP tools of `@lore/chat` (#E161).
 *
 * Registered by `apps/lore/src/main.server.ts` beside `LoreChatApi`.
 *
 * @module
 */
export const LoreChatMcp = $module({
  name: "lore.chat.mcp",
  // Core first: booting this module alone boots what it depends on.
  imports: [LoreCoreMcp],
  // `chat_*` (#Q3933), `bot_*` (#Q4200), `memory_update` (#Q4897), `ask`
  // (#Q5764), `session_wake_*` (#Q5803) and `card_show` (#E249).
  services: [
    ChatTools,
    BotTools,
    BotMemoryTools,
    ChatAskTools,
    ChatCardTools,
    SessionWakeTools,
  ],
});

export { BotMemoryTools } from "./tools/BotMemoryTools.ts";
export { BotTools } from "./tools/BotTools.ts";
export { ChatAskTools } from "./tools/ChatAskTools.ts";
export { ChatCardTools } from "./tools/ChatCardTools.ts";
export { ChatTools } from "./tools/ChatTools.ts";
export { SessionWakeTools } from "./tools/SessionWakeTools.ts";
