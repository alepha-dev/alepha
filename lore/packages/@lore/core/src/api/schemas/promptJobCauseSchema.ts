import { type Infer, z } from "alepha";

/**
 * What started a run (#Q4275, #Q4982): a member by hand (`hand`, the job's
 * `startedBy`), a project event (`event`, with its name), the prompt's
 * schedule (`schedule`), or an automatic continuation after a context-size
 * cutoff (`continuation`, naming its `parentJobId`, 1-based `attempt`,
 * `reason`, and the root run's `origin`).
 */
export const promptJobCauseSchema = z.object({
  kind: z.enum(["hand", "event", "schedule", "continuation"]),
  event: z.string().max(64).optional(),
  parentJobId: z.uuid().optional(),
  attempt: z.integer().min(1).max(20).optional(),
  reason: z.string().max(64).optional(),
  origin: z.enum(["hand", "event", "schedule"]).optional(),
});

export type PromptJobCause = Infer<typeof promptJobCauseSchema>;
