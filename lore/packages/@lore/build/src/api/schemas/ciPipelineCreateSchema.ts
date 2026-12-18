import { type Infer, z } from "alepha";

import { ciPipelineJobSchema } from "./ciPipelineJobSchema.ts";
import { ciPipelineSlugSchema } from "./ciPipelineSlugSchema.ts";
import { ciPipelineTriggersSchema } from "./ciPipelineTriggersSchema.ts";

/**
 * Payload to create a new DB-defined Lore CI pipeline (#E231, #Q5506).
 */
export const ciPipelineCreateSchema = z.object({
  slug: ciPipelineSlugSchema,
  name: z.string().min(1).max(120),
  enabled: z.boolean().optional(),
  triggers: ciPipelineTriggersSchema,
  jobs: z.record(z.string(), ciPipelineJobSchema),
});

export type CiPipelineCreate = Infer<typeof ciPipelineCreateSchema>;
