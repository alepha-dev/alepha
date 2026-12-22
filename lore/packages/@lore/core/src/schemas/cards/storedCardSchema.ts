import { type Infer, z } from "alepha";

import { cardAnswerSchema } from "./cardAnswerSchema.ts";

/**
 * A card as `chat_messages.cards` keeps it (#E249). Its blocks are loose
 * records: the ORM refuses a union in a column (see `dashboardScopeSchema`), so the strict union is `card_show`'s input (`cardSentSchema`), checked on
 * write, and a reader narrows each block with `CardFormat.narrow`, keeping
 * one it does not know as `{ type: "unknown" }`.
 */
export const storedCardSchema = z.object({
  v: z.integer(),
  title: z.text({ maxLength: 120 }).optional(),
  blocks: z.array(z.record(z.text(), z.any())),
  answer: cardAnswerSchema.optional(),
});

export type StoredCard = Infer<typeof storedCardSchema>;
