import { type Infer, z } from "alepha";

import { cardSourceSchema } from "./cardSourceSchema.ts";

/**
 * One figure with its label (#E249): "Open quests: 12".
 */
export const cardStatBlockSchema = z.object({
  type: z.literal("stat"),
  label: z.text({ maxLength: 80 }),
  value: z.union([z.number(), z.text({ maxLength: 40 })]),
  unit: z.text({ maxLength: 20 }).optional(),
  /**
   * A short line under the figure: a trend, a comparison.
   */
  hint: z.text({ maxLength: 120 }).optional(),
  source: cardSourceSchema.optional(),
});

export type CardStatBlock = Infer<typeof cardStatBlockSchema>;
