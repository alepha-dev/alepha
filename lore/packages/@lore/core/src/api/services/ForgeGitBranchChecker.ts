import { $hook, $inject } from "alepha";

import {
  type CodeForgeCompareResult,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import {
  GitBranchRegistry,
  type GitUnmergedCommit,
} from "./GitBranchRegistry.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * Registers the external-forge implementation of {@link GitBranchRegistry}
 * (#E244, #Q5750) so `QuestLandingService.landsOnComplete` detects unmerged
 * `q/<id>` and `e/<n>` branches on GitHub/GitLab projects running Quest Flow,
 * and a quest's recorded commits off the default branch (#Q5793): the forge
 * compares a sha the same way it compares a branch, and an unknown one
 * throws, which answers false. A branch's unmerged commits
 * come from the same comparison (#Q6062).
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
      this.registry.registerCommitsReader((projectId, branch) =>
        this.unmergedCommits(projectId, branch),
      );
      this.registry.registerPresenceReader((projectId, branch) =>
        this.holdsBranch(projectId, branch),
      );
    },
  });

  public async hasUnmergedBranch(
    projectId: number,
    /** A branch name or a commit sha. */
    branch: string,
  ): Promise<boolean> {
    const result = await this.compare(projectId, branch);
    return !!result && result.aheadBy > 0;
  }

  /**
   * The branch's commits the default branch lacks, or
   * undefined when the forge does not say.
   */
  public async unmergedCommits(
    projectId: number,
    branch: string,
  ): Promise<GitUnmergedCommit[] | undefined> {
    return (await this.compare(projectId, branch))?.aheadCommits;
  }

  /**
   * Whether the connected repository has this branch (#Q6193), or undefined
   * without an external forge that says. A failed call throws.
   */
  public async holdsBranch(
    projectId: number,
    branch: string,
  ): Promise<boolean | undefined> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || connection.codeProvider === "lore") return undefined;
    const forge = this.forges.get(connection.codeProvider);
    if (!forge?.branchHead) return undefined;
    return (await forge.branchHead(connection, branch)) !== undefined;
  }

  /**
   * `head` against the default branch, or undefined when the project has no
   * external forge, or the forge does not answer.
   */
  protected async compare(
    projectId: number,
    head: string,
  ): Promise<CodeForgeCompareResult | undefined> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || connection.codeProvider === "lore") return undefined;
    const forge = this.forges.get(connection.codeProvider);
    if (!forge?.compareCommits) return undefined;
    try {
      return await forge.compareCommits(
        connection,
        connection.defaultBranch,
        head,
      );
    } catch {
      return undefined;
    }
  }
}
