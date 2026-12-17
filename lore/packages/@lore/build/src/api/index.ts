import { LoreCoreApi } from "@lore/core/api";
import { $module } from "alepha";
import { AlephaLock } from "alepha/lock";

import { GitBackend } from "./backends/GitBackend.ts";
import { LocalGitBackend } from "./backends/LocalGitBackend.ts";
import { CodeBrowserController } from "./controllers/CodeBrowserController.ts";
import { GitHttpController } from "./controllers/GitHttpController.ts";
import { GitRepositoryController } from "./controllers/GitRepositoryController.ts";
import { CodeBackupJobs } from "./jobs/CodeBackupJobs.ts";
import { CodeBlameJobs } from "./jobs/CodeBlameJobs.ts";
import { CodeIndexJobs } from "./jobs/CodeIndexJobs.ts";
import { BuildAudits } from "./services/BuildAudits.ts";
import { BuildProjectDeletion } from "./services/BuildProjectDeletion.ts";
import { BuildProjectMerge } from "./services/BuildProjectMerge.ts";
import { CodeAuthors } from "./services/CodeAuthors.ts";
import { CodeBlameService } from "./services/CodeBlameService.ts";
import { CodeBrowserService } from "./services/CodeBrowserService.ts";
import { CodeCommitIndex } from "./services/CodeCommitIndex.ts";
import { CodeCompareService } from "./services/CodeCompareService.ts";
import { CodeDiffService } from "./services/CodeDiffService.ts";
import { CodePushRecorder } from "./services/CodePushRecorder.ts";
import { CodeReadAccess } from "./services/CodeReadAccess.ts";
import { GitAccessService } from "./services/GitAccessService.ts";
import { GitBrowserRedirect } from "./services/GitBrowserRedirect.ts";
import { GitReceivePack } from "./services/GitReceivePack.ts";
import { GitRepositoryService } from "./services/GitRepositoryService.ts";
import { GitTreeDiff } from "./services/GitTreeDiff.ts";
import { LoreCodeForgeProvider } from "./services/LoreCodeForgeProvider.ts";
import { LoreGitTokenService } from "./services/LoreGitTokenService.ts";

/**
 * The server half of `@lore/build`, Lore's fourth pillar (#E162, restored in
 * #E219): native bare git repositories on disk, smart HTTP, lease-renewing
 * write locking, `#Q<n>` push recording, and object-storage bundle backups
 * with atomic auto-hydration.
 *
 * Depends on `@lore/core` only (`LorePackageGraph`). Quality stays
 * permanently in `@lore/core` under `reports.quality`.
 *
 * @module
 */
export const LoreBuildApi = $module({
  name: "lore.build.api",
  imports: [LoreCoreApi, AlephaLock],
  services: [
    BuildAudits,
    GitTreeDiff,
    CodeCommitIndex,
    CodeIndexJobs,
    CodeDiffService,
    CodeCompareService,
    CodeBlameService,
    CodeBlameJobs,
    CodeAuthors,
    BuildProjectMerge,
    BuildProjectDeletion,
    GitRepositoryService,
    CodeReadAccess,
    CodeBrowserService,
    GitRepositoryController,
    CodeBrowserController,
    LoreGitTokenService,
    LoreCodeForgeProvider,
    GitReceivePack,
    GitAccessService,
    CodePushRecorder,
    CodeBackupJobs,
    GitBrowserRedirect,
    GitHttpController,
  ],
  register: (alepha) => {
    alepha.with({
      optional: true,
      provide: GitBackend,
      use: LocalGitBackend,
    });
  },
});

