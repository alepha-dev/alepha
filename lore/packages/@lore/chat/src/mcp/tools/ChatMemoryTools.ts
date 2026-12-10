import { $inject, Alepha, z } from "alepha";
import { $tool } from "alepha/mcp";
import type { UserAccountToken } from "alepha/security";

import { ChatAgentMemoryService } from "../../api/services/ChatAgentMemoryService.ts";

/**
 * MCP tool for a project chat agent to rewrite its own memory folio
 * (#Q4612, #Q4897).
 *
 * Accepts ONLY a chat job key with `chatAgentId` set (never taking an agent id
 * in arguments), is hidden from `tools/list` for every other caller via
 * `JobKeyService`'s `mcp:tool:list:before` hook, and runs without a
 * confirmation card.
 */
export class ChatMemoryTools {
  protected readonly alepha = $inject(Alepha);
  protected readonly memory = $inject(ChatAgentMemoryService);

  memory_update = $tool({
    description: `Rewrite your memory, what you will know in your next conversations: call it when the member asks you to remember something, states a preference, or tells you a fact that will matter next time. It replaces the whole memory, so send all of it, what you keep and what you add. At most ${ChatAgentMemoryService.CAP} characters: past that, compact it rather than append.`,
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: z.object({
        content: z.text({ size: "rich" }),
      }),
      result: z.object({
        id: z.uuid(),
        shortId: z.integer(),
        length: z.integer(),
      }),
    },
    handler: async ({ params, context }) => {
      const request = this.alepha.store.get("alepha.http.request") as
        | { user?: UserAccountToken }
        | undefined;
      const user =
        request?.user ?? (context?.data as UserAccountToken | undefined);
      return this.memory.write(params.content, user);
    },
  });
}
