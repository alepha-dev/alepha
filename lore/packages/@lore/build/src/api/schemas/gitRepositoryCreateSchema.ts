import { z } from "alepha";

import { gitRepositorySlugSchema } from "./gitRepositorySlugSchema.ts";

/**
 * What creating a repository takes: its slug and, optionally, the branch its
 * HEAD names (`main` when omitted).
 */
export const gitRepositoryCreateSchema = z.object({
  slug: gitRepositorySlugSchema,
  defaultBranch: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/)
    .optional(),
});
