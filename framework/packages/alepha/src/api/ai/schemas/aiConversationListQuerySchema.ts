import { type Infer, z } from "alepha";

/**
 * Narrows the caller's conversation list. Absent, every conversation of the
 * caller is listed, newest first.
 */
export const aiConversationListQuerySchema = z.object({
  /**
   * Only the conversations of this scope (as `AiController.scopeOf`
   * recorded it). One without a scope, older ones included, is never in a
   * scoped list.
   */
  scope: z.text({ maxLength: 128 }).optional(),
  /**
   * Only the conversations started with this persona.
   */
  persona: z.text({ maxLength: 64 }).optional(),
  /**
   * Only the conversations with the assistant itself, started with no
   * persona. Ignored beside `persona`.
   */
  noPersona: z.boolean().optional(),
});

export type AiConversationListQuery = Infer<
  typeof aiConversationListQuerySchema
>;
