import {
  ProjectCapabilityHooks,
  ProjectLimits,
  ProjectSecurityService,
} from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $inject, Alepha, type Infer } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import {
  type CodeRepository,
  codeRepositories,
} from "../entities/codeRepositories.ts";
import type { gitRepositorySchema } from "../schemas/gitRepositorySchema.ts";
import { gitRepositorySlugSchema } from "../schemas/gitRepositorySlugSchema.ts";
import { CodeBlameService } from "./CodeBlameService.ts";
import { CodeCommitIndex } from "./CodeCommitIndex.ts";

/**
 * Manages Lore-hosted git repositories: database rows and their underlying
 * bare repositories on disk (#E162, #E219).
 *
 * Named `GitRepositoryService` to avoid colliding with `@lore/core`'s
 * `CodeRepositoryService` (which manages external forge connections).
 */
export class GitRepositoryService {
  protected readonly alepha = $inject(Alepha);
  protected readonly backend = $inject(GitBackend);
  protected readonly limits = $inject(ProjectLimits);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly index = $inject(CodeCommitIndex);
  protected readonly blames = $inject(CodeBlameService);
  protected readonly repositories = $repository(codeRepositories);
  protected readonly projects = $repository(projects);

  constructor() {
    // Auto-create a default repository when `build` is enabled on a project
    // with zero repositories, idempotently (#Q5629).
    $inject(ProjectCapabilityHooks).register({
      key: "build",
      name: "build.default-repo",
      enabled: async ({ projectId, userId }) => {
        await this.ensureDefault(projectId, userId);
      },
    });
  }

  /**
   * Ensure `projectId` has a default Lore Git repository when `build` is
   * turned on (#Q5629): creates one with `slug = project.slug` and
   * `defaultBranch = "main"` when the project holds zero repositories, and
   * no-ops when any repository already exists.
   */
  public async ensureDefault(
    projectId: number,
    userId?: string,
  ): Promise<CodeRepository | undefined> {
    const count = await this.repositories.count({
      projectId: { eq: projectId },
    });
    if (count > 0) {
      return undefined;
    }
    const project = await this.projects.findById(projectId);
    const rawSlug = project?.slug?.trim() ?? "";
    if (!rawSlug) {
      return undefined;
    }
    const normalized = gitRepositorySlugSchema.safeParse(rawSlug).success
      ? rawSlug
      : rawSlug
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 64)
          .replace(/-+$/, "");
    const slug = gitRepositorySlugSchema.safeParse(normalized).success
      ? normalized
      : "main";
    try {
      return await this.create({
        projectId,
        slug,
        defaultBranch: "main",
        ...(userId ? { createdBy: userId } : {}),
      });
    } catch (error) {
      if (error instanceof ConflictError) {
        return this.find(projectId, slug);
      }
      throw error;
    }
  }

  /**
   * Ensure the `build` capability is enabled on `projectId` for read routes
   * (404 when off).
   */
  public async assertBuildEnabled(projectId: number): Promise<void> {
    const enabled = await this.projectSecurity.hasCapabilityOrRefresh(
      projectId,
      "build",
    );
    if (!enabled) {
      throw new NotFoundError("Build is not enabled for this project.");
    }
  }

  /**
   * All hosted repositories of `projectId`, ordered by slug.
   */
  public async list(projectId: number): Promise<CodeRepository[]> {
    return this.repositories.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: "slug",
    });
  }

  /**
   * One repository by project and slug, or undefined.
   */
  public async find(
    projectId: number,
    slug: string,
  ): Promise<CodeRepository | undefined> {
    return (
      (await this.repositories.findOne({
        where: { projectId: { eq: projectId }, slug: { eq: slug } },
      })) ?? undefined
    );
  }

  /**
   * One repository by primary key, or undefined.
   */
  public async findById(id: number): Promise<CodeRepository | undefined> {
    return (await this.repositories.findById(id)) ?? undefined;
  }

  /**
   * Create an empty repository: row first, then bare repo on disk, rolling
   * back the row if backend creation fails.
   */
  public async create(input: {
    projectId: number;
    slug: string;
    defaultBranch?: string;
    createdBy?: string;
  }): Promise<CodeRepository> {
    if (await this.find(input.projectId, input.slug)) {
      throw new ConflictError(
        `This project already has a repository named "${input.slug}".`,
      );
    }
    const max = await this.limits.maxRepositoriesPerProject();
    const count = await this.repositories.count({
      projectId: { eq: input.projectId },
    });
    if (count >= max) {
      throw new BadRequestError(`A project holds at most ${max} repositories.`);
    }
    const defaultBranch = input.defaultBranch ?? "main";
    const backendRef = this.backend.refFor();
    const row = await this.repositories.create({
      projectId: input.projectId,
      slug: input.slug,
      defaultBranch,
      backendRef,
      createdBy: input.createdBy,
    });
    try {
      await this.backend.create(backendRef, { defaultBranch });
    } catch (error) {
      await this.repositories.deleteById(row.id);
      throw error;
    }
    return row;
  }

  /**
   * Delete a repository: backend first, then row, so a backend failure never
   * leaves an unreferenced bare directory behind.
   */
  public async delete(projectId: number, slug: string): Promise<void> {
    const row = await this.find(projectId, slug);
    if (!row) {
      throw new NotFoundError(`No repository named "${slug}".`);
    }
    await this.backend.delete(row.backendRef);
    await this.blames.deleteFor(row.id);
    await this.index.deleteFor(row.id);
    await this.repositories.deleteById(row.id);
  }

  /**
   * Delete every repository of a project (called by `BuildProjectDeletion`).
   */
  public async deleteAll(projectId: number): Promise<number> {
    const rows = await this.list(projectId);
    for (const row of rows) {
      await this.backend.delete(row.backendRef);
      await this.blames.deleteFor(row.id);
      await this.index.deleteFor(row.id);
      await this.repositories.deleteById(row.id);
    }
    return rows.length;
  }

  /**
   * Clone URL: `/<project>/<slug>.git`, or `/<project>.git` when the
   * repository slug matches the project slug.
   */
  public cloneUrl(projectSlug: string, slug: string, base: string): string {
    const root = base.replace(/\/+$/, "");
    return slug === projectSlug
      ? `${root}/${projectSlug}.git`
      : `${root}/${projectSlug}/${slug}.git`;
  }

  /**
   * Serialize a database row into the API resource shape.
   */
  public async toResource(
    row: CodeRepository,
    base: string,
    projectSlug?: string,
  ): Promise<Infer<typeof gitRepositorySchema>> {
    const slug =
      projectSlug ??
      (await this.projects.findById(row.projectId))?.slug ??
      String(row.projectId);
    return {
      id: row.id,
      projectId: row.projectId,
      slug: row.slug,
      defaultBranch: row.defaultBranch,
      cloneUrl: this.cloneUrl(slug, row.slug, base),
      backend: this.backend.kind,
      createdAt: row.createdAt,
    };
  }

  /**
   * Resolve the project slug once for batched {@link toResource} calls.
   */
  public async projectSlugOf(projectId: number): Promise<string> {
    const project = await this.projects.findById(projectId);
    return project?.slug ?? String(projectId);
  }

  /**
   * Base origin for clone URLs: `PUBLIC_URL` when set, else the request's
   * origin.
   */
  public baseUrl(requestUrl?: URL): string {
    const configured = String(this.alepha.env.PUBLIC_URL ?? "");
    if (configured) return configured;
    return requestUrl?.origin ?? "";
  }
}
