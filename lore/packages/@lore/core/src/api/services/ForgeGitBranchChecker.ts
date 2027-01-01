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
  type GitAnswers,
  GitBranchRegistry,
  type GitBranchTips,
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
 *
 * Within one operation, given its {@link GitAnswers}, a comparison is asked
 * once, and the default branch is checked once (#Q6528).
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
      this.registry.register((projectId, branch, answers) =>
        this.hasUnmergedBranch(projectId, branch, answers),
      );
      this.registry.registerCommitChecker((projectId, sha, answers) =>
        this.hasUnmergedBranch(projectId, sha, answers),
      );
      this.registry.registerCommitsReader((projectId, branch, answers) =>
        this.unmergedCommits(projectId, branch, answers),
      );
      this.registry.registerDefaultCommitsReader((projectId, ref) =>
        this.defaultCommitsSince(projectId, ref),
      );
      this.registry.registerPresenceReader((projectId, branch) =>
        this.holdsBranch(projectId, branch),
      );
      this.registry.registerTipsReader((projectId, branches) =>
        this.tips(projectId, branches),
      );
    },
  });

  public async hasUnmergedBranch(
    projectId: number,
    /** A branch name or a commit sha. */
    branch: string,
    answers?: GitAnswers,
  ): Promise<boolean> {
    const result = await this.compare(projectId, branch, { answers });
    return !!result && result.aheadBy > 0;
  }

  /**
   * The branch's commits the default branch lacks, or
   * undefined when the forge does not say.
   */
  public async unmergedCommits(
    projectId: number,
    branch: string,
    answers?: GitAnswers,
  ): Promise<GitUnmergedCommit[] | undefined> {
    return (await this.compare(projectId, branch, { answers }))?.aheadCommits;
  }

  /**
   * The commits the default branch has and `ref` lacks (#Q6468), or
   * undefined when the forge does not say, or lists only a part of them.
   */
  public async defaultCommitsSince(
    projectId: number,
    ref: string,
  ): Promise<GitUnmergedCommit[] | undefined> {
    return (await this.compare(projectId, ref, { reverse: true }))
      ?.aheadCommits;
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
   * Where the default branch and these branches point (#Q6824), or undefined
   * without an external forge that says. A failed call throws, and so does a
   * default branch the forge does not show.
   */
  public async tips(
    projectId: number,
    branches: ReadonlyArray<string>,
  ): Promise<GitBranchTips | undefined> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || connection.codeProvider === "lore") return undefined;
    const forge = this.forges.get(connection.codeProvider);
    if (!forge?.branchHead) return undefined;
    const base = await forge.branchHead(connection, connection.defaultBranch);
    if (!base) throw this.noDefaultBranch(connection);
    const heads: Record<string, string> = {};
    for (const branch of branches) {
      const head = await forge.branchHead(connection, branch);
      if (head) heads[branch] = head;
    }
    return { base, heads };
  }

  /**
   * `ref` against the default branch (the other way round with `reverse`), or
   * undefined when the project has no
   * external forge that compares, or the forge says `ref` does not exist.
   * A forge that does not answer throws (#Q6371), after one more try when
   * the failure is its own (a 5xx) and came back fast. Asked once per
   * `answers`, a failure included.
   */
  protected compare(
    projectId: number,
    ref: string,
    options: { reverse?: boolean; answers?: GitAnswers } = {},
  ): Promise<CodeForgeCompareResult | undefined> {
    return this.once(
      options.answers,
      `${projectId}:compare:${options.reverse ? "reverse:" : ""}${ref}`,
      () => this.askComparison(projectId, ref, options),
    );
  }

  /**
   * The answer `answers` holds for this question, or the one `ask` gets now,
   * kept there for the next time.
   */
  protected once<T>(
    answers: GitAnswers | undefined,
    question: string,
    ask: () => Promise<T>,
  ): Promise<T> {
    const known = answers?.get(question) as Promise<T> | undefined;
    if (known) return known;
    const answer = ask();
    answers?.set(question, answer);
    return answer;
  }

  protected async askComparison(
    projectId: number,
    ref: string,
    options: { reverse?: boolean; answers?: GitAnswers },
  ): Promise<CodeForgeCompareResult | undefined> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || connection.codeProvider === "lore") return undefined;
    const forge = this.forges.get(connection.codeProvider);
    if (!forge?.compareCommits) return undefined;
    const { compareCommits } = forge;
    const ask = () =>
      options.reverse
        ? compareCommits(connection, ref, connection.defaultBranch)
        : compareCommits(connection, connection.defaultBranch, ref);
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
      await this.once(options.answers, `${projectId}:default-branch`, () =>
        this.requireDefaultBranch(forge, connection),
      );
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
      throw this.noDefaultBranch(connection);
    }
  }

  protected noDefaultBranch(
    connection: ProjectRepository,
  ): ServiceUnavailableError {
    return new ServiceUnavailableError(
      `The connected repository has no branch "${connection.defaultBranch}" to compare with`,
    );
  }
}
