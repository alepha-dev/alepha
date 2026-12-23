import { type Infer, z } from "alepha";

import { ciPipelineJobSchema } from "./ciPipelineJobSchema.ts";
import { ciPipelineLastRunSchema } from "./ciPipelineLastRunSchema.ts";
import { ciPipelineSlugSchema } from "./ciPipelineSlugSchema.ts";
import { ciPipelineTriggersSchema } from "./ciPipelineTriggersSchema.ts";

/**
 * A DB-defined Lore CI pipeline returned by the API (#E231, #Q5506).
 */
export const ciPipelineSchema = z.object({
  id: z.uuid(),
  projectId: z.integer(),
  repositoryId: z.integer(),
  slug: ciPipelineSlugSchema,
  name: z.string().min(1).max(120),
  enabled: z.boolean(),
  triggers: ciPipelineTriggersSchema,
  jobs: z.record(z.string(), ciPipelineJobSchema),
  // Only in the list, and only once the pipeline has run.
  lastRun: ciPipelineLastRunSchema.optional(),
  updatedBy: z.uuid().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CiPipeline = Infer<typeof ciPipelineSchema>;
