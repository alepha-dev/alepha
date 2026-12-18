import { type Infer, z } from "alepha";

import { CODE_MERGE_STRATEGIES } from "../../../api/schemas/codeMergeStrategySchema.ts";

export const codePullRequestMergeFormSchema = z.object({
  strategy: z.enum(CODE_MERGE_STRATEGIES),
  commitTitle: z.text({ maxLength: 255 }).optional(),
  commitMessage: z.string().max(65_536).optional(),
  deleteBranch: z.boolean().optional(),
});

export type CodePullRequestMergeFormValues = Infer<
  typeof codePullRequestMergeFormSchema
>;
