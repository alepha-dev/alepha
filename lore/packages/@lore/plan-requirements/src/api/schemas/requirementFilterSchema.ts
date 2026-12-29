import { type Infer, z } from "alepha";

import { requirementPrioritySchema } from "./requirementPrioritySchema.ts";
import { requirementStatusSchema } from "./requirementStatusSchema.ts";
import { requirementTypeSchema } from "./requirementTypeSchema.ts";

/**
 * How the Requirements page groups its rows (#E264). `none` is one group
 * holding them all, under the empty key.
 */
export const requirementGroupingSchema = z.enum([
  "chapter",
  "priority",
  "status",
  "type",
  "none",
]);

export type RequirementGrouping = Infer<typeof requirementGroupingSchema>;

/**
 * The Requirements page's filters, applied on the server (#E264). The search
 * spans the reference, the statement and the chapter.
 */
export const requirementFilterSchema = z.object({
  groupBy: requirementGroupingSchema.default("chapter"),
  search: z.string().max(200).optional(),
  status: z.array(requirementStatusSchema).max(10).optional(),
  type: z.array(requirementTypeSchema).max(10).optional(),
  priority: z.array(requirementPrioritySchema).max(10).optional(),
  verifiedBy: z.enum(["usecases", "metric", "none"]).optional(),
  releaseId: z.integer().optional(),
});

export type RequirementFilter = Infer<typeof requirementFilterSchema>;
