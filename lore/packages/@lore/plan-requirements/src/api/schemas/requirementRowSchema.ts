import { type Infer, z } from "alepha";

import { requirementResourceSchema } from "./requirementResourceSchema.ts";

/**
 * A requirement against one of its use cases.
 */
export const requirementUseCaseStateSchema = z.enum([
  "verified",
  "failing",
  "in_development",
  "stale",
  "never_run",
]);

export type RequirementUseCaseState = Infer<
  typeof requirementUseCaseStateSchema
>;

/**
 * A requirement as one line of the Requirements page (#E264): what the List
 * and the Matrix draw, with no description and no criterion's text.
 * `getRequirementByNumber` answers with the rest.
 */
export const requirementRowSchema = requirementResourceSchema
  .pick({
    id: true,
    number: true,
    statement: true,
    paragraph: true,
    type: true,
    priority: true,
    status: true,
    sourceChanged: true,
    targetRelease: true,
    metric: true,
    metricValue: true,
  })
  .extend({
    /**
     * The key of its group, under the grouping it was read with.
     */
    group: z.string(),
    useCases: z.array(
      z.object({ number: z.integer(), state: requirementUseCaseStateSchema }),
    ),
    criteria: z.integer(),
    passed: z.integer(),
  });

export type RequirementRow = Infer<typeof requirementRowSchema>;
