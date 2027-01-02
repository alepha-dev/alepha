import { LoreCoreApi } from "@lore/core/api";
import { $module } from "alepha";
import { AlephaLock } from "alepha/lock";

import { GitBackend } from "./backends/GitBackend.ts";
import { LocalGitBackend } from "./backends/LocalGitBackend.ts";
import { CiPipelineController } from "./controllers/CiPipelineController.ts";
import { CiRunController } from "./controllers/CiRunController.ts";
import { CiSecretController } from "./controllers/CiSecretController.ts";
import { CodeBrowserController } from "./controllers/CodeBrowserController.ts";
import { CodeCommitStatusController } from "./controllers/CodeCommitStatusController.ts";
import { CodeDependencyController } from "./controllers/CodeDependencyController.ts";
import { GitHttpController } from "./controllers/GitHttpController.ts";
import { CiScheduleJobs } from "./jobs/CiScheduleJobs.ts";
import { CodeBackupJobs } from "./jobs/CodeBackupJobs.ts";
import { CodeBlameJobs } from "./jobs/CodeBlameJobs.ts";
import { CodeDependencyJobs } from "./jobs/CodeDependencyJobs.ts";
import { CodeIndexJobs } from "./jobs/CodeIndexJobs.ts";
import { BuildAudits } from "./services/BuildAudits.ts";
import { BuildGitBranchChecker } from "./services/BuildGitBranchChecker.ts";
import { BuildProjectDeletion } from "./services/BuildProjectDeletion.ts";
import { BuildProjectMerge } from "./services/BuildProjectMerge.ts";
import { BuildPromptPages } from "./services/BuildPromptPages.ts";
import { CiExclusiveLine } from "./services/CiExclusiveLine.ts";
import { CiGlobMatcher } from "./services/CiGlobMatcher.ts";
import { CiLogFollower } from "./services/CiLogFollower.ts";
import { CiOrchestratorService } from "./services/CiOrchestratorService.ts";
import { CiPipelineService } from "./services/CiPipelineService.ts";
import { CiPipelineValidator } from "./services/CiPipelineValidator.ts";
import { CiRunnerPoolService } from "./services/CiRunnerPoolService.ts";
import { CiSchedule } from "./services/CiSchedule.ts";
import { CiSchedulerService } from "./services/CiSchedulerService.ts";
import { CiSecretService } from "./services/CiSecretService.ts";
import { CodeAuthors } from "./services/CodeAuthors.ts";
import { CodeBlameService } from "./services/CodeBlameService.ts";
import { CodeBrowserService } from "./services/CodeBrowserService.ts";
import { CodeCommitDecorator } from "./services/CodeCommitDecorator.ts";
import { CodeCommitIndex } from "./services/CodeCommitIndex.ts";
import { CodeCommitStatusService } from "./services/CodeCommitStatusService.ts";
import { CodeCompareService } from "./services/CodeCompareService.ts";
import { CodeDependencyReader } from "./services/CodeDependencyReader.ts";
import { CodeDependencyService } from "./services/CodeDependencyService.ts";
import { CodeDiffService } from "./services/CodeDiffService.ts";
import { CodePushRecorder } from "./services/CodePushRecorder.ts";
import { CodeReadAccess } from "./services/CodeReadAccess.ts";
import { CodeWorkspaceService } from "./services/CodeWorkspaceService.ts";
import { DefaultBranchVerifyGuard } from "./services/DefaultBranchVerifyGuard.ts";
import { GitAccessService } from "./services/GitAccessService.ts";
import { GitBrowserRedirect } from "./services/GitBrowserRedirect.ts";
import { GitReceivePack } from "./services/GitReceivePack.ts";
import { GitRepositoryService } from "./services/GitRepositoryService.ts";
import { GitTreeDiff } from "./services/GitTreeDiff.ts";
import { LockfileParser } from "./services/LockfileParser.ts";
import { LoreCodeForgeProvider } from "./services/LoreCodeForgeProvider.ts";
import { LoreGitTokenService } from "./services/LoreGitTokenService.ts";
import { LoreJobCiRuns } from "./services/LoreJobCiRuns.ts";
import { LoreJsonService } from "./services/LoreJsonService.ts";
import { LoreRepoConnection } from "./services/LoreRepoConnection.ts";
import { NpmPackageService } from "./services/NpmPackageService.ts";
import { NpmRegistry } from "./services/NpmRegistry.ts";
import { VendoredSourceService } from "./services/VendoredSourceService.ts";
import { VendorLockReader } from "./services/VendorLockReader.ts";
import { VendorRemote } from "./services/VendorRemote.ts";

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
    BuildGitBranchChecker,
    GitTreeDiff,
    CodeCommitIndex,
    CiScheduleJobs,
    CodeIndexJobs,
    CodeDiffService,
    CodeCompareService,
    CodeBlameService,
    CodeBlameJobs,
    CodeAuthors,
    BuildProjectMerge,
    BuildProjectDeletion,
    GitRepositoryService,
    LoreJsonService,
    LockfileParser,
    CodeDependencyReader,
    NpmRegistry,
    NpmPackageService,
    VendorLockReader,
    VendorRemote,
    VendoredSourceService,
    CodeDependencyService,
    CodeDependencyJobs,
    BuildPromptPages,
    DefaultBranchVerifyGuard,
    CodeReadAccess,
    CodeCommitStatusService,
    CodeCommitDecorator,
    CodeBrowserService,
    CodeWorkspaceService,
    CodeBrowserController,
    CodeCommitStatusController,
    CodeDependencyController,
    CiPipelineValidator,
    CiGlobMatcher,
    CiPipelineService,
    CiSecretService,
    CiSchedule,
    CiRunnerPoolService,
    CiExclusiveLine,
    CiSchedulerService,
    CiOrchestratorService,
    CiLogFollower,
    LoreJobCiRuns,
    CiPipelineController,
    CiRunController,
    CiSecretController,
    LoreGitTokenService,
    LoreCodeForgeProvider,
    LoreRepoConnection,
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
  type GitCommitStat,
  type GitCommitTreeInput,
  type GitLineStat,
  type GitMergeTreeResult,
  type GitPerson,
  type GitReadOptions,
  type GitRefTip,
  type GitRepositoryInfo,
  type GitRpcRequest,
  type GitRpcResponse,
  type GitService,
  type GitTreeChange,
  type GitTreeEntry,
} from "./backends/GitBackend.ts";
export { LocalGitBackend } from "./backends/LocalGitBackend.ts";
export { CiPipelineController } from "./controllers/CiPipelineController.ts";
export { CiRunController } from "./controllers/CiRunController.ts";
export { CiSecretController } from "./controllers/CiSecretController.ts";
export { CodeBrowserController } from "./controllers/CodeBrowserController.ts";
export { CodeCommitStatusController } from "./controllers/CodeCommitStatusController.ts";
export { CodeDependencyController } from "./controllers/CodeDependencyController.ts";
export { GitHttpController } from "./controllers/GitHttpController.ts";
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
  type CodeDependenciesRow,
  codeDependencies,
} from "./entities/codeDependencies.ts";
export {
  type CodeNpmPackageRow,
  codeNpmPackages,
} from "./entities/codeNpmPackages.ts";
export {
  type CodeRepository,
  codeRepositories,
} from "./entities/codeRepositories.ts";
export { CodeBackupJobs } from "./jobs/CodeBackupJobs.ts";
export { CodeBlameJobs } from "./jobs/CodeBlameJobs.ts";
export { CiScheduleJobs } from "./jobs/CiScheduleJobs.ts";
export { CodeDependencyJobs } from "./jobs/CodeDependencyJobs.ts";
export { CodeIndexJobs } from "./jobs/CodeIndexJobs.ts";
export { buildCapabilityOptionsSchema } from "./schemas/buildCapabilityOptionsSchema.ts";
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
  type CiPipelineLastRun,
  ciPipelineLastRunSchema,
} from "./schemas/ciPipelineLastRunSchema.ts";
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
export { type CodeBot, codeBotSchema } from "./schemas/codeBotSchema.ts";
export {
  type CodeCommitContext,
  codeCommitContextSchema,
} from "./schemas/codeCommitContextSchema.ts";
export {
  type CodeCommitStat,
  codeCommitStatSchema,
} from "./schemas/codeCommitStatSchema.ts";
export {
  type CodeDeployment,
  codeDeploymentSchema,
} from "./schemas/codeDeploymentSchema.ts";
export {
  type CodeDiffStat,
  codeDiffStatSchema,
} from "./schemas/codeDiffStatSchema.ts";
export { type CodePaths, codePathsSchema } from "./schemas/codePathsSchema.ts";
export {
  type CodeSinceTag,
  codeSinceTagSchema,
} from "./schemas/codeSinceTagSchema.ts";
export { codeVerifySchema } from "./schemas/codeVerifySchema.ts";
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
export { codeFileSchema } from "./schemas/codeFileSchema.ts";
export { codeLocationQuerySchema } from "./schemas/codeLocationQuerySchema.ts";
export { codeCommitTypeSchema } from "./schemas/codeCommitTypeSchema.ts";
export { codeLogEntrySchema } from "./schemas/codeLogEntrySchema.ts";
export { codeLogSchema } from "./schemas/codeLogSchema.ts";
export { codePersonSchema } from "./schemas/codePersonSchema.ts";
export { codeQuestRefSchema } from "./schemas/codeQuestRefSchema.ts";
export { codeRefSchema } from "./schemas/codeRefSchema.ts";
export { codeRepositoryDetailSchema } from "./schemas/codeRepositoryDetailSchema.ts";
export { codeRevisionSchema } from "./schemas/codeRevisionSchema.ts";
export { codeTagCommitsSchema } from "./schemas/codeTagCommitsSchema.ts";
export { codeTagSchema } from "./schemas/codeTagSchema.ts";
export { codeTreeCommitsSchema } from "./schemas/codeTreeCommitsSchema.ts";
export { codeTreeSchema } from "./schemas/codeTreeSchema.ts";
export { gitRepositorySchema } from "./schemas/gitRepositorySchema.ts";
export { gitRepositorySlugSchema } from "./schemas/gitRepositorySlugSchema.ts";
export { BuildAudits } from "./services/BuildAudits.ts";
export { BuildGitBranchChecker } from "./services/BuildGitBranchChecker.ts";
export { BuildProjectDeletion } from "./services/BuildProjectDeletion.ts";
export { BuildProjectMerge } from "./services/BuildProjectMerge.ts";
export { CiGlobMatcher } from "./services/CiGlobMatcher.ts";
export { CiOrchestratorService } from "./services/CiOrchestratorService.ts";
export { CiPipelineService } from "./services/CiPipelineService.ts";
export { CiPipelineValidator } from "./services/CiPipelineValidator.ts";
export { CiSchedule } from "./services/CiSchedule.ts";
export { CiJobOrder } from "./services/CiJobOrder.ts";
export { CiExclusiveLine } from "./services/CiExclusiveLine.ts";
export { CiRunnerPoolService } from "./services/CiRunnerPoolService.ts";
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
export {
  type CodeDependency,
  CodeDependencyReader,
  type CodeDependencyReading,
  type CodeDependencyUse,
} from "./services/CodeDependencyReader.ts";
export { CodeDependencyService } from "./services/CodeDependencyService.ts";
export { NpmPackageService } from "./services/NpmPackageService.ts";
export { type NpmAnswer, NpmRegistry } from "./services/NpmRegistry.ts";
export {
  type NpmRelease,
  type NpmUpdate,
  NpmVersions,
} from "./services/NpmVersions.ts";
export { VendoredSourceService } from "./services/VendoredSourceService.ts";
export {
  VendorLockReader,
  type VendorLockReading,
  type VendorLockSource,
} from "./services/VendorLockReader.ts";
export {
  type VendorClone,
  VendorRemote,
  type VendorRemoteRelease,
} from "./services/VendorRemote.ts";
export { CodeDiffService } from "./services/CodeDiffService.ts";
export { CodeCommitStatusService } from "./services/CodeCommitStatusService.ts";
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
export { GitDailyBundleStorage } from "./services/GitDailyBundleStorage.ts";
export {
  type GitHeadRewrite,
  GitReceivePack,
  type GitRefCommand,
} from "./services/GitReceivePack.ts";
export {
  GitRepoLock,
  type GitRepoLockOptions,
} from "./services/GitRepoLock.ts";
export { GitRepositoryService } from "./services/GitRepositoryService.ts";
export {
  GitTreeDiff,
  type GitTreeDiffOptions,
  type GitTreeDiffResult,
} from "./services/GitTreeDiff.ts";
export { type LineDiffOp, LineDiff } from "./services/LineDiff.ts";
export { LoreCodeForgeProvider } from "./services/LoreCodeForgeProvider.ts";
export { DefaultBranchVerifyGuard } from "./services/DefaultBranchVerifyGuard.ts";
export {
  type LoreProjectConfig,
  type LoreVerifyJob,
  type LoreVerifyJobs,
  LoreJsonService,
} from "./services/LoreJsonService.ts";
export { LoreRepoConnection } from "./services/LoreRepoConnection.ts";
export {
  type LoreGitTokenPayload,
  LoreGitTokenService,
} from "./services/LoreGitTokenService.ts";
