import { $inject, Alepha, z } from "alepha";
import { $tool } from "alepha/mcp";
import type { UserAccountToken } from "alepha/security";

import { BotMemoryService } from "../../api/services/BotMemoryService.ts";

/**
 * MCP tool for a bot to rewrite its own memory folio (#Q4612, #Q4897,
 * #Q5993), in a chat or in a job.
 *
 * Accepts ONLY a job key that names a bot (never taking a bot in arguments),
 * is hidden from `tools/list` for every other caller via `JobKeyService`'s
 * `mcp:tool:list:before` hook, and runs without a confirmation card.
 */
export class BotMemoryTools {
  protected readonly alepha = $inject(Alepha);
  protected readonly memory = $inject(BotMemoryService);

  memory_update = $tool({
    description: `Rewrite your memory, what you will know in your next conversations and runs: call it when the member asks you to remember something, states a preference, or when you learn a fact that will matter next time. It replaces the whole memory, so send all of it, what you keep and what you add, with the version you read: a memory that changed since is refused with its text, for you to merge. At most ${BotMemoryService.CAP} characters: past that, compact it rather than append.`,
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: z.object({
        content: z.text({ size: "rich" }),
        version: z
          .integer()
          .min(0)
          .describe(
            "The version of the memory this one replaces, as your instructions or the last call gave it. 0 when you had none.",
          )
          .optional(),
      }),
      result: z.object({
        id: z.uuid(),
        shortId: z.integer(),
        length: z.integer(),
        version: z.integer(),
      }),
    },
    handler: async ({ params, context }) => {
      const request = this.alepha.store.get("alepha.http.request") as
        | { user?: UserAccountToken }
        | undefined;
      const user =
        request?.user ?? (context?.data as UserAccountToken | undefined);
      return this.memory.write(params, user);
    },
  });
}
