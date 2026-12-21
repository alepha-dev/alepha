import { type Infer, z } from "alepha";

import { cardFieldSchema } from "./cardFieldSchema.ts";

/**
 * One input with its own submit button (#E249): what the member types is
 * posted to the bot as their next message.
 */
export const cardFieldBlockSchema = z.object({
  type: z.literal("field"),
  ...cardFieldSchema.shape,
  submit: z.text({ maxLength: 40 }).optional(),
});

export type CardFieldBlock = Infer<typeof cardFieldBlockSchema>;
