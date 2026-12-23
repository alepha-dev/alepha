import type { Infer } from "alepha";
import { z } from "alepha";

const figure = z.number().nullable();

/**
 * A stored value, `null` when the row holds none.
 */
const key = z.union([z.string(), z.number(), z.null()]);

/**
 * The name of a value, `null` when the row holds none.
 */
const label = z.string().nullable();

export const adminAnalyticsViewResultSchema = z.object({
  /**
   * The bucket keys of the period, oldest first: UTC hours (`YYYY-MM-DDTHH`)
   * for `today`, UTC days otherwise. The hours of today still to come are in
   * it.
   */
  buckets: z.array(z.text()),
  /**
   * The bucket still filling.
   */
  partial: z.text(),
  /**
   * The buckets nothing was recorded in, on a dataset that records
   * continuously.
   */
  missing: z.array(z.text()),
  /**
   * Whether this period and the one before are both recorded in full.
   * Without it, no change and no previous figure is given.
   */
  compared: z.boolean(),
  /**
   * Whether the figures are reconstructed from a sample.
   */
  estimated: z.boolean(),
  metrics: z.array(
    z.object({
      key: z.text(),
      value: figure,
      /**
       * Against the same buckets of the period before, the one still filling
       * left out: a difference for a percentage (`-0.02` is two points
       * less), a proportion otherwise (`0.5` is half as much again).
       */
      change: figure,
    }),
  ),
  /**
   * One value per bucket. `previous` is absent when the periods do not
   * compare.
   */
  series: z
    .object({
      metric: z.text(),
      values: z.array(figure),
      previous: z.array(figure).optional(),
    })
    .optional(),
  /**
   * One list per list asked, in the same order.
   */
  lists: z.array(
    z.object({
      by: z.text(),
      metric: z.text(),
      /**
       * How many values there are, the ones left out by `limit` included.
       */
      size: z.number().int(),
      /**
       * Whether there are more values than `size` counts.
       */
      more: z.boolean(),
      /**
       * The metric over every value, for a share. Absent for a quotient.
       */
      total: z.number().optional(),
      rows: z.array(
        z.object({
          key,
          label,
          value: figure,
          /**
           * The two sides of a quotient.
           */
          count: figure.optional(),
          per: figure.optional(),
          values: z.record(z.text(), figure).optional(),
          trend: z.array(figure).optional(),
        }),
      ),
    }),
  ),
  /**
   * The names of the values filtered on.
   */
  filters: z.array(z.object({ by: z.text(), key, label })),
  /**
   * The alert's figure for each value it checks. Absent when it was not asked
   * for, or when the view declares none.
   */
  alert: z
    .object({
      count: z.number().int(),
      values: z.array(
        z.object({ key, label, value: figure, firing: z.boolean() }),
      ),
    })
    .optional(),
});

export type AdminAnalyticsViewResult = Infer<
  typeof adminAnalyticsViewResultSchema
>;
