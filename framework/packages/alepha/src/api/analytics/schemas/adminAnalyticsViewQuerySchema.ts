import type { Infer } from "alepha";
import { z } from "alepha";

/**
 * What a page of the analytics view asks for, in one request. Every name is a
 * metric or a dimension of the dataset's published `view`.
 */
export const adminAnalyticsViewQuerySchema = z.object({
  /**
   * The current UTC day by hour, or the last 7, 30 or 90 UTC days by day, the
   * current one included.
   */
  range: z.enum(["today", "7d", "30d", "90d"]),
  /**
   * The values kept, per dimension.
   */
  where: z
    .record(
      z.text(),
      z
        .array(z.union([z.string().max(2048), z.number()]))
        .min(1)
        .max(100),
    )
    .optional(),
  /**
   * The metrics answered with their change. None when omitted.
   */
  metrics: z.array(z.text()).max(50).optional(),
  /**
   * The metric answered bucket by bucket.
   */
  series: z.text().optional(),
  lists: z
    .array(
      z.object({
        by: z.text(),
        metric: z.text(),
        /**
         * Other metrics answered for each value listed.
         */
        metrics: z.array(z.text()).max(50).optional(),
        /**
         * Answers each value listed bucket by bucket too.
         */
        trend: z.boolean().optional(),
        /**
         * Keeps the filter on this very dimension too. Without it a list
         * holds every value of its dimension, so another can be picked.
         */
        narrow: z.boolean().optional(),
        limit: z.number().int().min(1).max(1000),
      }),
    )
    .max(50)
    .optional(),
  /**
   * Checks the view's alert, which reads neither the range nor the filters.
   */
  alert: z.boolean().optional(),
});

export type AdminAnalyticsViewQuery = Infer<
  typeof adminAnalyticsViewQuerySchema
>;

export type AdminAnalyticsRange = AdminAnalyticsViewQuery["range"];
