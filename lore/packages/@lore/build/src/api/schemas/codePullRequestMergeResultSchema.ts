import { type Infer, z } from "alepha";

import { codeMergeStrategySchema } from "./codeMergeStrategySchema.ts";
import { codePullRequestDetailSchema } from "./codePullRequestDetailSchema.ts";

export const codePullRequestMergeResultSchema = z.object({
  pullRequest: codePullRequestDetailSchema,
  mergeCommitSha: z.string(),
  strategy: codeMergeStrategySchema,
  branchDeleted: z.boolean(),
});

export type CodePullRequestMergeResult = Infer<
  typeof codePullRequestMergeResultSchema
>;
