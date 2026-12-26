import { type Infer, z } from "alepha";

import {
  reportsFigureSchema,
  reportsPeriodSchema,
  reportsPointSchema,
} from "./reportsFigureSchema.ts";

const release = {
  id: z.integer(),
  /**
   * Its tag, or its title for a release that has none.
   */
  name: z.text(),
  releasedAt: z.datetime().optional(),
  /**
   * Set on a draft: planned for later, neither open nor published.
   */
  draft: z.boolean().optional(),
  done: z.integer(),
  total: z.integer(),
};

/**
 * The Reports Releases tab (#Q5975): what each release holds and how long it
 * took. With a release picked, the figures and the chart are that release's.
 * Every duration is in minutes.
 */
export const reportsReleasesSchema = z.object({
  period: reportsPeriodSchema,
  /**
   * The picked release, or the one being worked on. Absent when the project
   * has none open.
   */
  release: z.object(release).optional(),
  /**
   * The release picked in the bar, when it is one of this project's.
   */
  picked: z
    .object({
      /**
       * Accepted to done, the median over its quests.
       */
      cycle: reportsFigureSchema,
      cycleP85: z.number().optional(),
      /**
       * Its quests done so far, at its own grain: it does not start with the
       * period.
       */
      done: z.object({
        grain: reportsPeriodSchema.shape.grain,
        points: z.array(reportsPointSchema),
      }),
    })
    .optional(),
  /**
   * How many were published in the period.
   */
  published: reportsFigureSchema,
  /**
   * The last one published, whenever that was.
   */
  latest: z.text().optional(),
  /**
   * The median number of quests in the releases of the period, one point each.
   */
  size: reportsFigureSchema,
  largest: z.object({ name: z.text(), quests: z.integer() }).optional(),
  epicsCompleted: reportsFigureSchema,
  /**
   * From start to done, the median over those epics.
   */
  epicMinutes: z.number().optional(),
  /**
   * The last releases published, oldest first, whatever the period.
   */
  recent: z.array(
    z.object({ id: z.integer(), name: z.text(), quests: z.integer() }),
  ),
  /**
   * In progress first, then the last completed.
   */
  epics: z.array(
    z.object({
      number: z.integer(),
      title: z.string(),
      status: z.text(),
      done: z.integer(),
      total: z.integer(),
      /**
       * From its start to its completion, or to now.
       */
      minutes: z.number().optional(),
    }),
  ),
  /**
   * The open ones, then the period's and the previous one's.
   */
  releases: z.array(
    z.object({
      ...release,
      epics: z.integer(),
      /**
       * From its creation to its publication, or to now.
       */
      minutes: z.number(),
      cycle: z.number().optional(),
    }),
  ),
});

export type ReportsReleases = Infer<typeof reportsReleasesSchema>;
