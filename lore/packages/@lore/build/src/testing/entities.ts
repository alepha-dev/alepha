import { codeBlameCache } from "../api/entities/codeBlameCache.ts";
import { codeCommitParents } from "../api/entities/codeCommitParents.ts";
import { codeCommitPaths } from "../api/entities/codeCommitPaths.ts";
import { codeCommits } from "../api/entities/codeCommits.ts";
import { codeCommitStatuses } from "../api/entities/codeCommitStatuses.ts";
import { codePullRequestComments } from "../api/entities/codePullRequestComments.ts";
import { codePullRequestReviews } from "../api/entities/codePullRequestReviews.ts";
import { codePullRequests } from "../api/entities/codePullRequests.ts";
import { codeRepositories } from "../api/entities/codeRepositories.ts";

export const buildEntities = [
  codeRepositories,
  codeCommits,
  codeCommitParents,
  codeCommitPaths,
  codeBlameCache,
  codePullRequests,
  codePullRequestComments,
  codePullRequestReviews,
  codeCommitStatuses,
] as const;
