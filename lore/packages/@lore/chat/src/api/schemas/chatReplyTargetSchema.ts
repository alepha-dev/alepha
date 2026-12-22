import { type Infer, z } from "alepha";

/**
 * The message a reply answers, as the quoted line above the reply draws it
 * (#Q5991): who wrote it, and one line of it as plain text. Read from the
 * original on every page, never copied into the reply, so an edit or a
 * deletion shows.
 */
export const chatReplyTargetSchema = z.object({
  id: z.uuid(),
  /**
   * The original was deleted: nothing else is said of it.
   */
  deleted: z.boolean(),
  authorId: z.uuid().optional(),
  agent: z.text().optional(),
  agentId: z.uuid().optional(),
  agentName: z.text().optional(),
  agentSprite: z.text().optional(),
  /**
   * One line of plain text, empty when it has no words.
   */
  excerpt: z.text(),
  /**
   * What it carries: an image, else another file.
   */
  file: z.enum(["image", "file"]).optional(),
});

export type ChatReplyTarget = Infer<typeof chatReplyTargetSchema>;
