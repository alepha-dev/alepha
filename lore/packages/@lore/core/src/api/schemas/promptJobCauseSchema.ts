import { type Infer, z } from "alepha";

/**
 * What started a run (#Q4275, #Q4982): a member by hand (`hand`, the job's
 * `startedBy`), a project event (`event`, with its name), the prompt's
 * schedule (`schedule`), or an automatic continuation after a context-size
 * cutoff (`continuation`, naming its `parentJobId`, 1-based `attempt`,
 * `reason`, and the root run's `origin`), or the Lander (`landing`,
 * #Q5101, #E246: the landing job of the Quest Flow branches; `byHand` when a
 * member asked Land now, which lands even while the project's jobs are
 * frozen), or the run before it (`chain`, #Q5818: a `work-loose-quests` or
 * `work-epic` run that ended with work left starts the next at once, naming
 * its `parentJobId` and the root run's `origin`).
 */
export const promptJobCauseSchema = z.object({
  kind: z.enum([
    "hand",
    "event",
    "schedule",
    "continuation",
    "landing",
    "chain",
  ]),
  event: z.string().max(64).optional(),
  parentJobId: z.uuid().optional(),
  attempt: z.integer().min(1).max(20).optional(),
  reason: z.string().max(64).optional(),
  origin: z.enum(["hand", "event", "schedule", "landing"]).optional(),
  byHand: z.boolean().optional(),
});

export type PromptJobCause = Infer<typeof promptJobCauseSchema>;
