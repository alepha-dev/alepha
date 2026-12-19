import type { Infer } from "alepha";

import { ciRunDetailSchema } from "./ciRunDetailSchema.ts";

/**
 * Child Lore CI run (`parentJobId` set) so `Job` Agent Sessions can render
 * expandable inline CI step cards and link directly to
 * `/:projectSlug/settings/pipelines/runs/:runId` (#E236, #Q5599, #Q5694).
 */
export const ciChildRunSchema = ciRunDetailSchema;

export type CiChildRun = Infer<typeof ciChildRunSchema>;