export {
  GitBackend,
  type GitBlobResult,
  type GitCommit,
  type GitCommitDetail,
  type GitPerson,
  type GitReadOptions,
  type GitRefTip,
  type GitRepositoryInfo,
  type GitRpcRequest,
  type GitRpcResponse,
  type GitService,
  type GitTreeEntry,
} from "./backends/GitBackend.ts";
export { LocalGitBackend } from "./backends/LocalGitBackend.ts";
export { CodeBrowserController } from "./controllers/CodeBrowserController.ts";
export { GitHttpController } from "./controllers/GitHttpController.ts";
export { GitRepositoryController } from "./controllers/GitRepositoryController.ts";
export {
  type CodeBlameCacheRow,
  codeBlameCache,
} from "./entities/codeBlameCache.ts";
export {
  type CodeCommitParentRow,
  codeCommitParents,
} from "./entities/codeCommitParents.ts";
export {
  type CodeCommitPathRow,
  codeCommitPaths,
} from "./entities/codeCommitPaths.ts";
export { type CodeCommitRow, codeCommits } from "./entities/codeCommits.ts";
export {
  type CodeRepository,
  codeRepositories,
} from "./entities/codeRepositories.ts";
export { CodeBackupJobs } from "./jobs/CodeBackupJobs.ts";
export { CodeBlameJobs } from "./jobs/CodeBlameJobs.ts";
export { CodeIndexJobs } from "./jobs/CodeIndexJobs.ts";
export { buildCapabilityOptionsSchema } from "./schemas/buildCapabilityOptionsSchema.ts";
export { codeAuthorSchema } from "./schemas/codeAuthorSchema.ts";
export { codeBlameSchema } from "./schemas/codeBlameSchema.ts";
export { codeBranchSchema } from "./schemas/codeBranchSchema.ts";
export { codeCommitDetailSchema } from "./schemas/codeCommitDetailSchema.ts";
export { codeCommitSummarySchema } from "./schemas/codeCommitSummarySchema.ts";
export { codeCompareSchema } from "./schemas/codeCompareSchema.ts";
export { codeDiffFileSchema } from "./schemas/codeDiffFileSchema.ts";
export { codeDiffHunkSchema } from "./schemas/codeDiffHunkSchema.ts";
export { codeDiffLineSchema } from "./schemas/codeDiffLineSchema.ts";
export { codeDiffSchema } from "./schemas/codeDiffSchema.ts";
export { codeFileSchema } from "./schemas/codeFileSchema.ts";
export { codeLocationQuerySchema } from "./schemas/codeLocationQuerySchema.ts";
export { codeLogEntrySchema } from "./schemas/codeLogEntrySchema.ts";
export { codeLogSchema } from "./schemas/codeLogSchema.ts";
export { codePersonSchema } from "./schemas/codePersonSchema.ts";
export { codeQuestRefSchema } from "./schemas/codeQuestRefSchema.ts";
export { codeRefSchema } from "./schemas/codeRefSchema.ts";
export { codeRepositoryDetailSchema } from "./schemas/codeRepositoryDetailSchema.ts";
export { codeRevisionSchema } from "./schemas/codeRevisionSchema.ts";
export { codeTagSchema } from "./schemas/codeTagSchema.ts";
export { codeTreeCommitsSchema } from "./schemas/codeTreeCommitsSchema.ts";
export { codeTreeSchema } from "./schemas/codeTreeSchema.ts";
export { gitRepositoryCreateSchema } from "./schemas/gitRepositoryCreateSchema.ts";
export { gitRepositorySchema } from "./schemas/gitRepositorySchema.ts";
export { gitRepositorySlugSchema } from "./schemas/gitRepositorySlugSchema.ts";
export { BuildAudits } from "./services/BuildAudits.ts";
export { BuildProjectDeletion } from "./services/BuildProjectDeletion.ts";
export { BuildProjectMerge } from "./services/BuildProjectMerge.ts";
export { CodeAuthors } from "./services/CodeAuthors.ts";
export {
  type BlameState,
  type BlameSuspect,
  CodeBlameService,
} from "./services/CodeBlameService.ts";
export { CodeBrowserService } from "./services/CodeBrowserService.ts";
export { CodeCommitIndex } from "./services/CodeCommitIndex.ts";
export {
  CodeCompareService,
  type CodeComparison,
} from "./services/CodeCompareService.ts";
export { CodeDiffService } from "./services/CodeDiffService.ts";
export {
  type CodePush,
  CodePushRecorder,
} from "./services/CodePushRecorder.ts";
export { CodeReadAccess } from "./services/CodeReadAccess.ts";
export {
  type GitAccessDecision,
  GitAccessService,
} from "./services/GitAccessService.ts";
export { GitBrowserRedirect } from "./services/GitBrowserRedirect.ts";
export { GitBundleStorage } from "./services/GitBundleStorage.ts";
export {
  type GitHeadRewrite,
  GitReceivePack,
  type GitRefCommand,
} from "./services/GitReceivePack.ts";
export {
  type GitRepoLease,
  GitRepoLock,
  type GitRepoLockOptions,
} from "./services/GitRepoLock.ts";
export { GitRepositoryService } from "./services/GitRepositoryService.ts";
export {
  type GitTreeChange,
  GitTreeDiff,
  type GitTreeDiffOptions,
  type GitTreeDiffResult,
} from "./services/GitTreeDiff.ts";
export { type LineDiffOp, LineDiff } from "./services/LineDiff.ts";
export { LoreCodeForgeProvider } from "./services/LoreCodeForgeProvider.ts";
export {
  type LoreGitTokenPayload,
  LoreGitTokenService,
} from "./services/LoreGitTokenService.ts";
