import { type Infer, z } from "alepha";

/**
 * A paragraph of Markdown inside a card (#E249), drawn by the same renderer
 * as the answer's own text.
 */
export const cardTextBlockSchema = z.object({
  type: z.literal("text"),
  text: z.text({ maxLength: 4000 }),
});

export type CardTextBlock = Infer<typeof cardTextBlockSchema>;
