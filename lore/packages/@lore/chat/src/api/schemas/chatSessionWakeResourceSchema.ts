import { type Infer, z } from "alepha";

/**
 * A pending wake of an Agents session (#Q5803), as the session's page, MCP
 * and the CLI show it: when it fires (a timer's `wakeAt`) or on what (an
 * event's subject), and the bot's note.
 */
export const chatSessionWakeResourceSchema = z.object({
  id: z.uuid(),
  projectId: z.integer(),
  roomId: z.uuid(),
  userId: z.uuid(),
  kind: z.enum(["timer", "event"]),
  note: z.text(),
  wakeAt: z.datetime().optional(),
  event: z.text().optional(),
  subjectKind: z.text().optional(),
  subjectId: z.text().optional(),
  /**
   * A wake on a quest: the status it waits for. Absent, any change.
   */
  targetStatus: z.text().optional(),
  /**
   * How many wakes in a row this one is, with no member message between.
   */
  chain: z.integer(),
  createdAt: z.datetime(),
});

export type ChatSessionWakeResource = Infer<
  typeof chatSessionWakeResourceSchema
>;
