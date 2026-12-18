import { type Infer, z } from "alepha";

import { codePullRequestAuthorSchema } from "./codePullRequestAuthorSchema.ts";
import { codeReviewStateSchema } from "./codeReviewStateSchema.ts";

export const codePullRequestReviewSchema = z.object({
  id: z.uuid(),
  pullRequestId: z.uuid(),
  authorId: z.uuid().optional(),
  author: codePullRequestAuthorSchema.optional(),
  state: codeReviewStateSchema,
  body: z.string().optional(),
  commitSha: z.string().optional(),
  createdAt: z.string(),
});

export type CodePullRequestReview = Infer<typeof codePullRequestReviewSchema>;
