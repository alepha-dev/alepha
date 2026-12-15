import { type Infer, z } from "alepha";

/**
 * A sum of usage entries (#E212, #Q5134): the dollars by what they are,
 * the entries with no dollars counted apart (`unpriced`, never read as
 * $0), and the tokens, requests, turns and time under them.
 */
export const questUsageSumSchema = z.object({
  entries: z.integer().describe("How many entries this sums."),
  costUsd: z
    .number()
    .describe("Every known dollar: billed plus API-equivalent."),
  billedUsd: z.number(),
  apiEquivalentUsd: z.number(),
  unpriced: z
    .integer()
    .describe(
      "Entries whose cost is unknown: their dollars are missing from `costUsd`, not zero.",
    ),
  inputTokens: z.integer(),
  outputTokens: z.integer(),
  cacheReadTokens: z.integer(),
  cacheWriteTokens: z.integer(),
  requests: z.integer(),
  turns: z.integer(),
  durationSec: z.integer(),
});

export type QuestUsageSum = Infer<typeof questUsageSumSchema>;
