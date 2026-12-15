import { type Infer, z } from "alepha";

import { questUsageCostKindSchema } from "./questUsageCostKindSchema.ts";
import { questUsageSourceSchema } from "./questUsageSourceSchema.ts";

/**
 * One usage entry of a quest as it is read back (#E212, #Q5134).
 */
export const questUsageEntrySchema = z.object({
  id: z.uuid(),
  createdAt: z.datetime(),
  agent: z.string(),
  model: z.string().optional(),
  inputTokens: z.integer().optional(),
  outputTokens: z.integer().optional(),
  cacheReadTokens: z.integer().optional(),
  cacheWriteTokens: z.integer().optional(),
  requests: z.integer().optional(),
  turns: z.integer().optional(),
  durationSec: z.integer().optional(),
  costUsd: z.number().optional(),
  costKind: questUsageCostKindSchema,
  source: questUsageSourceSchema,
  authorId: z.uuid().optional(),
  jobId: z.uuid().optional(),
  split: z
    .enum(["time", "message"])
    .describe(
      "A job entry cut from a job that worked several quests, and how: `message`, each quest got what the job's own transcript says was spent while it was worked (exact); `time`, the share of the job matching the time it spent on it (approximate).",
    )
    .optional(),
  priceRef: z.string().optional(),
});

export type QuestUsageEntry = Infer<typeof questUsageEntrySchema>;
