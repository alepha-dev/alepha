import { type Infer, z } from "alepha";

import { buildReportAppSchema } from "./buildReportAppSchema.ts";
import { buildReportStepSchema } from "./buildReportStepSchema.ts";

/**
 * What `lore build push` sends (#Q6817): figures, never a list of files. No
 * `day`, which the server stamps, as on a quality push.
 */
export const buildReportPushSchema = z.object({
  commitSha: z.string().min(7).max(40),
  branch: z.string().min(1).max(200),
  /**
   * Where the run ran. Ignored in a Lore job, whose machine the server knows.
   */
  machine: z.string().min(1).max(200).optional(),
  /**
   * The whole run, not the sum of its steps.
   */
  durationMs: z.integer().min(0),
  steps: z.array(buildReportStepSchema).max(300),
  apps: z.array(buildReportAppSchema).max(100),
});

export type BuildReportPush = Infer<typeof buildReportPushSchema>;
