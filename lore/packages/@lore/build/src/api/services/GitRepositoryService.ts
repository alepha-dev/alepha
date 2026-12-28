import { ProjectCapabilityHooks, ProjectSecurityService } from "@lore/core/api";
import { projects } from "@lore/core/schemas";
import { $inject, Alepha, type Infer } from "alepha";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider } from "alepha/orm";
import { ConflictError, NotFoundError } from "alepha/server";

import { GitBackend } from "../backends/GitBackend.ts";
import {
  type CodeRepository,
  codeRepositories,
} from "../entities/codeRepositories.ts";
import { CodeBackupJobs } from "../jobs/CodeBackupJobs.ts";
import type { gitRepositorySchema } from "../schemas/gitRepositorySchema.ts";
import { gitRepositorySlugSchema } from "../schemas/gitRepositorySlugSchema.ts";
import { CodeBlameService } from "./CodeBlameService.ts";
import { CodeCommitIndex } from "./CodeCommitIndex.ts";

/**
 * Manages each project's single Lore-hosted git repository: database row and
 * underlying bare repository on disk (#E162, #E219, #Q5694).
 *
 * Named `GitRepositoryService` to avoid colliding with `@lore/core`'s
 * `CodeRepositoryService` (which manages external forge connections).
 */
export class GitRepositoryService {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly backend = $inject(GitBackend);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly index = $inject(CodeCommitIndex);
  protected readonly blames = $inject(CodeBlameService);
  protected readonly backups = $inject(CodeBackupJobs);
  protected readonly repositories = $repository(codeRepositories);
  protected readonly projects = $repository(projects);

  constructor() {
    // Auto-create the project's single repository when `build` is enabled,
    // idempotently (#Q5629, #Q5694).
    $inject(ProjectCapabilityHooks).register({
      key: "build",
      name: "build.default-repo",
      enabled: async ({ projectId, userId }) => {
        await this.ensureDefault(projectId, userId);
      },
    });
  }

  /**
   * Ensure `projectId` has its single Lore Git repository when `build` is
   * turned on (#Q5629, #Q5694): creates one with `slug = project.slug` and
   * `defaultBranch = "main"` when none exists, and no-ops when one already
   * exists.
   */
  public async ensureDefault(
    projectId: number,
    userId?: string,
  ): Promise<CodeRepository | undefined> {
    const existing = await this.findByProject(projectId);
    if (existing) {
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
        return this.findByProject(projectId);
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
   * The project's single hosted repository, or undefined.
   */
  public async findByProject(
    projectId: number,
  ): Promise<CodeRepository | undefined> {
    return (
      (await this.repositories.findOne({
        where: { projectId: { eq: projectId } },
      })) ?? undefined
    );
  }

  /**
   * The project's single hosted repository, or 404.
   */
  public async requireByProject(projectId: number): Promise<CodeRepository> {
    const row = await this.findByProject(projectId);
    if (!row) {
      throw new NotFoundError("This project has no Lore Git repository.");
    }
    return row;
  }

  /**
   * One repository by primary key, or undefined.
   */
  public async findById(id: number): Promise<CodeRepository | undefined> {
    return (await this.repositories.findById(id)) ?? undefined;
  }

  /**
   * Create the project's single empty repository: row first, then bare repo on
   * disk, rolling back the row if backend creation fails.
   */
  public async create(input: {
    projectId: number;
    slug: string;
    defaultBranch?: string;
    createdBy?: string;
  }): Promise<CodeRepository> {
    if (await this.findByProject(input.projectId)) {
      throw new ConflictError("This project already has a git repository.");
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
   * Delete every repository of a project (called by `BuildProjectDeletion`).
   * Its recent bundles go with it, its daily ones stay until they expire.
   */
  public async deleteAll(projectId: number): Promise<number> {
    const rows = await this.database.transactional(async () => {
      const found = await this.repositories.findMany({
        where: { projectId: { eq: projectId } },
      });
      for (const row of found) {
        await this.blames.deleteFor(row.id);
        await this.index.deleteFor(row.id);
        await this.repositories.deleteById(row.id);
      }
      if (found.length > 0) {
        await this.database.afterCommit(async () => {
          for (const row of found) {
            await this.backups
              .expireDailyLater(row.backendRef)
              .catch((error) => {
                this.log.warn("Could not schedule the end of daily bundles", {
                  backendRef: row.backendRef,
                  error: error instanceof Error ? error.message : String(error),
                });
              });
            await this.backend.delete(row.backendRef).catch((error) => {
              this.log.warn(
                "Could not delete git repository storage after commit",
                {
                  repositoryId: row.id,
                  backendRef: row.backendRef,
                  error: error instanceof Error ? error.message : String(error),
                },
              );
            });
          }
        });
      }
      return found;
    });
    return rows.length;
  }

  /**
   * Clone URL: `/<project>.git` (#Q5694).
   */
  public cloneUrl(projectSlug: string, base: string): string {
    const root = base.replace(/\/+$/, "");
    return `${root}/${projectSlug}.git`;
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
      cloneUrl: this.cloneUrl(slug, base),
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
