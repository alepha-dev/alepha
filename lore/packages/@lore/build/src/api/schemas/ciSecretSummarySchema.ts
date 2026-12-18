import { type Infer, z } from "alepha";

import { ciSecretNameSchema } from "./ciSecretNameSchema.ts";

/**
 * Metadata for an encrypted project CI secret (#E231, #Q5506). Values are
 * write-only and never returned on read.
 */
export const ciSecretSummarySchema = z.object({
  id: z.uuid(),
  name: ciSecretNameSchema,
  protectedOnly: z.boolean(),
  updatedBy: z.uuid().nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CiSecretSummary = Infer<typeof ciSecretSummarySchema>;
