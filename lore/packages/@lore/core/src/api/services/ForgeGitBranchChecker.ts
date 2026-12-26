import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { HttpError, ServiceUnavailableError } from "alepha/server";

import type { ProjectRepository } from "../entities/projectRepositories.ts";
import {
  type CodeForgeCompareResult,
  type CodeForgeProvider,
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
 * `q/<id>` and `e/<n>` branches on GitHub projects running Quest Flow (GitLab
 * has no comparison yet, so nothing is unmerged there),
 * and a quest's recorded commits off the default branch (#Q5793): the forge
 * compares a sha the same way it compares a branch, and an unknown one
 * is a 404, which answers false. A branch's unmerged commits
 * come from the same comparison (#Q6062). Any other failure throws, which
 * the registry reads as "cannot say", never as "nothing to land" (#Q6371).
 */
export class ForgeGitBranchChecker {
  /**
   * A comparison that failed within this is asked once more. A slower failure
   * is not: a person waits on the answer.
   */
  public static readonly RETRY_WITHIN_MS = 2_000;

  protected readonly registry = $inject(GitBranchRegistry);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly forges = $inject(CodeForgeRegistry);
  protected readonly dateTime = $inject(DateTimeProvider);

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
   * external forge that compares, or the forge says `head` does not exist.
   * A forge that does not answer throws (#Q6371), after one more try when
   * the failure is its own (a 5xx) and came back fast.
   */
  protected async compare(
    projectId: number,
    head: string,
  ): Promise<CodeForgeCompareResult | undefined> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || connection.codeProvider === "lore") return undefined;
    const forge = this.forges.get(connection.codeProvider);
    if (!forge?.compareCommits) return undefined;
    const { compareCommits } = forge;
    const ask = () =>
      compareCommits(connection, connection.defaultBranch, head);
    const startedAt = this.dateTime.nowMillis();
    try {
      return await ask().catch((error) => {
        const quick =
          this.dateTime.nowMillis() - startedAt <
          ForgeGitBranchChecker.RETRY_WITHIN_MS;
        if (quick && error instanceof HttpError && error.status >= 500) {
          return ask();
        }
        throw error;
      });
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
      await this.requireDefaultBranch(forge, connection);
      return undefined;
    }
  }

  /**
   * Throws unless the forge shows the default branch. A comparison's 404 also
   * means a repository Lore no longer reaches (the App uninstalled, the
   * repository taken out of it) or a default branch renamed: neither says
   * that the compared branch does not exist.
   */
  protected async requireDefaultBranch(
    forge: CodeForgeProvider,
    connection: ProjectRepository,
  ): Promise<void> {
    if (!forge.branchHead) return;
    const { defaultBranch } = connection;
    if ((await forge.branchHead(connection, defaultBranch)) === undefined) {
      throw new ServiceUnavailableError(
        `The connected repository has no branch "${defaultBranch}" to compare with`,
      );
    }
  }
}
