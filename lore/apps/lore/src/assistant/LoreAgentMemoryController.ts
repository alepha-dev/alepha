import { $inject, z } from "alepha";
import { $secure } from "alepha/security";
import { $action } from "alepha/server";

import { LoreAgentMemory } from "./LoreAgentMemory.ts";

/**
 * `memory_update`, a project chat agent's own tool (#Q4612): offered to an
 * agent's run alongside its other tools, never to `@lore`, and running with
 * no confirmation card. It has no reason to be an MCP tool: it writes the
 * memory of the agent whose run it is part of, and outside a run there is
 * none, so it refuses.
 */
export class LoreAgentMemoryController {
  protected readonly memory = $inject(LoreAgentMemory);

  public readonly memory_update = $action({
    method: "POST",
    path: "/assistant/memory",
    group: "ai",
    description: `Rewrite your memory, what you will know in your next conversations: call it when the member asks you to remember something, states a preference, or tells you a fact that will matter next time. It replaces the whole memory, so send all of it, what you keep and what you add. At most ${LoreAgentMemory.CAP} characters: past that, compact it rather than append.`,
    use: [$secure()],
    schema: {
      body: z.object({
        content: z.text({ size: "rich" }),
      }),
      response: z.object({
        id: z.uuid(),
        shortId: z.integer(),
        length: z.integer(),
      }),
    },
    handler: ({ body, user }) => this.memory.write(body.content, user),
  });
}
