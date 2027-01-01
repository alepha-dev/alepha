import { type Infer, z } from "alepha";

import { buildReportAppSchema } from "./buildReportAppSchema.ts";
import { buildReportStepSchema } from "./buildReportStepSchema.ts";

/**
 * A stored build report (#Q6817).
 */
export const buildReportSchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  updatedAt: z.string(),
  projectId: z.integer(),
  day: z.string(),
  commitSha: z.string(),
  branch: z.string(),
  machine: z.string().optional(),
  durationMs: z.integer(),
  steps: z.array(buildReportStepSchema),
  apps: z.array(buildReportAppSchema),
});

export type BuildReportResource = Infer<typeof buildReportSchema>;
