import { LoreCoreMcp } from "@lore/core/mcp";
import { $module } from "alepha";

import { ChatAskTools } from "./tools/ChatAskTools.ts";
import { ChatMemoryTools } from "./tools/ChatMemoryTools.ts";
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
  // `chat_*` (#Q3933), `memory_update` (#Q4897), `ask` (#Q5764) and
  // `session_wake_*` (#Q5803).
  services: [ChatTools, ChatMemoryTools, ChatAskTools, SessionWakeTools],
});

export { ChatAskTools } from "./tools/ChatAskTools.ts";
export { ChatMemoryTools } from "./tools/ChatMemoryTools.ts";
export { ChatTools } from "./tools/ChatTools.ts";
export { SessionWakeTools } from "./tools/SessionWakeTools.ts";
