import { type Infer, z } from "alepha";

import { cardFieldSchema } from "./cardFieldSchema.ts";

/**
 * A few inputs submitted together (#E249), at most 10, posted to the bot as
 * `label: value` lines. Nothing nests below a form's fields.
 */
export const cardFormBlockSchema = z.object({
  type: z.literal("form"),
  fields: z.array(cardFieldSchema).min(1).max(10),
  submit: z.text({ maxLength: 40 }).optional(),
});

export type CardFormBlock = Infer<typeof cardFormBlockSchema>;
