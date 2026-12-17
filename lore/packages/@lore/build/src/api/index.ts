import { LoreCoreApi } from "@lore/core/api";
import { $module } from "alepha";
import { AlephaLock } from "alepha/lock";

import { GitBackend } from "./backends/GitBackend.ts";
import { LocalGitBackend } from "./backends/LocalGitBackend.ts";
import { GitHttpController } from "./controllers/GitHttpController.ts";
import { GitRepositoryController } from "./controllers/GitRepositoryController.ts";
import { CodeBackupJobs } from "./jobs/CodeBackupJobs.ts";
import { BuildAudits } from "./services/BuildAudits.ts";
import { BuildProjectDeletion } from "./services/BuildProjectDeletion.ts";
import { BuildProjectMerge } from "./services/BuildProjectMerge.ts";
import { CodePushRecorder } from "./services/CodePushRecorder.ts";
import { GitAccessService } from "./services/GitAccessService.ts";
import { GitBundleStorage } from "./services/GitBundleStorage.ts";
import { GitReceivePack } from "./services/GitReceivePack.ts";
import { GitRepoLock } from "./services/GitRepoLock.ts";
import { GitRepositoryService } from "./services/GitRepositoryService.ts";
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
    GitRepoLock,
    GitBundleStorage,
    BuildProjectMerge,
    BuildProjectDeletion,
    GitRepositoryService,
    GitRepositoryController,
    LoreGitTokenService,
    LoreCodeForgeProvider,
    GitReceivePack,
    GitAccessService,
    CodePushRecorder,
    CodeBackupJobs,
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
export { GitHttpController } from "./controllers/GitHttpController.ts";
export { GitRepositoryController } from "./controllers/GitRepositoryController.ts";
export {
  type CodeRepository,
  codeRepositories,
} from "./entities/codeRepositories.ts";
export { CodeBackupJobs } from "./jobs/CodeBackupJobs.ts";
export { buildCapabilityOptionsSchema } from "./schemas/buildCapabilityOptionsSchema.ts";
export { gitRepositoryCreateSchema } from "./schemas/gitRepositoryCreateSchema.ts";
export { gitRepositorySchema } from "./schemas/gitRepositorySchema.ts";
export { gitRepositorySlugSchema } from "./schemas/gitRepositorySlugSchema.ts";
export { BuildAudits } from "./services/BuildAudits.ts";
export { BuildProjectDeletion } from "./services/BuildProjectDeletion.ts";
export { BuildProjectMerge } from "./services/BuildProjectMerge.ts";
export {
  type CodePush,
  CodePushRecorder,
} from "./services/CodePushRecorder.ts";
export {
  type GitAccessDecision,
  GitAccessService,
} from "./services/GitAccessService.ts";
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
export { LoreCodeForgeProvider } from "./services/LoreCodeForgeProvider.ts";
export {
  type LoreGitTokenPayload,
  LoreGitTokenService,
} from "./services/LoreGitTokenService.ts";
