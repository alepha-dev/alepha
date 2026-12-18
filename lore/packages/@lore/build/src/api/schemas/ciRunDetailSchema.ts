import { type Infer, z } from "alepha";

import { ciJobSchema } from "./ciJobSchema.ts";
import { ciRunSummarySchema } from "./ciRunSummarySchema.ts";

/**
 * Full detail for a Lore CI run including its DAG jobs and inputs
 * (#E231, #Q5507).
 */
export const ciRunDetailSchema = ciRunSummarySchema.extend({
  inputs: z
    .record(z.string(), z.union([z.string(), z.boolean()]))
    .nullable()
    .optional(),
  jobs: z.array(ciJobSchema),
});

export type CiRunDetail = Infer<typeof ciRunDetailSchema>;
