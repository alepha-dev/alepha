import { type Infer, z } from "alepha";

import { codeCommitSummarySchema } from "./codeCommitSummarySchema.ts";
import { codeDependencyStateSchema } from "./codeDependencyStateSchema.ts";
import { codeRefSchema } from "./codeRefSchema.ts";
import { gitRepositorySchema } from "./gitRepositorySchema.ts";

/**
 * A repository's page header (#Q4133): the repository, its branches and
 * tags, and its default branch's last commit.
 */
export const codeRepositoryDetailSchema = z.object({
  repository: gitRepositorySchema,
  branches: z.array(codeRefSchema),
  tags: z.array(codeRefSchema),
  /**
   * The default branch's last commit; absent on an empty repository.
   */
  head: codeCommitSummarySchema.optional(),
  /**
   * The commit index has not reached the default branch's tip yet: history
   * and blame are partial until the backfill catches up.
   */
  indexing: z.boolean(),
  /**
   * The default branch's files and commits; absent on an empty repository.
   */
  counts: z.object({ files: z.integer(), commits: z.integer() }).optional(),
  /**
   * How many packages are behind npm; absent without a `package.json` at the
   * root of the default branch.
   */
  dependencies: z
    .object({ state: codeDependencyStateSchema, behind: z.integer() })
    .optional(),
});

export type CodeRepositoryDetail = Infer<typeof codeRepositoryDetailSchema>;
