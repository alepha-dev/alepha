import { type Infer, z } from "alepha";

/**
 * A saved question, as the analytics page reads it.
 */
export const analyticsTabSchema = z.object({
  id: z.uuid(),
  name: z.text(),
  dataset: z.text(),
  metric: z.text(),
  dimension: z.text(),
  filters: z.record(z.text(), z.union([z.string(), z.number()])),
});

export type AnalyticsTabResource = Infer<typeof analyticsTabSchema>;
