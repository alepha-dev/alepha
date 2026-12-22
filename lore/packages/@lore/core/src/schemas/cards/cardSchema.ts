import { type Infer, z } from "alepha";

import { cardPlainBlockSchema } from "./cardPlainBlockSchema.ts";

/**
 * A card as a bot writes it (#E249), checked strictly: a dashboard tile's
 * content, and `card_show`'s input but for its `design` block
 * (`cardSentSchema`). Version 1 of the format; at most 20 blocks.
 */
export const cardSchema = z.object({
  v: z.literal(1),
  title: z.text({ maxLength: 120 }).optional(),
  blocks: z.array(cardPlainBlockSchema).min(1).max(20),
});

export type Card = Infer<typeof cardSchema>;
