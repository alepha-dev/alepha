import { type Infer, z } from "alepha";

import { codeCommitStatusSchema } from "./codeCommitStatusSchema.ts";
import { codePullRequestCommentSchema } from "./codePullRequestCommentSchema.ts";
import { codePullRequestReviewSchema } from "./codePullRequestReviewSchema.ts";
import { codePullRequestSummarySchema } from "./codePullRequestSummarySchema.ts";

export const codePullRequestDetailSchema = codePullRequestSummarySchema.extend({
  body: z.string().optional(),
  comments: z.array(codePullRequestCommentSchema),
  reviews: z.array(codePullRequestReviewSchema),
  statuses: z.array(codeCommitStatusSchema),
  failingChecks: z.array(
    z.object({
      id: z.integer(),
      name: z.string(),
      url: z.string().optional(),
    }),
  ),
});

export type CodePullRequestDetail = Infer<typeof codePullRequestDetailSchema>;
