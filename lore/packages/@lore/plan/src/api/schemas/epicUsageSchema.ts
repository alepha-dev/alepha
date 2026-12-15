import { type Infer, z } from "alepha";

import { questUsageTotalSchema } from "./questUsageTotalSchema.ts";

/**
 * An epic's cost (#Q5138): the total over its quests' usage entries, and
 * how many of its quests have any.
 */
export const epicUsageSchema = z.object({
  total: questUsageTotalSchema,
  quests: z.integer(),
});

export type EpicUsage = Infer<typeof epicUsageSchema>;
