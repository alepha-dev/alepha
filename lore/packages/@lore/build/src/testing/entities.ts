import { codeBlameCache } from "../api/entities/codeBlameCache.ts";
import { codeCommitParents } from "../api/entities/codeCommitParents.ts";
import { codeCommitPaths } from "../api/entities/codeCommitPaths.ts";
import { codeCommits } from "../api/entities/codeCommits.ts";
import { codeRepositories } from "../api/entities/codeRepositories.ts";

export const buildEntities = [
  codeRepositories,
  codeCommits,
  codeCommitParents,
  codeCommitPaths,
  codeBlameCache,
] as const;
