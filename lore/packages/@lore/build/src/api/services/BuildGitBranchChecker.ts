import {
  GitBranchRegistry,
  type GitBranchTips,
  type GitUnmergedCommit,
} from "@lore/core/api";
import { $hook, $inject, AlephaError } from "alepha";

import { GitBackend } from "../backends/GitBackend.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";

/**
 * Registers the Lore Git implementation of {@link GitBranchRegistry} (#E243,
 * #Q5739) so Plan's `landsOnComplete` detects unmerged `q/<id>` and `e/<n>`
 * branches, and a quest's recorded commits off the default branch (#Q5793),
 * without depending on `@lore/build`.
 */
export class BuildGitBranchChecker {
  /**
   * The most unmerged commits of a branch that are read.
   */
  public static readonly COMMITS_READ = 1000;

  protected readonly registry = $inject(GitBranchRegistry);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly backend = $inject(GitBackend);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.registry.register((projectId, branch) =>
        this.hasUnmergedBranch(projectId, branch),
      );
      this.registry.registerCommitChecker((projectId, sha) =>
        this.hasUnmergedCommit(projectId, sha),
      );
      this.registry.registerCommitsReader((projectId, branch) =>
        this.unmergedCommits(projectId, branch),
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
    branch: string,
  ): Promise<boolean> {
    const tips = await this.tipsOf(projectId, branch);
    if (!tips) return false;
    if (!tips.base) return true;
    if (tips.head === tips.base) return false;
    const merged = await this.backend.isAncestor(
      tips.backendRef,
      tips.head,
      tips.base,
    );
    return merged.kind === "ok" && !merged.value;
  }

  /**
   * Whether the project's Lore Git repository has this branch (#Q6193), or
   * undefined when it has no such repository. One whose default branch does
   * not resolve is unreadable, which throws: never a missing branch.
   */
  public async holdsBranch(
    projectId: number,
    branch: string,
  ): Promise<boolean | undefined> {
    const repo = await this.repositories.findByProject(projectId);
    if (!repo) return undefined;
    const resolves = async (name: string) =>
      (await this.backend.resolve(repo.backendRef, `refs/heads/${name}`)) !==
      undefined;
    if (await resolves(branch)) return true;
    if (await resolves(repo.defaultBranch)) return false;
    throw new AlephaError(`Repository ${repo.backendRef} cannot be read`);
  }

  /**
   * Where the default branch and these branches point (#Q6824), or undefined
   * when the project has no Lore Git repository. An unreadable one throws.
   */
  public async tips(
    projectId: number,
    branches: ReadonlyArray<string>,
  ): Promise<GitBranchTips | undefined> {
    const repo = await this.repositories.findByProject(projectId);
    if (!repo) return undefined;
    const resolve = (name: string) =>
      this.backend.resolve(repo.backendRef, `refs/heads/${name}`);
    const base = await resolve(repo.defaultBranch);
    if (!base) {
      throw new AlephaError(`Repository ${repo.backendRef} cannot be read`);
    }
    const heads: Record<string, string> = {};
    for (const branch of branches) {
      const head = await resolve(branch);
      if (head) heads[branch] = head;
    }
    return { base, heads };
  }

  /**
   * The commits of a branch, or of a sha's history, the default branch lacks
   * (#Q6062), or undefined when they cannot all be told: no such repository or branch,
   * or more than `limit`, which the backend answers with an
   * empty list.
   */
  public async unmergedCommits(
    projectId: number,
    branch: string,
    limit = BuildGitBranchChecker.COMMITS_READ,
  ): Promise<GitUnmergedCommit[] | undefined> {
    const tips = await this.tipsOf(projectId, branch);
    if (!tips?.base) return undefined;
    const ahead = await this.backend.commits(tips.backendRef, {
      from: tips.base,
      to: tips.head,
      limit,
    });
    return ahead.length > 0 ? ahead : undefined;
  }

  /**
   * The commits the default branch has and `ref` lacks (#Q6468), or
   * undefined when there are none, or they cannot all be told.
   */
  public async defaultCommitsSince(
    projectId: number,
    ref: string,
    limit = BuildGitBranchChecker.COMMITS_READ,
  ): Promise<GitUnmergedCommit[] | undefined> {
    const tips = await this.tipsOf(projectId, ref);
    if (!tips?.base) return undefined;
    const since = await this.backend.commits(tips.backendRef, {
      from: tips.head,
      to: tips.base,
      limit,
    });
    return since.length > 0 ? since : undefined;
  }

  /**
   * The commit `ref` names, a branch or a full sha, and the default branch's
   * tip, or undefined without a repository or such a ref.
   */
  protected async tipsOf(
    projectId: number,
    ref: string,
  ): Promise<{ backendRef: string; head: string; base?: string } | undefined> {
    const repo = await this.repositories.findByProject(projectId);
    if (!repo) return undefined;
    const head =
      (await this.backend.resolve(repo.backendRef, `refs/heads/${ref}`)) ??
      (GitBackend.isSha(ref)
        ? await this.backend.resolve(repo.backendRef, ref)
        : undefined);
    if (!head) return undefined;
    const base = await this.backend.resolve(
      repo.backendRef,
      `refs/heads/${repo.defaultBranch}`,
    );
    return { backendRef: repo.backendRef, head, base };
  }

  /**
   * Whether `sha` is a commit of the project's Lore Git repository that its
   * default branch does not contain (#Q5793). A sha the repository does not
   * hold (another repository's, or a short one) answers false, and so does
   * an ancestry walk that hits its cap.
   */
  public async hasUnmergedCommit(
    projectId: number,
    sha: string,
  ): Promise<boolean> {
    const repo = await this.repositories.findByProject(projectId);
    if (!repo) return false;
    const commit = await this.backend.resolve(repo.backendRef, sha);
    if (!commit) return false;
    const baseSha = await this.backend.resolve(
      repo.backendRef,
      `refs/heads/${repo.defaultBranch}`,
    );
    if (!baseSha) return true;
    if (commit === baseSha) return false;
    const merged = await this.backend.isAncestor(
      repo.backendRef,
      commit,
      baseSha,
    );
    return merged.kind === "ok" && !merged.value;
  }
}
