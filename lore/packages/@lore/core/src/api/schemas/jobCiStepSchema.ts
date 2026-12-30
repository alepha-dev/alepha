import { type Infer, z } from "alepha";

/**
 * Where a step or a job of a CI run is, whatever the CI. A cancelled one
 * counts as skipped: it says nothing of the code.
 */
export const JOB_CI_STATES = [
  "pending",
  "running",
  "passed",
  "failed",
  "skipped",
] as const;

export type JobCiState = (typeof JOB_CI_STATES)[number];

const base = z.object({
  name: z.string(),
  state: z.enum(JOB_CI_STATES),
  startedAt: z.string().optional(),
  /**
   * How long it took, once it ended.
   */
  ms: z.number().optional(),
  /**
   * How long it took in the last run that passed.
   */
  usualMs: z.number().optional(),
  /**
   * The last lines of its log: of a live step and of a failed one, on a CI
   * whose log Lore holds.
   */
  lines: z.array(z.string()).optional(),
  /**
   * Its log can be read.
   */
  log: z.boolean().optional(),
});

/**
 * One step of a CI job, with the tasks it runs when it says them.
 */
export const jobCiStepSchema = base.extend({
  tasks: z.array(base).optional(),
});

export type JobCiTask = Infer<typeof base>;
export type JobCiStep = Infer<typeof jobCiStepSchema>;
