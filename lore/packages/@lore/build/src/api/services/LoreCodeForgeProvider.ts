import {
  type CodeForgeCompareResult,
  type CodeForgeGitToken,
  type CodeForgeProvider,
  type CodeForgeRepository,
  CodeForgeRegistry,
  ProjectSecurityService,
} from "@lore/core/api";
import { type ProjectRepository, projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import type { CodeRepository } from "../entities/codeRepositories.ts";
import { CiPipelineService } from "./CiPipelineService.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";
import { LoreGitTokenService } from "./LoreGitTokenService.ts";
import { type LoreProjectConfig, LoreJsonService } from "./LoreJsonService.ts";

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

  protected readonly forges = $inject(CodeForgeRegistry);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly gitTokens = $inject(LoreGitTokenService);
  protected readonly ciPipelines = $inject(CiPipelineService);
  protected readonly backend = $inject(GitBackend);
  protected readonly loreJson = $inject(LoreJsonService);
  protected readonly projects = $repository(projects);

  constructor() {
    this.forges.register(this);
  }

  public async hasCiPipelines(row: ProjectRepository): Promise<boolean> {
    const repo = await this.repositories.findById(row.repositoryId);
    if (!repo || repo.projectId !== row.projectId) return false;
    return this.ciPipelines.hasEnabledPullRequestPipeline(repo.id);
  }

  /**
   * Whether the project's Lore repository holds `sha` on its default branch
   * (#Q5850): Move to Lore refuses until it does.
   */
  public async holdsCommit(projectId: number, sha: string): Promise<boolean> {
    if (!/^[0-9a-f]{40}$/i.test(sha)) return false;
    const repo = await this.repositories.findByProject(projectId);
    if (!repo) return false;
    const tip = await this.backend.resolve(repo.backendRef, repo.defaultBranch);
    if (!tip) return false;
    if (tip === sha) return true;
    const found = await this.backend.resolve(repo.backendRef, sha);
    if (!found) return false;
    const ancestor = await this.backend.isAncestor(repo.backendRef, sha, tip);
    return ancestor.kind === "ok" && ancestor.value;
  }

  /**
   * How the project's code is installed and verified (#Q5851, #Q6183).
   */
  public async projectConfig(
    projectId: number,
    at?: string | string[],
  ): Promise<LoreProjectConfig> {
    return await this.loreJson.forProject(projectId, at);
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

  protected originOf(baseUrl?: string): string {
    const raw = (baseUrl || this.repositories.baseUrl()).replace(/\/+$/, "");
    return raw || "http://localhost";
  }
}
