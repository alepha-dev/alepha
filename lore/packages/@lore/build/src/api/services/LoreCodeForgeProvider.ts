import {
  type CodeForgeCompareResult,
  type CodeForgeGitToken,
  type CodeForgeMergeResult,
  type CodeForgeProvider,
  type CodeForgePullRequest,
  type CodeForgeRepository,
  CodeForgeRegistry,
  ProjectSecurityService,
} from "@lore/core/api";
import { type ProjectRepository, projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import type { CodeMergeStrategy } from "../schemas/codeMergeStrategySchema.ts";
import type { CodePullRequestState } from "../schemas/codePullRequestStateSchema.ts";
import type { CodePullRequestSummary } from "../schemas/codePullRequestSummarySchema.ts";
import { CiPipelineService } from "./CiPipelineService.ts";
import { CodePullRequestService } from "./CodePullRequestService.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";
import { LoreGitTokenService } from "./LoreGitTokenService.ts";

/**
 * Registers Lore-hosted git repositories in `@lore/core`'s
 * {@link CodeForgeRegistry} (#Q5378, #E219).
 *
 * Uses `requiresAccount: false` so projects connect their own Lore Git
 * repositories without creating a fake external `Account`, and mints
 * short-lived HMAC-signed `lgt_` git-only tokens for Bay agent jobs.
 */
export class LoreCodeForgeProvider implements CodeForgeProvider {
  public readonly id = "lore" as const;
  public readonly label = "Lore";
  public readonly requiresAccount = false;
  public readonly supportsLanding = true;

  protected readonly forges = $inject(CodeForgeRegistry);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly gitTokens = $inject(LoreGitTokenService);
  protected readonly pullRequests = $inject(CodePullRequestService);
  protected readonly ciPipelines = $inject(CiPipelineService);
  protected readonly backend = $inject(GitBackend);
  protected readonly projects = $repository(projects);

  constructor() {
    this.forges.register(this);
  }

  public async hasCiPipelines(row: ProjectRepository): Promise<boolean> {
    const repo = await this.repositories.findById(row.repositoryId);
    if (!repo || repo.projectId !== row.projectId) return false;
    return this.ciPipelines.hasEnabledPullRequestPipeline(repo.id);
  }

  public async listRepositories(): Promise<CodeForgeRepository[]> {
    throw new BadRequestError(
      "Lore Git repositories belong to the project and require no external code account.",
    );
  }

  public async getRepository(): Promise<CodeForgeRepository> {
    throw new BadRequestError(
      "Lore Git repositories belong to the project and require no external code account.",
    );
  }

  public async listProjectRepositories(
    projectId: number,
    options: { search?: string; limit?: number; baseUrl?: string } = {},
  ): Promise<CodeForgeRepository[]> {
    const buildEnabled = await this.projectSecurity.hasCapabilityOrRefresh(
      projectId,
      "build",
    );
    if (!buildEnabled) {
      return [];
    }
    const row = await this.repositories.findByProject(projectId);
    if (!row) {
      return [];
    }
    const project = await this.projects.findById(projectId);
    const projectSlug = project?.slug ?? String(projectId);
    const origin = this.originOf(options.baseUrl);
    const needle = options.search?.trim().toLowerCase();
    if (
      needle &&
      !`${projectSlug}/${row.slug}`.toLowerCase().includes(needle) &&
      !projectSlug.toLowerCase().includes(needle)
    ) {
      return [];
    }
    if (options.limit !== undefined && options.limit <= 0) {
      return [];
    }
    return [
      {
        id: row.id,
        owner: projectSlug,
        name: row.slug,
        fullPath: `${projectSlug}/${row.slug}`,
        defaultBranch: row.defaultBranch,
        private: true,
        push: true,
        webUrl: `${origin}/${projectSlug}/code`,
      },
    ];
  }

  public async getProjectRepository(
    projectId: number,
    ref: { id?: number; fullPath?: string },
    options: { baseUrl?: string } = {},
  ): Promise<CodeForgeRepository> {
    await this.repositories.assertBuildEnabled(projectId);
    const project = await this.projects.findById(projectId);
    const projectSlug = project?.slug ?? String(projectId);
    const row = await this.repositories.findByProject(projectId);
    if (!row) {
      throw new NotFoundError(
        `No Lore git repository found for project ${projectSlug}`,
      );
    }
    if (ref.id !== undefined && ref.id !== row.id) {
      throw new NotFoundError(
        `No Lore git repository found for ${String(ref.id)}`,
      );
    }
    if (ref.fullPath) {
      const normalized = ref.fullPath.trim().replace(/\.git$/i, "");
      const matches =
        normalized === projectSlug ||
        normalized === row.slug ||
        normalized === `${projectSlug}/${row.slug}`;
      if (!matches) {
        throw new NotFoundError(
          `No Lore git repository found for ${ref.fullPath}`,
        );
      }
    }
    const origin = this.originOf(options.baseUrl);
    return {
      id: row.id,
      owner: projectSlug,
      name: row.slug,
      fullPath: `${projectSlug}/${row.slug}`,
      defaultBranch: row.defaultBranch,
      private: true,
      push: true,
      webUrl: `${origin}/${projectSlug}/code`,
    };
  }

  public async mintGitToken(input: {
    row: {
      projectId: number;
      repositoryId: number;
      baseUrl: string;
    };
    write: boolean;
    job?: { id: string; userId?: string };
  }): Promise<CodeForgeGitToken> {
    if (!input.job?.id) {
      throw new BadRequestError(
        "Minting a Lore git job token requires a job id.",
      );
    }
    const repo = await this.repositories.findById(input.row.repositoryId);
    if (!repo || repo.projectId !== input.row.projectId) {
      throw new NotFoundError(
        "Connected Lore git repository no longer exists.",
      );
    }
    const { token, expiresAt } = this.gitTokens.mint({
      repoId: repo.id,
      projectId: input.row.projectId,
      write: input.write,
      jobId: input.job.id,
      userId: input.job.userId,
    });
    const parsed = new URL(input.row.baseUrl);
    return {
      provider: "lore",
      host: parsed.host,
      username: "lore-job",
      token,
      expiresAt,
      botName: "Lore",
      botEmail: `lore@noreply.${parsed.hostname}`,
      cliEnv: {},
    };
  }

  public async listPullRequests(
    row: ProjectRepository,
    options: { state?: "open" | "closed" | "all"; limit?: number } = {},
  ): Promise<CodeForgePullRequest[]> {
    const repo = await this.findRepo(row);
    if (!repo) return [];
    const state = options.state ?? "open";
    const states: CodePullRequestState[] | undefined =
      state === "open"
        ? ["open", "draft"]
        : state === "closed"
          ? ["closed", "merged"]
          : undefined;
    const { pullRequests } = await this.pullRequests.list(repo, {
      ...(states ? { states } : {}),
      limit: options.limit ?? 200,
      baseUrl: row.baseUrl,
    });
    return pullRequests.map((pr) => this.toForgePullRequest(pr));
  }

  public async getPullRequest(
    row: ProjectRepository,
    number: number,
  ): Promise<CodeForgePullRequest | undefined> {
    const repo = await this.findRepo(row);
    if (!repo) return undefined;
    const prRow = await this.pullRequests.findByNumber(repo.id, number);
    if (!prRow) return undefined;
    let mergeableState = prRow.mergeableState;
    if (prRow.state === "open" || prRow.state === "draft") {
      const baseSha = await this.backend.resolve(
        repo.backendRef,
        `refs/heads/${prRow.baseRef}`,
      );
      if (baseSha && GitBackend.isSha(prRow.headSha)) {
        mergeableState = await this.pullRequests.computeMergeableState(
          repo.backendRef,
          baseSha,
          prRow.headSha,
        );
      }
    }
    const detail = await this.pullRequests.get(repo, number, {
      baseUrl: row.baseUrl,
    });
    return this.toForgePullRequest(detail, mergeableState);
  }

  public async compareCommits(
    row: ProjectRepository,
    base: string,
    head: string,
  ): Promise<CodeForgeCompareResult> {
    const repo = await this.requireRepo(row);
    const [baseSha, headSha] = await Promise.all([
      this.backend.resolve(repo.backendRef, base),
      this.backend.resolve(repo.backendRef, head),
    ]);
    if (!baseSha || !headSha) {
      throw new NotFoundError(
        `Cannot compare "${base}" and "${head}" in Lore repository "${repo.slug}".`,
      );
    }
    const [counts, mb, baseCommit, headCommit] = await Promise.all([
      this.backend.revListCount(repo.backendRef, baseSha, headSha),
      this.backend.mergeBase(repo.backendRef, baseSha, headSha),
      this.backend.commit(repo.backendRef, baseSha),
      this.backend.commit(repo.backendRef, headSha),
    ]);
    const mergeBaseSha = mb.kind === "ok" ? mb.sha : undefined;
    const mergeBaseCommit = mergeBaseSha
      ? await this.backend.commit(repo.backendRef, mergeBaseSha)
      : undefined;
    return {
      aheadBy: counts.aheadBy,
      behindBy: counts.behindBy,
      ...(baseCommit?.treeSha ? { baseTreeSha: baseCommit.treeSha } : {}),
      ...(headCommit?.treeSha ? { headTreeSha: headCommit.treeSha } : {}),
      ...(mergeBaseCommit?.treeSha
        ? { mergeBaseTreeSha: mergeBaseCommit.treeSha }
        : {}),
    };
  }

  public async mergePullRequest(
    row: ProjectRepository,
    number: number,
    options: { sha: string; method?: "rebase" | "squash" | "merge" },
  ): Promise<CodeForgeMergeResult> {
    const repo = await this.requireRepo(row);
    const strategy: CodeMergeStrategy =
      options.method === "squash" ? "squash" : "ff";
    try {
      const result = await this.pullRequests.merge(
        repo,
        number,
        undefined,
        {
          strategy,
          expectedHeadSha: options.sha,
          deleteBranch: false,
        },
        { allowSystem: true, baseUrl: row.baseUrl },
      );
      return {
        status: "merged",
        sha: result.mergeCommitSha,
      };
    } catch (error) {
      if (error instanceof ConflictError || error instanceof BadRequestError) {
        return { status: "refused", reason: error.message };
      }
      throw error;
    }
  }

  public async commentOnPullRequest(
    row: ProjectRepository,
    number: number,
    body: string,
  ): Promise<void> {
    const repo = await this.requireRepo(row);
    await this.pullRequests.createComment(repo, number, undefined, { body });
  }

  public async closePullRequest(
    row: ProjectRepository,
    number: number,
  ): Promise<void> {
    const repo = await this.requireRepo(row);
    await this.pullRequests.close(repo, number, undefined, false, {
      baseUrl: row.baseUrl,
    });
  }

  public async deleteBranch(
    row: ProjectRepository,
    branch: string,
  ): Promise<void> {
    const repo = await this.requireRepo(row);
    const clean = branch.trim().replace(/^refs\/heads\//, "");
    if (!clean || clean === repo.defaultBranch) {
      throw new BadRequestError(
        `Cannot delete default or invalid branch "${branch}".`,
      );
    }
    const sha = await this.backend.resolve(
      repo.backendRef,
      `refs/heads/${clean}`,
    );
    if (!sha) return;
    await this.backend.deleteRef(repo.backendRef, `refs/heads/${clean}`, sha);
    await this.pullRequests.onBranchDeleted(repo, clean, undefined);
  }

  public pullRequestRef(number: number): string {
    return `pull/${number}/head`;
  }

  public async verifyWebhook(): Promise<boolean> {
    return false;
  }

  protected async findRepo(
    row: ProjectRepository,
  ): Promise<CodeRepository | undefined> {
    const repo = await this.repositories.findById(row.repositoryId);
    if (!repo || repo.projectId !== row.projectId) return undefined;
    return repo;
  }

  protected async requireRepo(row: ProjectRepository): Promise<CodeRepository> {
    const repo = await this.findRepo(row);
    if (!repo) {
      throw new NotFoundError(
        "Connected Lore git repository no longer exists.",
      );
    }
    return repo;
  }

  protected toForgePullRequest(
    pr: CodePullRequestSummary & { body?: string },
    mergeableState?: string,
  ): CodeForgePullRequest {
    const authorLogin = pr.author?.username || pr.author?.name;
    const mergeable = mergeableState ?? pr.mergeableState;
    return {
      externalId: pr.number,
      number: pr.number,
      title: pr.title,
      url: pr.url,
      state: pr.state,
      headRef: pr.headRef,
      headSha: pr.headSha,
      baseRef: pr.baseRef,
      checks: pr.checks,
      review: pr.review,
      ...(authorLogin ? { authorLogin } : {}),
      ...(mergeable ? { mergeableState: mergeable } : {}),
      ...(pr.updatedAt ? { updatedAt: pr.updatedAt } : {}),
      ...(pr.mergedAt ? { mergedAt: pr.mergedAt } : {}),
      ...(pr.closedAt ? { closedAt: pr.closedAt } : {}),
      ...(pr.body ? { body: pr.body } : {}),
    };
  }

  protected originOf(baseUrl?: string): string {
    const raw = (baseUrl || this.repositories.baseUrl()).replace(/\/+$/, "");
    return raw || "http://localhost";
  }
}
