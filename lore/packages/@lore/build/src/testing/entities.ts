import { codeBlameCache } from "../api/entities/codeBlameCache.ts";
import { codeCommitParents } from "../api/entities/codeCommitParents.ts";
import { codeCommitPaths } from "../api/entities/codeCommitPaths.ts";
import { codeCommits } from "../api/entities/codeCommits.ts";
import { codeCommitStatuses } from "../api/entities/codeCommitStatuses.ts";
import { codeDependencies } from "../api/entities/codeDependencies.ts";
import { codeNpmPackages } from "../api/entities/codeNpmPackages.ts";
import { codeRepositories } from "../api/entities/codeRepositories.ts";

export const buildEntities = [
  codeRepositories,
  codeCommits,
  codeCommitParents,
  codeCommitPaths,
  codeBlameCache,
  codeCommitStatuses,
  codeNpmPackages,
  codeDependencies,
] as const;
