import { type Infer, z } from "alepha";

import { requirementRowSchema } from "./requirementRowSchema.ts";

/**
 * One opened group's first rows, and how many it has in all (#E264).
 */
export const requirementRowGroupSchema = z.object({
  key: z.string(),
  total: z.integer(),
  rows: z.array(requirementRowSchema),
});

export type RequirementRowGroup = Infer<typeof requirementRowGroupSchema>;
