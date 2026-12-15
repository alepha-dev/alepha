import type { Infer } from "alepha";

import { questUsageSumSchema } from "./questUsageSumSchema.ts";

/**
 * A quest's usage total (#E212, #Q5134): the headline sums its `job` and
 * `measured` entries; `selfReported` sums the rest apart, so the headline
 * stays measured ("$3.40 + ≈$0.80 self-reported").
 */
export const questUsageTotalSchema = questUsageSumSchema.extend({
  selfReported: questUsageSumSchema.describe(
    "The self-reported entries, summed apart from the headline: approximate.",
  ),
});

export type QuestUsageTotal = Infer<typeof questUsageTotalSchema>;
