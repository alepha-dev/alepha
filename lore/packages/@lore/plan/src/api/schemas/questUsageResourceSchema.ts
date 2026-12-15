import { type Infer, z } from "alepha";

import { questUsageEntrySchema } from "./questUsageEntrySchema.ts";
import { questUsageTotalSchema } from "./questUsageTotalSchema.ts";

/**
 * A quest's usage (#E212, #Q5134): its entries, oldest first, and their
 * total.
 */
export const questUsageResourceSchema = z.object({
  entries: z.array(questUsageEntrySchema),
  total: questUsageTotalSchema,
});

export type QuestUsageResource = Infer<typeof questUsageResourceSchema>;
