import { type Infer, z } from "alepha";

import {
  reportsFigureSchema,
  reportsPeriodSchema,
  reportsPointSchema,
} from "./reportsFigureSchema.ts";

const share = z.object({
  /**
   * The value the matching filter takes, empty for what has none.
   */
  key: z.text(),
  jobs: z.integer(),
  failed: z.integer(),
  /**
   * Minutes from start to end, the median.
   */
  minutes: z.number().optional(),
  tokens: z.number(),
});

/**
 * What a job came to, as a report says it: a timed out job failed.
 */
export const reportsJobResultSchema = z.enum([
  "succeeded",
  "failed",
  "cancelled",
  "running",
]);

export type ReportsJobResult = Infer<typeof reportsJobResultSchema>;

/**
 * The Reports Agents tab (#Q5977): what the project's agent jobs did, how long
 * they ran and how many tokens they wrote. A job counts on the day it was
 * asked for. Tokens, never money: what one costs is between the project and
 * its provider.
 */
export const reportsAgentsSchema = z.object({
  period: reportsPeriodSchema,
  /**
   * The day of the project's first job, when that is inside the period: every
   * line starts there.
   */
  since: z.text().optional(),
  jobs: reportsFigureSchema,
  /**
   * The share of ended jobs that succeeded, 0 to 100. A cancelled job counts
   * as ended.
   */
  succeeded: reportsFigureSchema,
  failed: z.integer(),
  cancelled: z.integer(),
  /**
   * Minutes from start to end, the median.
   */
  runTime: reportsFigureSchema,
  /**
   * And added up.
   */
  runMinutes: z.number(),
  tokens: reportsFigureSchema,
  results: z.object({
    succeeded: z.array(reportsPointSchema),
    failed: z.array(reportsPointSchema),
    cancelled: z.array(reportsPointSchema),
  }),
  by: z.object({
    prompt: z.array(share),
    machine: z.array(share),
    startedBy: z.array(share),
  }),
  /**
   * The last failed ones.
   */
  failures: z.array(
    z.object({
      id: z.uuid(),
      prompt: z.text(),
      /**
       * The first line of why, plain text.
       */
      reason: z.string().optional(),
      machine: z.text().optional(),
      at: z.datetime(),
    }),
  ),
  /**
   * What ran in the period, before the filters: the filters' options.
   */
  options: z.object({
    prompt: z.array(z.text()),
    machine: z.array(z.text()),
    startedBy: z.array(z.text()),
  }),
});

export type ReportsAgents = Infer<typeof reportsAgentsSchema>;
