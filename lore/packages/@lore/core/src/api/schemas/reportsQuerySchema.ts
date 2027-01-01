import { type Infer, z } from "alepha";

import { prioritySchema } from "../../mcp/schemas/prioritySchema.ts";

/**
 * The query of every report (#Q2995): a period, a grain, a comparison, the
 * Work filters and the thresholds that used to be constants. Shared by the
 * report actions, the Reports filter bar and the dashboard's fixed query.
 *
 * Every key is optional. An absent `from` means "no lower bound", so the empty
 * query is the project's whole history, which is what a dashboard tile reads.
 */
export const reportsQuerySchema = z.object({
  /**
   * The period's bounds, inclusive. `compare` needs both a `from` and a known
   * end (`to`, or now).
   */
  from: z.datetime().optional(),
  to: z.datetime().optional(),
  /**
   * The width of a point on a time axis. Absent, the axis picks one from the
   * period's length.
   */
  grain: z.enum(["day", "week", "month"]).optional(),
  /**
   * Return the figures of the period of the same length right before this one.
   */
  compare: z.boolean().optional(),
  area: z.text().optional(),
  epicId: z.integer().optional(),
  releaseId: z.integer().optional(),
  tag: z.text().optional(),
  priority: prioritySchema.optional(),
  /**
   * The member a quest is assigned to or was completed by.
   */
  memberId: z.uuid().optional(),
  /**
   * The branch a quality or build figure is for. `main` when absent.
   */
  branch: z.text().optional(),
  /**
   * The app a build's sizes are for. The first with sizes when absent.
   */
  app: z.text().optional(),
  /**
   * A quest's size, 1 to 5.
   */
  size: z.integer().min(1).max(5).optional(),
  /**
   * What an agent job ran, where, for whom, and how it ended.
   */
  prompt: z.text().optional(),
  machine: z.text().optional(),
  startedBy: z.text().optional(),
  result: z.text().optional(),
  /**
   * The page a feedback was sent from.
   */
  page: z.text().optional(),
  /**
   * What an error is: a crash, or a runtime rule it broke.
   */
  type: z.text().optional(),
  /**
   * Days in progress after which a quest reads as stale. Default 14.
   */
  staleDays: z.integer().min(1).optional(),
  /**
   * How many of the oldest open quests the aging list keeps. Default 10.
   */
  agingLimit: z.integer().min(1).optional(),
});

export type ReportsQuery = Infer<typeof reportsQuerySchema>;
