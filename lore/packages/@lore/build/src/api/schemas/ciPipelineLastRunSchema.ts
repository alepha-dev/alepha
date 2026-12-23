import type { Infer } from "alepha";

import { ciRunSummarySchema } from "./ciRunSummarySchema.ts";

/**
 * The latest run of a CI pipeline, as the pipelines list shows it (#Q6206).
 */
export const ciPipelineLastRunSchema = ciRunSummarySchema.pick({
  id: true,
  runNumber: true,
  status: true,
  startedAt: true,
  endedAt: true,
  createdAt: true,
});

export type CiPipelineLastRun = Infer<typeof ciPipelineLastRunSchema>;
