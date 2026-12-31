import { type Infer, z } from "alepha";

/**
 * What an agent job's run cost (#Q4293), as its agent CLI said in its final
 * result line and Bay sent with the job's end: turns, tokens in (the
 * cache's reads and writes included) and out, and dollars. Each absent when
 * the CLI did not say it.
 *
 * Since #Q5135 also the cache's reads and writes apart, the split per model
 * (Claude's `modelUsage`, fresh input apart from the cache there), the
 * agent that ran and the variable its account signed in with
 * (`ANTHROPIC_API_KEY` bills, an OAuth token does not). An older Bay sends
 * none of them: cache unknown.
 */
export const hostJobTotalsSchema = z.object({
  turns: z.integer().min(0).optional(),
  inputTokens: z.integer().min(0).optional(),
  outputTokens: z.integer().min(0).optional(),
  cacheReadTokens: z.integer().min(0).optional(),
  cacheWriteTokens: z.integer().min(0).optional(),
  costUsd: z.number().min(0).optional(),
  models: z
    .array(
      z.object({
        model: z.string().max(128),
        inputTokens: z.integer().min(0).optional(),
        outputTokens: z.integer().min(0).optional(),
        cacheReadTokens: z.integer().min(0).optional(),
        cacheWriteTokens: z.integer().min(0).optional(),
        costUsd: z.number().min(0).optional(),
      }),
    )
    .max(16)
    .optional(),
  agent: z.string().max(32).optional(),
  accountEnv: z.string().max(64).optional(),
});

export type HostJobTotals = Infer<typeof hostJobTotalsSchema>;
