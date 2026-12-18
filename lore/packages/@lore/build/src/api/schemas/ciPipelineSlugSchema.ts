import { type Infer, z } from "alepha";

/**
 * URL-safe slug identifying a CI pipeline within a Lore Git repository
 * (#E231, #Q5506).
 */
export const ciPipelineSlugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]{0,62}$/);

export type CiPipelineSlug = Infer<typeof ciPipelineSlugSchema>;
