import { machineJobCiStepSchema } from "@lore/core/machine";
import { type Infer, z } from "alepha";

import { CI_JOB_STATUSES } from "./ciRunValues.ts";

/**
 * One job node of a Lore CI run returned by the API (#E231, #Q5507).
 */
export const ciJobSchema = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  jobKey: z.string(),
  name: z.string(),
  needs: z.array(z.string()),
  status: z.enum(CI_JOB_STATUSES),
  machineId: z.uuid().nullable().optional(),
  machineSlug: z.string().nullable().optional(),
  hostJobId: z.uuid().nullable().optional(),
  /**
   * What a job that is ready to start waits for (#Q6725).
   */
  queueReason: z.string().nullable().optional(),
  /**
   * Why Lore ended the job before any machine ran it (#Q6816).
   */
  reason: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  endedAt: z.string().nullable().optional(),
  exitCode: z.integer().nullable().optional(),
  stepsSummary: z.array(machineJobCiStepSchema).nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CiJob = Infer<typeof ciJobSchema>;
