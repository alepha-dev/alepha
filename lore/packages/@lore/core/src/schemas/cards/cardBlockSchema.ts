import { type Infer, z } from "alepha";

import { cardDesignBlockSchema } from "./cardDesignBlockSchema.ts";
import { cardPlainBlockSchema } from "./cardPlainBlockSchema.ts";

/**
 * Every block a stored card may hold (#E249): the closed catalog. The plain
 * blocks, and `design` (#Q5989), which only a message's card has, as a
 * reference to the file its page is in.
 */
export const cardBlockSchema = z.union([
  ...cardPlainBlockSchema.options,
  cardDesignBlockSchema,
]);

export type CardBlock = Infer<typeof cardBlockSchema>;
