import { type Infer, z } from "alepha";

import { codeMergeStrategySchema } from "./codeMergeStrategySchema.ts";

export const codePullRequestMergeSchema = z.object({
  strategy: codeMergeStrategySchema.optional(),
  expectedHeadSha: z.text({ minLength: 40, maxLength: 40 }).optional(),
  deleteBranch: z.boolean().optional(),
  commitMessage: z.text({ minLength: 1, maxLength: 65_536 }).optional(),
});

export type CodePullRequestMerge = Infer<typeof codePullRequestMergeSchema>;
