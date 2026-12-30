import { z } from "alepha";
export const monitorLatencyPointSchema = z.object({
  bucket: z.string(),
  /**
   * The mean over the bucket's passing checks: null when none passed, and
   * always for a push monitor.
   */
  latencyMs: z.number().nullable(),
  count: z.number(),
});
