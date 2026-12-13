import { type Infer, z } from "alepha";

import { LANDING_BATCH_STATUSES } from "../entities/landingBatches.ts";
import { LANDING_SOURCE_OUTCOMES } from "../entities/landingBatchSources.ts";

const pullRequestRefSchema = z.object({
  number: z.integer(),
  title: z.string(),
  url: z.string(),
});

/**
 * A landing batch as a job's page shows it (#Q5103): on a landing run's
 * page, the batch it stacks, each pull request it took with what came of it
 * (taken, landed, skipped and why), its runs and its landing pull request.
 */
export const landingBatchViewSchema = z.object({
  id: z.uuid(),
  status: z.enum(LANDING_BATCH_STATUSES),
  runs: z.integer(),
  reason: z.string().optional(),
  landingPullRequest: pullRequestRefSchema.optional(),
  sources: z.array(
    pullRequestRefSchema.extend({
      outcome: z.enum(LANDING_SOURCE_OUTCOMES),
      reason: z.string().optional(),
      note: z.string().optional(),
    }),
  ),
});

export type LandingBatchView = Infer<typeof landingBatchViewSchema>;
