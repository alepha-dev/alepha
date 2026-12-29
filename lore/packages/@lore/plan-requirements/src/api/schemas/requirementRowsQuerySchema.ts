import { type Infer, z } from "alepha";

import { requirementFilterSchema } from "./requirementFilterSchema.ts";

/**
 * The rows of the groups the reader opened (#E264): the filters, the order,
 * and each group with how many of its rows to read.
 */
export const requirementRowsQuerySchema = requirementFilterSchema.extend({
  /**
   * `requirement`, `type`, `priority`, `release` or `status`, descending
   * under a leading `-`.
   */
  sort: z
    .string()
    .regex(/^-?(requirement|type|priority|release|status)$/)
    .optional(),
  groups: z
    .array(
      z.object({
        key: z.string().max(120),
        size: z.integer().min(1).max(1000).default(50),
        /**
         * Only the requirements this epic covers, or this persona is
         * concerned by; 0 for those with none.
         */
        epic: z.integer().min(0).optional(),
        persona: z.integer().min(0).optional(),
      }),
    )
    .min(1)
    .max(500),
});

export type RequirementRowsQuery = Infer<typeof requirementRowsQuerySchema>;
