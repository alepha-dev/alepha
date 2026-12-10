import { type Infer, z } from "alepha";

import { aiPendingCallSchema } from "./aiPendingCallSchema.ts";

/**
 * A conversation in the caller's list.
 */
export const aiConversationResourceSchema = z.object({
  id: z.uuid(),
  createdAt: z.datetime(),
  updatedAt: z.datetime(),
  title: z.text().optional(),
  /**
   * The persona it was started with; absent for the assistant itself.
   */
  persona: z.text().optional(),
  /**
   * What it belongs to in the app; absent for an unscoped one.
   */
  scope: z.text().optional(),
  pendingCall: aiPendingCallSchema.optional(),
});

export type AiConversationResource = Infer<typeof aiConversationResourceSchema>;
