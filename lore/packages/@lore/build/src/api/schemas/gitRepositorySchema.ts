import { z } from "alepha";

import { codeCommitSummarySchema } from "./codeCommitSummarySchema.ts";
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
  /**
   * The default branch's last commit; present when `lastCommit=true` was
   * asked and the repository is not empty.
   */
  lastCommit: codeCommitSummarySchema.optional(),
});

export type GitRepository = z.Infer<typeof gitRepositorySchema>;
