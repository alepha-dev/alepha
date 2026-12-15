import { type Infer, z } from "alepha";

import { questUsageCostKindSchema } from "./questUsageCostKindSchema.ts";

/**
 * One usage entry as a caller records it (#E212, #Q5134): over the API, MCP
 * (`quest_usage_add`, `quest_complete`'s `usage`) and the CLI
 * (`lore quest usage add`). `source: "job"` is Lore's own, written when an
 * agent job ends, and never taken from a caller.
 */
export const questUsageInputSchema = z.object({
  agent: z
    .string()
    .min(1)
    .max(64)
    .describe(
      "The agent that did the work: `claude`, `copilot`, `antigravity`, `gemini-cli`, `codex`, or another id.",
    ),
  model: z
    .string()
    .max(128)
    .describe(
      "The model the figures are for, as the agent names it (`claude-opus-4-5`). One entry per model.",
    )
    .optional(),
  inputTokens: z
    .integer()
    .min(0)
    .describe("Fresh input tokens, the cache's reads and writes excluded.")
    .optional(),
  outputTokens: z.integer().min(0).describe("Output tokens.").optional(),
  cacheReadTokens: z
    .integer()
    .min(0)
    .describe("Input tokens read from the prompt cache.")
    .optional(),
  cacheWriteTokens: z
    .integer()
    .min(0)
    .describe("Input tokens written to the prompt cache.")
    .optional(),
  requests: z
    .integer()
    .min(0)
    .describe(
      "Requests, for an agent billed by the request (Copilot's premium requests).",
    )
    .optional(),
  turns: z.integer().min(0).describe("Agent turns.").optional(),
  durationSec: z
    .integer()
    .min(0)
    .describe("Wall time of the session's work on the quest, in seconds.")
    .optional(),
  costUsd: z
    .number()
    .min(0)
    .describe(
      "Dollars, only when the agent or its account says so; `costKind` then says what they are. Never estimated by hand: leave it out and Lore prices the tokens.",
    )
    .optional(),
  costKind: questUsageCostKindSchema
    .describe(
      "What `costUsd` is: `billed` (charged to an API-key account) or `api-equivalent` (what the tokens would cost at API prices, e.g. on a subscription). `unknown`, the default, when there is no `costUsd`.",
    )
    .optional(),
  source: z
    .enum(["measured", "self-reported"])
    .describe(
      "`measured`: read from the session's own log, as `lore quest usage add` does. `self-reported`: what you believe, with nothing to measure; shown as approximate and summed apart from the total. Never invent figures.",
    ),
});

export type QuestUsageInput = Infer<typeof questUsageInputSchema>;
