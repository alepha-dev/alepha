import { type Infer, z } from "alepha";

import { ciPipelineJobSchema } from "./ciPipelineJobSchema.ts";
import { ciPipelineTriggersSchema } from "./ciPipelineTriggersSchema.ts";

/**
 * Payload to update an existing DB-defined Lore CI pipeline (#E231, #Q5506).
 */
export const ciPipelineUpdateSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  enabled: z.boolean().optional(),
  triggers: ciPipelineTriggersSchema.optional(),
  jobs: z.record(z.string(), ciPipelineJobSchema).optional(),
});

export type CiPipelineUpdate = Infer<typeof ciPipelineUpdateSchema>;
