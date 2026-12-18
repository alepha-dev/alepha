import { type Infer, z } from "alepha";

import { ciRunDetailSchema } from "./ciRunDetailSchema.ts";

/**
 * Child Lore CI run (`parentJobId` set) enriched with its repository `repoSlug`
 * so `Job` Agent Sessions can render expandable inline CI step cards and link
 * directly to `/:projectSlug/code/:repoSlug/ci/runs/:runId` (#E236, #Q5599).
 */
export const ciChildRunSchema = ciRunDetailSchema.extend({
  repoSlug: z.string(),
});

export type CiChildRun = Infer<typeof ciChildRunSchema>;
