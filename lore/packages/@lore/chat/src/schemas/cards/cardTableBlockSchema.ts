import { type Infer, z } from "alepha";

import { cardSourceSchema } from "./cardSourceSchema.ts";

/**
 * A small table (#E249): column headings and rows of cells, each row as
 * long as the headings.
 */
export const cardTableBlockSchema = z.object({
  type: z.literal("table"),
  columns: z
    .array(z.text({ maxLength: 60 }))
    .min(1)
    .max(12),
  rows: z
    .array(z.array(z.union([z.number(), z.text({ maxLength: 200 })])).max(12))
    .max(50),
  source: cardSourceSchema.optional(),
});

export type CardTableBlock = Infer<typeof cardTableBlockSchema>;
