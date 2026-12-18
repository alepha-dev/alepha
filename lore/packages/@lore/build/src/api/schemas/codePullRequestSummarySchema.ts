import { PULL_REQUEST_CHECKS, PULL_REQUEST_REVIEWS } from "@lore/core/schemas";
import { type Infer, z } from "alepha";

import { codeMergeStrategySchema } from "./codeMergeStrategySchema.ts";
import { codePullRequestAuthorSchema } from "./codePullRequestAuthorSchema.ts";
import { codePullRequestStateSchema } from "./codePullRequestStateSchema.ts";

export const codePullRequestSummarySchema = z.object({
  id: z.uuid(),
  projectId: z.integer(),
  repositoryId: z.integer(),
  repositorySlug: z.string(),
  number: z.integer(),
  title: z.string(),
  headRef: z.string(),
  baseRef: z.string(),
  headSha: z.string(),
  state: codePullRequestStateSchema,
  checks: z.enum(PULL_REQUEST_CHECKS),
  review: z.enum(PULL_REQUEST_REVIEWS),
  mergeableState: z.string().optional(),
  mergeStrategy: codeMergeStrategySchema.optional(),
  mergeCommitSha: z.string().optional(),
  authorId: z.uuid().optional(),
  author: codePullRequestAuthorSchema.optional(),
  mergedBy: z.uuid().optional(),
  mergedByAuthor: codePullRequestAuthorSchema.optional(),
  commentCount: z.integer(),
  url: z.string(),
  readyAt: z.string().optional(),
  mergedAt: z.string().optional(),
  closedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type CodePullRequestSummary = Infer<typeof codePullRequestSummarySchema>;
