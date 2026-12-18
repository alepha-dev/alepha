import { type Infer, z } from "alepha";

import { ciPipelineJobSchema } from "./ciPipelineJobSchema.ts";
import { ciPipelineSlugSchema } from "./ciPipelineSlugSchema.ts";
import { ciPipelineTriggersSchema } from "./ciPipelineTriggersSchema.ts";

/**
 * A starter CI pipeline preset offered in the Lore UI (#E231, #Q5506).
 */
export const ciPipelinePresetSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  description: z.string().min(1).max(300),
  slug: ciPipelineSlugSchema,
  name: z.string().min(1).max(120),
  triggers: ciPipelineTriggersSchema,
  jobs: z.record(z.string(), ciPipelineJobSchema),
});

export type CiPipelinePreset = Infer<typeof ciPipelinePresetSchema>;
