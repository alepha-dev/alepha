import { type Infer, z } from "alepha";

import { requirementStatusSchema } from "./requirementStatusSchema.ts";

const statusCountsSchema = z.object({
  verified: z.integer(),
  failing: z.integer(),
  in_development: z.integer(),
  covered: z.integer(),
  not_covered: z.integer(),
  no_data: z.integer(),
});

/**
 * A group's requirements of one epic or one persona: a cell of the matrix.
 * `number` 0 is the group's requirements with none.
 */
const cellSchema = z.object({
  number: z.integer(),
  count: z.integer(),
  status: requirementStatusSchema,
});

const readinessCountSchema = z.object({
  verified: z.integer(),
  total: z.integer(),
});

/**
 * The Requirements page before any row is read (#E264): the project's counts
 * per status, and each group of the requirements the filters keep, with its
 * counts and its cells per epic and per persona. Its size follows the
 * chapters, epics and personas, never the requirements.
 */
export const requirementOverviewSchema = z.object({
  /**
   * Of the whole project, filters aside: the page's counters.
   */
  total: z.integer(),
  statuses: statusCountsSchema,
  /**
   * How many requirements the filters keep, over every group.
   */
  matching: z.integer(),
  groups: z.array(
    z.object({
      key: z.string(),
      count: z.integer(),
      statuses: statusCountsSchema,
      criteria: z.integer(),
      passed: z.integer(),
      epics: z.array(cellSchema),
      personas: z.array(cellSchema),
    }),
  ),
  /**
   * The epics and the personas a cell names, by number.
   */
  epics: z.array(z.object({ number: z.integer(), title: z.string() })),
  personas: z.array(z.object({ number: z.integer(), name: z.string() })),
  /**
   * The requirements whose cited section changed, filters aside.
   */
  sourceChanged: z.array(
    z.object({ number: z.integer(), statement: z.string() }),
  ),
  /**
   * The readiness of the release the filters name.
   */
  readiness: z
    .object({
      must: readinessCountSchema,
      should: readinessCountSchema,
      failingMust: z.array(
        z.object({ number: z.integer(), statement: z.string() }),
      ),
    })
    .optional(),
});

export type RequirementOverview = Infer<typeof requirementOverviewSchema>;

export type RequirementStatusCounts = Infer<typeof statusCountsSchema>;
