import { z } from "alepha";

import { gitRepositorySlugSchema } from "./gitRepositorySlugSchema.ts";

/**
 * A Lore-hosted git repository as the API answers it.
 */
export const gitRepositorySchema = z.object({
  id: z.integer(),
  projectId: z.integer(),
  slug: gitRepositorySlugSchema,
  defaultBranch: z.text(),
  /**
   * The clone URL on this Lore: `/<project>/<slug>.git`, or `/<project>.git`
   * for the repository named like its project.
   */
  cloneUrl: z.text({ maxLength: 2048 }),
  /**
   * Where the repository lives: native bare repositories on disk (`local`).
   */
  backend: z.literal("local"),
  createdAt: z.datetime(),
});
