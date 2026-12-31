import { agentHostSlotsSchema, machineNewRunsSchema } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * One Agent host of the project against the run asked about (#E274): its
 * New runs value, whether it is available, its free slots in the lane, and
 * why it does not fit, or not now.
 */
export const promptHostSchema = z.object({
  host: z.text({ maxLength: 64 }),
  newRuns: machineNewRunsSchema,
  available: z.boolean(),
  status: z.text({ maxLength: 32 }).optional(),
  slots: agentHostSlotsSchema.optional(),
  /**
   * Whether it is connected, read with its slots.
   */
  online: z.boolean().optional(),
  refusal: z.text({ maxLength: 2000 }).optional(),
  waits: z.text({ maxLength: 2000 }).optional(),
});

export type PromptHost = Infer<typeof promptHostSchema>;
