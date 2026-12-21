import { type Infer, z } from "alepha";

import {
  reportsFigureSchema,
  reportsPeriodSchema,
  reportsPointSchema,
} from "./reportsFigureSchema.ts";

/**
 * One line of "Completed by". `key` is the value the matching filter takes, and
 * empty for the quests that have none.
 */
const share = z.object({
  key: z.text(),
  /**
   * What it is called, when that is not `key`: a release's tag for its id.
   */
  label: z.text().optional(),
  quests: z.integer(),
  /**
   * Minutes from accepted to done, the median.
   */
  minutes: z.number().optional(),
});

const quest = z.object({
  shortId: z.integer(),
  title: z.string(),
  priority: z.text(),
  size: z.integer(),
  /**
   * In progress or to do: how long it has been. Done: from accepted to done.
   */
  minutes: z.number(),
  /**
   * What an open quest in progress waits on.
   */
  state: z.enum(["held", "review", "landing"]).optional(),
});

/**
 * The Reports Flow tab (#Q5974): how fast work moves, what it is made of, and
 * the quests behind it. Every duration is in minutes, hold time taken out.
 */
export const reportsFlowSchema = z.object({
  period: reportsPeriodSchema,
  completed: reportsFigureSchema,
  created: z.array(reportsPointSchema),
  /**
   * Accepted to done, the median.
   */
  cycle: reportsFigureSchema,
  cycleP85: z.number().optional(),
  /**
   * Created, or ready for a quest that was a draft, to done: what whoever
   * asked for it waited.
   */
  lead: reportsFigureSchema,
  leadP85: z.number().optional(),
  /**
   * The open quests now, and how many there were at the end of each point.
   */
  open: reportsFigureSchema,
  inProgress: z.integer(),
  toDo: z.integer(),
  by: z.object({
    area: z.array(share),
    release: z.array(share),
    priority: z.array(share),
    size: z.array(share),
    tag: z.array(share),
  }),
  /**
   * How the times from accepted to done spread. `key` is a stable code the
   * locale names: `reports.spread.<key>`.
   */
  spread: z.array(
    z.object({
      key: z.text(),
      quests: z.integer(),
      before: z.integer().optional(),
    }),
  ),
  quests: z.object({
    /**
     * The oldest first.
     */
    inProgress: z.array(quest),
    /**
     * Completed in the period, the slowest first.
     */
    slowest: z.array(quest),
    /**
     * The oldest first.
     */
    toDo: z.array(quest),
  }),
});

export type ReportsFlow = Infer<typeof reportsFlowSchema>;
