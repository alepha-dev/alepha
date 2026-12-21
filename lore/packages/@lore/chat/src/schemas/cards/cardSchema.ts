import { type Infer, z } from "alepha";

import { cardBlockSchema } from "./cardBlockSchema.ts";

/**
 * A card as a bot sends it (#E249): `card_show`'s input, checked strictly.
 * Version 1 of the format; at most 20 blocks.
 */
export const cardSchema = z.object({
  v: z.literal(1),
  title: z.text({ maxLength: 120 }).optional(),
  blocks: z.array(cardBlockSchema).min(1).max(20),
});

export type Card = Infer<typeof cardSchema>;
