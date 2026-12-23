import { type Infer, z } from "alepha";

/**
 * A question to save, by the keys of the dataset's view.
 */
export const saveAnalyticsTabSchema = z.object({
  name: z.text({ minLength: 1, maxLength: 60 }),
  dataset: z.text({ maxLength: 255 }),
  metric: z.text({ maxLength: 255 }),
  dimension: z.text({ maxLength: 255 }),
  filters: z
    .record(
      z.text({ maxLength: 255 }),
      z.union([z.string().max(2048), z.number()]),
    )
    .optional(),
});

export type SaveAnalyticsTab = Infer<typeof saveAnalyticsTabSchema>;
