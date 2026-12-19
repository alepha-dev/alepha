import { type Infer, z } from "alepha";

import { ciPipelineSlugSchema } from "./ciPipelineSlugSchema.ts";
import { CI_RUN_EVENTS, CI_RUN_STATUSES } from "./ciRunValues.ts";

/**
 * Summary row for a Lore CI run returned by list endpoints (#E231, #Q5507).
 */
export const ciRunSummarySchema = z.object({
  id: z.uuid(),
  projectId: z.integer(),
  repositoryId: z.integer(),
  pipelineId: z.uuid().nullable().optional(),
  runNumber: z.integer().min(1),
  rerunOfRunId: z.uuid().nullable().optional(),
  pipelineSlug: ciPipelineSlugSchema,
  pipelineName: z.string(),
  event: z.enum(CI_RUN_EVENTS),
  ref: z.string(),
  sha: z.string(),
  pullRequestNumber: z.integer().nullable().optional(),
  parentJobId: z.uuid().nullable().optional(),
  status: z.enum(CI_RUN_STATUSES),
  queueReason: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  endedAt: z.string().nullable().optional(),
  triggeredBy: z.uuid().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CiRunSummary = Infer<typeof ciRunSummarySchema>;
