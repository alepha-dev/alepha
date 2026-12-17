import {
  type CodeForgeGitToken,
  type CodeForgeProvider,
  type CodeForgeRepository,
  CodeForgeRegistry,
  ProjectSecurityService,
} from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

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

  protected readonly forges = $inject(CodeForgeRegistry);
  protected readonly repositories = $inject(GitRepositoryService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly gitTokens = $inject(LoreGitTokenService);
  protected readonly projects = $repository(projects);

  constructor() {
    this.forges.register(this);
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
    const capabilities = await this.projectSecurity.capabilitiesOf(projectId);
    if (!("build" in capabilities)) {
      return [];
    }
    const project = await this.projects.findById(projectId);
    const projectSlug = project?.slug ?? String(projectId);
    const origin = this.originOf(options.baseUrl);
    const rows = await this.repositories.list(projectId);
    const needle = options.search?.trim().toLowerCase();
    const filtered = needle
      ? rows.filter((row) =>
          `${projectSlug}/${row.slug}`.toLowerCase().includes(needle),
        )
      : rows;
    const capped =
      options.limit !== undefined ? filtered.slice(0, options.limit) : filtered;
    return capped.map((row) => ({
      id: row.id,
      owner: projectSlug,
      name: row.slug,
      fullPath: `${projectSlug}/${row.slug}`,
      defaultBranch: row.defaultBranch,
      private: true,
      push: true,
      webUrl: `${origin}/${projectSlug}/code/${row.slug}`,
    }));
  }

  public async getProjectRepository(
    projectId: number,
    ref: { id?: number; fullPath?: string },
    options: { baseUrl?: string } = {},
  ): Promise<CodeForgeRepository> {
    await this.repositories.assertBuildEnabled(projectId);
    const project = await this.projects.findById(projectId);
    const projectSlug = project?.slug ?? String(projectId);
    let row =
      ref.id !== undefined
        ? await this.repositories.findById(ref.id)
        : undefined;
    if (row && row.projectId !== projectId) {
      row = undefined;
    }
    if (!row && ref.fullPath) {
      const normalized = ref.fullPath.trim().replace(/\.git$/i, "");
      const slug = normalized.startsWith(`${projectSlug}/`)
        ? normalized.slice(projectSlug.length + 1)
        : normalized;
      row = await this.repositories.find(projectId, slug);
    }
    if (!row) {
      throw new NotFoundError(
        `No Lore git repository found for ${ref.fullPath ?? String(ref.id ?? "")}`,
      );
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
      webUrl: `${origin}/${projectSlug}/code/${row.slug}`,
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

  public async getPullRequest(): Promise<undefined> {
    return undefined;
  }

  public pullRequestRef(number: number): string {
    return `refs/pulls/${number}/head`;
  }

  public async verifyWebhook(): Promise<boolean> {
    return false;
  }

  protected originOf(baseUrl?: string): string {
    const raw = (baseUrl || this.repositories.baseUrl()).replace(/\/+$/, "");
    return raw || "http://localhost";
  }
}
