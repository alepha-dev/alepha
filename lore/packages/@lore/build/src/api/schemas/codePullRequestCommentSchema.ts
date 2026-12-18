import { type Infer, z } from "alepha";

import { codeDiffSideSchema } from "./codeDiffSideSchema.ts";
import { codePullRequestAuthorSchema } from "./codePullRequestAuthorSchema.ts";

export const codePullRequestCommentSchema = z.object({
  id: z.uuid(),
  pullRequestId: z.uuid(),
  authorId: z.uuid().optional(),
  author: codePullRequestAuthorSchema.optional(),
  body: z.string(),
  parentId: z.uuid().optional(),
  path: z.string().optional(),
  side: codeDiffSideSchema.optional(),
  line: z.integer().optional(),
  commitSha: z.string().optional(),
  outdated: z.boolean().optional(),
  resolvedAt: z.string().optional(),
  resolvedBy: z.uuid().optional(),
  resolvedByAuthor: codePullRequestAuthorSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CodePullRequestComment = Infer<typeof codePullRequestCommentSchema>;
