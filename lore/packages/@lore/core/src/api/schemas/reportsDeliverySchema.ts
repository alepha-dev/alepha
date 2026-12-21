import { type Infer, z } from "alepha";

import {
  reportsFigureSchema,
  reportsPeriodSchema,
  reportsPointSchema,
} from "./reportsFigureSchema.ts";

/**
 * ⚠️ `name` and `message` come from whoever sent the error: plain text, always.
 */
const error = z.object({
  id: z.integer(),
  name: z.string(),
  message: z.string(),
  count: z.number(),
  /**
   * `quest` has one still at work on it, `fixed` one that is done. `resolved`
   * was closed by a member, with no quest.
   */
  state: z.enum(["open", "quest", "fixed", "resolved"]),
});

/**
 * The Reports Delivery tab (#Q5978): what was deployed, and what broke.
 */
export const reportsDeliverySchema = z.object({
  period: reportsPeriodSchema,
  /**
   * The deploys that ended, either way.
   */
  deploys: reportsFigureSchema,
  failed: z.integer(),
  results: z.object({
    succeeded: z.array(reportsPointSchema),
    failed: z.array(reportsPointSchema),
  }),
  /**
   * The errors seen for the first time.
   */
  opened: reportsFigureSchema,
  /**
   * The errors whose quest was completed, on that day.
   */
  fixed: reportsFigureSchema,
  /**
   * Minutes from an error's first report to its quest's completion, the
   * median.
   */
  toFix: reportsFigureSchema,
  /**
   * The open errors as they stand, whatever the period.
   */
  open: z.object({
    count: z.integer(),
    since: z.string().optional(),
  }),
  apps: z.array(
    z.object({
      app: z.text(),
      deploys: z.integer(),
      failed: z.integer(),
      /**
       * Minutes from start to end, the median.
       */
      minutes: z.number().optional(),
    }),
  ),
  errors: z.object({
    /**
     * The open ones, most reported first.
     */
    open: z.array(error),
    /**
     * The ones reported in the period, whatever became of them.
     */
    seen: z.array(error),
  }),
});

export type ReportsDelivery = Infer<typeof reportsDeliverySchema>;
