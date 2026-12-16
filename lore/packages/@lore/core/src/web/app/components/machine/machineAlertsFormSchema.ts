import { z } from "alepha";

/**
 * A machine's disk and memory thresholds (#Q5289), in percent: empty is
 * off.
 */
export const machineAlertsFormSchema = z.object({
  disk: z.integer().min(1).max(100).optional(),
  memory: z.integer().min(1).max(100).optional(),
});
