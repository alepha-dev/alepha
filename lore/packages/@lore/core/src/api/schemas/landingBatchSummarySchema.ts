import { type Infer, z } from "alepha";

/**
 * Lightweight summary of a landing batch's source pull requests (#Q5393),
 * attached to `HostJobResource` for `subjectType === "landing_batch"` jobs so
 * job rows and the side panel show the PR count and numbers without an extra
 * read.
 */
export const landingBatchSummarySchema = z.object({
  total: z.integer().min(0),
  skipped: z.integer().min(0),
  numbers: z.array(z.integer()),
});

export type LandingBatchSummary = Infer<typeof landingBatchSummarySchema>;
