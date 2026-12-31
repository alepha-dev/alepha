import { z } from "alepha";

/**
 * Where a run that names no machine would go now (#E274): the machine Auto
 * would take, by slug, or why the run would wait.
 */
export const agentHostPlacementSchema = z.object({
  machine: z.string().optional(),
  waits: z.string().optional(),
});
