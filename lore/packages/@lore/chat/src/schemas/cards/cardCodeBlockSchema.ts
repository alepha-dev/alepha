import { type Infer, z } from "alepha";

/**
 * A block of code, highlighted for its `language` (#E249).
 */
export const cardCodeBlockSchema = z.object({
  type: z.literal("code"),
  language: z.text({ maxLength: 20 }).optional(),
  code: z.text({ maxLength: 12000, trim: false }),
});

export type CardCodeBlock = Infer<typeof cardCodeBlockSchema>;
