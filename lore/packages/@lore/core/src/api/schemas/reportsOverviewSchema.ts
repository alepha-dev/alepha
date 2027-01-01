import { type Infer, z } from "alepha";

import {
  reportsFigureSchema,
  reportsPeriodSchema,
  reportsPointSchema,
} from "./reportsFigureSchema.ts";

/**
 * What needs a look, in the order the tab lists it: what blocks others, what
 * is broken, what failed, what is taking long.
 */
export const REPORTS_ATTENTION_KINDS = [
  "blocker",
  "error",
  "job",
  "quest",
] as const;

export const reportsAttentionSchema = z.object({
  kind: z.enum(REPORTS_ATTENTION_KINDS),
  /**
   * What its page is addressed by: a quest's number, an error's or a job's id.
   */
  id: z.text(),
  title: z.string(),
  /**
   * How many quests a blocker holds up, or how many times an error came.
   */
  count: z.integer().optional(),
  /**
   * When the job was asked for.
   */
  at: z.datetime().optional(),
  /**
   * Since the quest was accepted.
   */
  minutes: z.number().optional(),
});

/**
 * The Reports Overview tab (#Q5981): a part from each module the project has
 * and the reader may read. A part that is absent draws no tile.
 */
export const reportsOverviewSchema = z.object({
  flow: z
    .object({
      period: reportsPeriodSchema,
      completed: reportsFigureSchema,
      created: z.array(reportsPointSchema),
      open: z.integer(),
      cycle: reportsFigureSchema,
      cycleP85: z.number().optional(),
    })
    .optional(),
  feedback: z
    .object({ received: reportsFigureSchema, answered: z.number().optional() })
    .optional(),
  /**
   * The release the work goes to now.
   */
  release: z
    .object({ name: z.text(), done: z.integer(), total: z.integer() })
    .optional(),
  jobs: z
    .object({
      jobs: reportsFigureSchema,
      succeeded: z.number().optional(),
      since: z.text().optional(),
    })
    .optional(),
  delivery: z
    .object({
      deploys: reportsFigureSchema,
      failed: z.integer(),
      errorsOpen: z.integer(),
      errorsOpened: reportsFigureSchema,
      errorsFixed: z.integer(),
    })
    .optional(),
  quality: z
    .object({
      coverage: reportsFigureSchema,
      tests: z.integer(),
      failing: z.integer(),
    })
    .optional(),
  /**
   * The whole verify in minutes, and the packed size of every app in bytes.
   */
  build: z
    .object({
      branch: z.text(),
      machine: z.text().optional(),
      verify: reportsFigureSchema,
      packed: reportsFigureSchema,
    })
    .optional(),
  folios: z
    .object({ total: z.integer(), created: reportsFigureSchema })
    .optional(),
  attention: z.array(reportsAttentionSchema),
});

export type ReportsAttention = Infer<typeof reportsAttentionSchema>;
export type ReportsOverview = Infer<typeof reportsOverviewSchema>;
