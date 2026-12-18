import { LoreCoreApi } from "@lore/core/api";
import { $module } from "alepha";
import { AlephaLock } from "alepha/lock";

import { GitBackend } from "./backends/GitBackend.ts";
import { LocalGitBackend } from "./backends/LocalGitBackend.ts";
import { CiPipelineController } from "./controllers/CiPipelineController.ts";
import { CiRunController } from "./controllers/CiRunController.ts";
import { CiSecretController } from "./controllers/CiSecretController.ts";
import { CodeBrowserController } from "./controllers/CodeBrowserController.ts";
import { CodePullRequestController } from "./controllers/CodePullRequestController.ts";
import { GitHttpController } from "./controllers/GitHttpController.ts";
import { GitRepositoryController } from "./controllers/GitRepositoryController.ts";
import { CodeBackupJobs } from "./jobs/CodeBackupJobs.ts";
import { CodeBlameJobs } from "./jobs/CodeBlameJobs.ts";
import { CodeIndexJobs } from "./jobs/CodeIndexJobs.ts";
import { BuildAudits } from "./services/BuildAudits.ts";
import { BuildProjectDeletion } from "./services/BuildProjectDeletion.ts";
import { BuildProjectMerge } from "./services/BuildProjectMerge.ts";
import { CiGlobMatcher } from "./services/CiGlobMatcher.ts";
import { CiOrchestratorService } from "./services/CiOrchestratorService.ts";
import { CiPipelineService } from "./services/CiPipelineService.ts";
import { CiPipelineValidator } from "./services/CiPipelineValidator.ts";
import { CiSchedulerService } from "./services/CiSchedulerService.ts";
import { CiSecretService } from "./services/CiSecretService.ts";
import { CodeAuthors } from "./services/CodeAuthors.ts";
import { CodeBlameService } from "./services/CodeBlameService.ts";
import { CodeBrowserService } from "./services/CodeBrowserService.ts";
import { CodeCommitIndex } from "./services/CodeCommitIndex.ts";
import { CodeCompareService } from "./services/CodeCompareService.ts";
import { CodeDiffService } from "./services/CodeDiffService.ts";
import { CodePullRequestService } from "./services/CodePullRequestService.ts";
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
    CodePullRequestService,
    CodeBrowserService,
    GitRepositoryController,
    CodeBrowserController,
    CodePullRequestController,
    CiPipelineValidator,
    CiGlobMatcher,
    CiPipelineService,
    CiSecretService,
    CiSchedulerService,
    CiOrchestratorService,
    CiPipelineController,
    CiRunController,
    CiSecretController,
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
  type GitCommitTreeInput,
  type GitMergeTreeResult,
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
export { CiPipelineController } from "./controllers/CiPipelineController.ts";
export { CiRunController } from "./controllers/CiRunController.ts";
export { CiSecretController } from "./controllers/CiSecretController.ts";
export { CodeBrowserController } from "./controllers/CodeBrowserController.ts";
export { CodePullRequestController } from "./controllers/CodePullRequestController.ts";
export { GitHttpController } from "./controllers/GitHttpController.ts";
export { GitRepositoryController } from "./controllers/GitRepositoryController.ts";
export { type CodeCiJobRow, codeCiJobs } from "./entities/codeCiJobs.ts";
export {
  type CodeCiPipelineRow,
  codeCiPipelines,
} from "./entities/codeCiPipelines.ts";
export { type CodeCiRunRow, codeCiRuns } from "./entities/codeCiRuns.ts";
export {
  type CodeCiSecretRow,
  codeCiSecrets,
} from "./entities/codeCiSecrets.ts";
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
  type CodeCommitStatusRow,
  codeCommitStatuses,
} from "./entities/codeCommitStatuses.ts";
export {
  type CodePullRequestCommentRow,
  codePullRequestComments,
} from "./entities/codePullRequestComments.ts";
export {
  type CodePullRequestReviewRow,
  codePullRequestReviews,
} from "./entities/codePullRequestReviews.ts";
export {
  type CodePullRequestRow,
  codePullRequests,
} from "./entities/codePullRequests.ts";
export {
  type CodeRepository,
  codeRepositories,
} from "./entities/codeRepositories.ts";
export { CodeBackupJobs } from "./jobs/CodeBackupJobs.ts";
export { CodeBlameJobs } from "./jobs/CodeBlameJobs.ts";
export { CodeIndexJobs } from "./jobs/CodeIndexJobs.ts";
export { buildCapabilityOptionsSchema } from "./schemas/buildCapabilityOptionsSchema.ts";
export {
  type CiChildRun,
  ciChildRunSchema,
} from "./schemas/ciChildRunSchema.ts";
export {
  type CiDispatch,
  ciDispatchSchema,
} from "./schemas/ciDispatchSchema.ts";
export { type CiJob, ciJobSchema } from "./schemas/ciJobSchema.ts";
export {
  type CiPipelineCreate,
  ciPipelineCreateSchema,
} from "./schemas/ciPipelineCreateSchema.ts";
export {
  type CiPipelineJob,
  ciPipelineJobSchema,
} from "./schemas/ciPipelineJobSchema.ts";
export {
  type CiPipelinePreset,
  ciPipelinePresetSchema,
} from "./schemas/ciPipelinePresetSchema.ts";
export {
  type CiPipeline,
  ciPipelineSchema,
} from "./schemas/ciPipelineSchema.ts";
export {
  type CiPipelineSlug,
  ciPipelineSlugSchema,
} from "./schemas/ciPipelineSlugSchema.ts";
export {
  type CiPipelineTriggers,
  ciPipelineTriggersSchema,
} from "./schemas/ciPipelineTriggersSchema.ts";
export {
  type CiPipelineUpdate,
  ciPipelineUpdateSchema,
} from "./schemas/ciPipelineUpdateSchema.ts";
export {
  type CiRunDetail,
  ciRunDetailSchema,
} from "./schemas/ciRunDetailSchema.ts";
export {
  type CiRunSummary,
  ciRunSummarySchema,
} from "./schemas/ciRunSummarySchema.ts";
export {
  CI_JOB_STATUSES,
  CI_JOB_TERMINAL,
  CI_RUN_EVENTS,
  CI_RUN_STATUSES,
  CI_RUN_TERMINAL,
  type CiJobStatus,
  type CiRunEvent,
  type CiRunStatus,
} from "./schemas/ciRunValues.ts";
export {
  type CiSecretName,
  ciSecretNameSchema,
} from "./schemas/ciSecretNameSchema.ts";
export {
  type CiSecretSet,
  ciSecretSetSchema,
} from "./schemas/ciSecretSetSchema.ts";
export {
  type CiSecretSummary,
  ciSecretSummarySchema,
} from "./schemas/ciSecretSummarySchema.ts";
export { codeAuthorSchema } from "./schemas/codeAuthorSchema.ts";
export { codeBlameSchema } from "./schemas/codeBlameSchema.ts";
export { codeBranchSchema } from "./schemas/codeBranchSchema.ts";
export { codeCommitDetailSchema } from "./schemas/codeCommitDetailSchema.ts";
export {
  type CodeCommitStatus,
  codeCommitStatusSchema,
} from "./schemas/codeCommitStatusSchema.ts";
export {
  type CodeCommitStatusSet,
  codeCommitStatusSetSchema,
} from "./schemas/codeCommitStatusSetSchema.ts";
export {
  CODE_COMMIT_STATUS_STATES,
  type CodeCommitStatusState,
  codeCommitStatusStateSchema,
} from "./schemas/codeCommitStatusStateSchema.ts";
export { codeCommitSummarySchema } from "./schemas/codeCommitSummarySchema.ts";
export { codeCompareSchema } from "./schemas/codeCompareSchema.ts";
export { codeDiffFileSchema } from "./schemas/codeDiffFileSchema.ts";
export { codeDiffHunkSchema } from "./schemas/codeDiffHunkSchema.ts";
export { codeDiffLineSchema } from "./schemas/codeDiffLineSchema.ts";
export { codeDiffSchema } from "./schemas/codeDiffSchema.ts";
export {
  CODE_DIFF_SIDES,
  type CodeDiffSide,
  codeDiffSideSchema,
} from "./schemas/codeDiffSideSchema.ts";
export { codeFileSchema } from "./schemas/codeFileSchema.ts";
export { codeLocationQuerySchema } from "./schemas/codeLocationQuerySchema.ts";
export { codeLogEntrySchema } from "./schemas/codeLogEntrySchema.ts";
export { codeLogSchema } from "./schemas/codeLogSchema.ts";
export {
  CODE_MERGE_STRATEGIES,
  type CodeMergeStrategy,
  codeMergeStrategySchema,
} from "./schemas/codeMergeStrategySchema.ts";
export { codePersonSchema } from "./schemas/codePersonSchema.ts";
export {
  type CodePullRequestAuthor,
  codePullRequestAuthorSchema,
} from "./schemas/codePullRequestAuthorSchema.ts";
export {
  type CodePullRequestCommentCreate,
  codePullRequestCommentCreateSchema,
} from "./schemas/codePullRequestCommentCreateSchema.ts";
export {
  type CodePullRequestComment,
  codePullRequestCommentSchema,
} from "./schemas/codePullRequestCommentSchema.ts";
export {
  type CodePullRequestCreate,
  codePullRequestCreateSchema,
} from "./schemas/codePullRequestCreateSchema.ts";
export {
  type CodePullRequestDetail,
  codePullRequestDetailSchema,
} from "./schemas/codePullRequestDetailSchema.ts";
export {
  type CodePullRequestMergeResult,
  codePullRequestMergeResultSchema,
} from "./schemas/codePullRequestMergeResultSchema.ts";
export {
  type CodePullRequestMerge,
  codePullRequestMergeSchema,
} from "./schemas/codePullRequestMergeSchema.ts";
export {
  type CodePullRequestReviewCreate,
  codePullRequestReviewCreateSchema,
} from "./schemas/codePullRequestReviewCreateSchema.ts";
export {
  type CodePullRequestReview,
  codePullRequestReviewSchema,
} from "./schemas/codePullRequestReviewSchema.ts";
export {
  CODE_PULL_REQUEST_STATES,
  type CodePullRequestState,
  codePullRequestStateSchema,
} from "./schemas/codePullRequestStateSchema.ts";
export {
  type CodePullRequestSummary,
  codePullRequestSummarySchema,
} from "./schemas/codePullRequestSummarySchema.ts";
export {
  type CodePullRequestUpdate,
  codePullRequestUpdateSchema,
} from "./schemas/codePullRequestUpdateSchema.ts";
export { codeQuestRefSchema } from "./schemas/codeQuestRefSchema.ts";
export { codeRefSchema } from "./schemas/codeRefSchema.ts";
export { codeRepositoryDetailSchema } from "./schemas/codeRepositoryDetailSchema.ts";
export {
  CODE_PULL_REQUEST_REVIEW_STATES,
  type CodeReviewState,
  codeReviewStateSchema,
} from "./schemas/codeReviewStateSchema.ts";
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
export { CiGlobMatcher } from "./services/CiGlobMatcher.ts";
export { CiOrchestratorService } from "./services/CiOrchestratorService.ts";
export { CiPipelineService } from "./services/CiPipelineService.ts";
export { CiPipelineValidator } from "./services/CiPipelineValidator.ts";
export { CiSchedulerService } from "./services/CiSchedulerService.ts";
export { CiSecretService } from "./services/CiSecretService.ts";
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
export { CodePullRequestService } from "./services/CodePullRequestService.ts";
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
