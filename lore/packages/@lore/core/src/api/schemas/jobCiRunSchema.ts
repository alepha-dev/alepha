import { type Infer, z } from "alepha";

import { JOB_CI_STATES, jobCiStepSchema } from "./jobCiStepSchema.ts";

/**
 * The CI a run is on: Lore's own, or GitHub Actions.
 */
export const JOB_CI_PROVIDERS = ["lore", "github"] as const;

export type JobCiProvider = (typeof JOB_CI_PROVIDERS)[number];

/**
 * One job of a CI run. One that has not started yet, read from the last run
 * that passed, has a made-up `id`.
 */
export const jobCiJobSchema = z.object({
  id: z.string(),
  name: z.string(),
  state: z.enum(JOB_CI_STATES),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  usualMs: z.number().optional(),
  /**
   * Its page on the CI, when that is not Lore.
   */
  url: z.string().optional(),
  steps: z.array(jobCiStepSchema),
});

export type JobCiJob = Infer<typeof jobCiJobSchema>;

/**
 * A CI run an agent job started (#E266), in one shape whatever the CI.
 */
export const jobCiRunSchema = z.object({
  ci: z.enum(JOB_CI_PROVIDERS),
  id: z.string(),
  /**
   * The `host_jobs.id` of the agent job that started it.
   */
  jobId: z.string(),
  name: z.string(),
  ref: z.string(),
  inputs: z.array(z.string()).optional(),
  /**
   * `starting`: asked, and not on the CI yet. `queued`: there, and waiting
   * for a machine.
   */
  status: z.enum([
    "starting",
    "queued",
    "running",
    "passed",
    "failed",
    "timed_out",
    "cancelled",
  ]),
  /**
   * The machine a queued run waits for, when it is known.
   */
  waitsFor: z.string().optional(),
  number: z.integer().optional(),
  url: z.string().optional(),
  requestedAt: z.string(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  usualMs: z.number().optional(),
  jobs: z.array(jobCiJobSchema),
});

export type JobCiRun = Infer<typeof jobCiRunSchema>;
