import { type Infer, z } from "alepha";

/**
 * A mockup a bot drew (#Q5989), as a message keeps it: the page itself is a
 * chat file, `file`, and only its reference is in the card. What a bot sends
 * is {@link cardDesignSentBlockSchema}.
 */
export const cardDesignBlockSchema = z.object({
  type: z.literal("design"),
  title: z.text({ maxLength: 120 }),
  /**
   * How tall the mockup is drawn in the conversation, in pixels.
   */
  height: z.integer().min(80).max(1200),
  file: z.uuid(),
});

export type CardDesignBlock = Infer<typeof cardDesignBlockSchema>;
