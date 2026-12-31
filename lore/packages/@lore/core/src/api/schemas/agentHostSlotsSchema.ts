import { z } from "alepha";

/**
 * A machine's slots in the lane a run asks for (#E274): how many are free
 * now, and how many it has.
 */
export const agentHostSlotsSchema = z.object({
  free: z.integer(),
  total: z.integer(),
});
