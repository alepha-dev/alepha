import { GitBranchRegistry } from "@lore/core/api";
import { $hook, $inject } from "alepha";

import { GitBackend } from "../backends/GitBackend.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";

/**
 * Registers the Lore Git implementation of {@link GitBranchRegistry} (#E243,
 * #Q5739) so Plan's `landsOnComplete` detects unmerged `q/<id>` and `e/<n>`
 * branches without depending on `@lore/build`.
 */
export class BuildGitBranchChecker {
  protected readonly registry = $inject(GitBranchRegistry);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly backend = $inject(GitBackend);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.registry.register((projectId, branch) =>
        this.hasUnmergedBranch(projectId, branch),
      );
    },
  });

  public async hasUnmergedBranch(
    projectId: number,
    branch: string,
  ): Promise<boolean> {
    const repo = await this.repositories.findByProject(projectId);
    if (!repo) return false;
    const headSha = await this.backend.resolve(
      repo.backendRef,
      `refs/heads/${branch}`,
    );
    if (!headSha) return false;
    const baseSha = await this.backend.resolve(
      repo.backendRef,
      `refs/heads/${repo.defaultBranch}`,
    );
    if (!baseSha) return true;
    if (headSha === baseSha) return false;
    const ahead = await this.backend.commits(repo.backendRef, {
      from: baseSha,
      to: headSha,
      limit: 1,
    });
    return ahead.length > 0;
  }
}
