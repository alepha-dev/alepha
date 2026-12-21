import { type Infer, z } from "alepha";

import { cardSourceSchema } from "./cardSourceSchema.ts";

/**
 * A line, bar or pie chart (#E249): `labels` along the x axis (the slices
 * of a pie), and up to 6 series of as many values. At most 500 points a
 * chart, all series together.
 */
export const cardChartBlockSchema = z.object({
  type: z.literal("chart"),
  kind: z.enum(["line", "bar", "pie"]),
  title: z.text({ maxLength: 120 }).optional(),
  labels: z
    .array(z.text({ maxLength: 40 }))
    .min(1)
    .max(500),
  series: z
    .array(
      z.object({
        name: z.text({ maxLength: 60 }),
        values: z.array(z.number()).max(500),
      }),
    )
    .min(1)
    .max(6),
  unit: z.text({ maxLength: 20 }).optional(),
  source: cardSourceSchema.optional(),
});

export type CardChartBlock = Infer<typeof cardChartBlockSchema>;
