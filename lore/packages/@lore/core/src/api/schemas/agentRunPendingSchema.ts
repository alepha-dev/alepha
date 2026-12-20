import { type Infer, z } from "alepha";

import { agentAskInputSchema } from "./agentAskInputSchema.ts";

/**
 * What a job session's answer waits on a person for (#E245, #Q5764), kept
 * on `chat_messages.agentRun.pending` while `agentRun.status` is `paused`,
 * and kept once decided so its card stays, read-only, with the answer.
 * `kind` keeps it generic: `ask` today, a permission card later.
 */
export const agentRunPendingSchema = z.object({
  kind: z.enum(["ask"]),
  id: z.uuid(),
  input: agentAskInputSchema,
  createdAt: z.datetime(),
  /**
   * The quest this question tagged `needs-answer` while it waits: absent
   * when the quest had the tag already, so the answer leaves it.
   */
  questNumber: z.integer().optional(),
  decidedAt: z.datetime().optional(),
  decidedBy: z.uuid().optional(),
  decidedByName: z.text({ maxLength: 200 }).optional(),
  /**
   * One answer per question, in order: an option's label or the member's
   * own words.
   */
  answers: z.array(z.text({ maxLength: 2000 })).optional(),
  skipped: z.boolean().optional(),
});

export type AgentRunPending = Infer<typeof agentRunPendingSchema>;
