import type { Infer } from "alepha";
import { z } from "alepha";

/**
 * A dataset's view on the wire: the names and formats the analytics page
 * draws with. Labels are the declared ones; a page translates them through
 * its own catalogue. Metrics, dimensions and their order are as declared.
 */
export const adminDatasetViewSchema = z.object({
  title: z.text(),
  unit: z.text().optional(),
  order: z.number().optional(),
  metrics: z.array(
    z.object({
      key: z.text(),
      label: z.text(),
      format: z.enum(["number", "percent", "ms"]),
      rank: z.enum(["volume", "count", "highest", "lowest"]),
      /**
       * Whether the metric is a quotient, which a page draws as a line.
       */
      rate: z.boolean(),
    }),
  ),
  dimensions: z.array(
    z.object({
      key: z.text(),
      label: z.text(),
      format: z.enum(["country"]).optional(),
      table: z.boolean(),
    }),
  ),
  top: z.text().optional(),
  alert: z
    .object({
      by: z.text().optional(),
      label: z.text(),
      ok: z.text().optional(),
    })
    .optional(),
});

export type AdminDatasetView = Infer<typeof adminDatasetViewSchema>;
