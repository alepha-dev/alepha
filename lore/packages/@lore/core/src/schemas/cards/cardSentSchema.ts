import { type Infer, z } from "alepha";

import { cardDesignSentBlockSchema } from "./cardDesignSentBlockSchema.ts";
import { cardPlainBlockSchema } from "./cardPlainBlockSchema.ts";
import { cardSchema } from "./cardSchema.ts";

/**
 * A card as `card_show` takes it: a {@link cardSchema}, plus the `design`
 * block (#Q5989), which a chat message alone can hold, since its page is a
 * file of that message.
 */
export const cardSentSchema = cardSchema.extend({
  blocks: z
    .array(
      z.union([...cardPlainBlockSchema.options, cardDesignSentBlockSchema]),
    )
    .min(1)
    .max(20),
});

export type SentCard = Infer<typeof cardSentSchema>;
