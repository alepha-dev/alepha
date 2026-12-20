import { $hook, $inject } from "alepha";

import { CodeForgeRegistry } from "./CodeForgeRegistry.ts";
import { GitBranchRegistry } from "./GitBranchRegistry.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * Registers the external-forge implementation of {@link GitBranchRegistry}
 * (#E244, #Q5750) so `QuestLandingService.landsOnComplete` detects unmerged
 * `q/<id>` and `e/<n>` branches on GitHub/GitLab projects running Quest Flow,
 * and a quest's recorded commits off the default branch (#Q5793): the forge
 * compares a sha the same way it compares a branch, and an unknown one
 * throws, which answers false.
 */
export class ForgeGitBranchChecker {
  protected readonly registry = $inject(GitBranchRegistry);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly forges = $inject(CodeForgeRegistry);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.registry.register((projectId, branch) =>
        this.hasUnmergedBranch(projectId, branch),
      );
      this.registry.registerCommitChecker((projectId, sha) =>
        this.hasUnmergedBranch(projectId, sha),
      );
    },
  });

  public async hasUnmergedBranch(
    projectId: number,
    /** A branch name or a commit sha. */
    branch: string,
  ): Promise<boolean> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || connection.codeProvider === "lore") return false;
    const forge = this.forges.get(connection.codeProvider);
    if (!forge?.compareCommits) return false;
    try {
      const result = await forge.compareCommits(
        connection,
        connection.defaultBranch,
        branch,
      );
      return result.aheadBy > 0;
    } catch {
      return false;
    }
  }
}
