import { z } from "alepha";

import { HOST_JOB_STATUSES } from "../../api/schemas/hostJobValues.ts";
import { hostMachineJobSchema } from "../../api/schemas/hostMachineJobSchema.ts";
import { projectParamsSchema } from "./projectParamsSchema.ts";

/**
 * How a tool names one machine: its slug, among the project's machines.
 */
export const hostNameParamsSchema = projectParamsSchema.extend({
  host: z
    .string()
    .min(1)
    .max(64)
    .describe(
      "The machine's slug (`ovh`, `vps-ovh`), among the machines the project holds or borrows (machine:read).",
    ),
});

// -----------------------------------------------------------------------------
// host_jobs
// -----------------------------------------------------------------------------

export const hostJobsParamsSchema = hostNameParamsSchema.extend({
  status: z
    .enum(HOST_JOB_STATUSES)
    .optional()
    .describe("Only the jobs in this status."),
  limit: z
    .integer()
    .min(1)
    .max(500)
    .optional()
    .describe("How many jobs, newest first. Defaults to 50."),
});

export const hostJobsResultSchema = z.object({
  host: z.string(),
  jobs: z.array(hostMachineJobSchema),
});
