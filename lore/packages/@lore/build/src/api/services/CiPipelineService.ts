import {
  auditActor,
  auditScope,
  JobKeyService,
  ProjectSecurityService,
} from "@lore/core/api";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import {
  type CodeCiPipelineRow,
  codeCiPipelines,
} from "../entities/codeCiPipelines.ts";
import {
  type CodeRepository,
  codeRepositories,
} from "../entities/codeRepositories.ts";
import type { CiPipelineCreate } from "../schemas/ciPipelineCreateSchema.ts";
import type { CiPipelinePreset } from "../schemas/ciPipelinePresetSchema.ts";
import type { CiPipeline } from "../schemas/ciPipelineSchema.ts";
import type { CiPipelineUpdate } from "../schemas/ciPipelineUpdateSchema.ts";
import { BuildAudits } from "./BuildAudits.ts";
import { CiPipelineValidator } from "./CiPipelineValidator.ts";
import { GitRepositoryService } from "./GitRepositoryService.ts";

/**
 * CRUD and starter presets for DB-defined Lore CI pipelines
 * (`code_ci_pipelines`, #E231, #Q5506). Mutations are refused under
 * `ak_lorejob_*` job keys so agents and PR branches can never tamper with
 * pipeline definitions.
 */
export class CiPipelineService {
  protected readonly pipelines = $repository(codeCiPipelines);
  protected readonly repositories = $repository(codeRepositories);
  protected readonly validator = $inject(CiPipelineValidator);
  protected readonly audits = $inject(BuildAudits);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly gitRepos = $inject(GitRepositoryService);

  public static readonly PRESETS: CiPipelinePreset[] = [
    {
      id: "alepha-verify",
      label: "Alepha verify",
      description:
        "Install dependencies and run alepha verify on every pull request and push to main.",
      slug: "verify",
      name: "Verify",
      triggers: {
        pull_request: { branches: ["main"] },
        push: { branches: ["main"] },
        dispatch: {},
      },
      jobs: {
        verify: {
          name: "Verify",
          cache: ["node_modules", ".yarn/cache"],
          steps: [
            { name: "Install", run: "yarn install --immutable" },
            { name: "Verify", run: "yarn verify" },
          ],
          timeoutMinutes: 30,
        },
      },
    },
    {
      id: "node-test",
      label: "Node test & build",
      description:
        "Install dependencies, run tests, and build on pull requests.",
      slug: "ci",
      name: "CI",
      triggers: {
        pull_request: { branches: ["main"] },
        push: { branches: ["main"] },
        dispatch: {},
      },
      jobs: {
        test: {
          name: "Test",
          cache: ["node_modules"],
          steps: [
            { name: "Install", run: "npm ci" },
            { name: "Test", run: "npm test" },
            { name: "Build", run: "npm run build" },
          ],
          timeoutMinutes: 20,
        },
      },
    },
  ];

  public presets(): CiPipelinePreset[] {
    return CiPipelineService.PRESETS;
  }

  public async list(projectId: number): Promise<CiPipeline[]> {
    const repo = await this.requireRepo(projectId);
    const rows = await this.pipelines.findMany({
      where: {
        projectId: { eq: projectId },
        repositoryId: { eq: repo.id },
      },
      orderBy: [{ column: "slug", direction: "asc" }],
    });
    return rows.map((row) => this.toResource(row));
  }

  public async listEnabledForRepository(
    repositoryId: number,
  ): Promise<CodeCiPipelineRow[]> {
    return this.pipelines.findMany({
      where: {
        repositoryId: { eq: repositoryId },
        enabled: { eq: true },
      },
      orderBy: [{ column: "slug", direction: "asc" }],
    });
  }

  public async hasEnabledPullRequestPipeline(
    repositoryId: number,
  ): Promise<boolean> {
    const enabled = await this.listEnabledForRepository(repositoryId);
    return enabled.some((row) => Boolean(row.triggers.pull_request));
  }

  public async get(
    projectId: number,
    pipelineSlug: string,
  ): Promise<CiPipeline> {
    const repo = await this.requireRepo(projectId);
    const row = await this.pipelines.findOne({
      where: {
        projectId: { eq: projectId },
        repositoryId: { eq: repo.id },
        slug: { eq: pipelineSlug },
      },
    });
    if (!row) {
      throw new NotFoundError(`CI pipeline "${pipelineSlug}" not found`);
    }
    return this.toResource(row);
  }

  public async create(
    projectId: number,
    body: CiPipelineCreate,
    user?: UserAccountToken,
  ): Promise<CiPipeline> {
    await this.refuseJobKey(user);
    const repo = await this.requireRepo(projectId, user);
    this.validator.validatePipeline({
      name: body.name,
      triggers: body.triggers,
      jobs: body.jobs,
    });
    const existing = await this.pipelines.findMany({
      where: {
        projectId: { eq: projectId },
        repositoryId: { eq: repo.id },
      },
      columns: ["id", "slug"],
    });
    if (existing.some((row) => row.slug === body.slug)) {
      throw new ConflictError(`CI pipeline "${body.slug}" already exists`);
    }
    if (existing.length >= CiPipelineValidator.MAX_PIPELINES_PER_REPO) {
      throw new BadRequestError(
        `Project already has the maximum of ${CiPipelineValidator.MAX_PIPELINES_PER_REPO} CI pipelines`,
      );
    }
    const created = await this.pipelines.create({
      projectId,
      repositoryId: repo.id,
      slug: body.slug,
      name: body.name.trim(),
      enabled: body.enabled ?? true,
      triggers: body.triggers,
      jobs: body.jobs,
      ...(user?.id ? { updatedBy: user.id } : {}),
    });
    await this.audits.ci.logSuccess("pipeline-create", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "ci",
      resourceId: created.slug,
      metadata: { pipelineSlug: created.slug },
    });
    return this.toResource(created);
  }

  public async update(
    projectId: number,
    pipelineSlug: string,
    body: CiPipelineUpdate,
    user?: UserAccountToken,
  ): Promise<CiPipeline> {
    await this.refuseJobKey(user);
    const repo = await this.requireRepo(projectId, user);
    const existing = await this.pipelines.findOne({
      where: {
        projectId: { eq: projectId },
        repositoryId: { eq: repo.id },
        slug: { eq: pipelineSlug },
      },
    });
    if (!existing) {
      throw new NotFoundError(`CI pipeline "${pipelineSlug}" not found`);
    }
    const nextName = body.name ?? existing.name;
    const nextTriggers = body.triggers ?? existing.triggers;
    const nextJobs = body.jobs ?? existing.jobs;
    this.validator.validatePipeline({
      name: nextName,
      triggers: nextTriggers,
      jobs: nextJobs,
    });
    const updated = await this.pipelines.updateById(existing.id, {
      name: nextName.trim(),
      ...(body.enabled !== undefined ? { enabled: body.enabled } : {}),
      triggers: nextTriggers,
      jobs: nextJobs,
      ...(user?.id ? { updatedBy: user.id } : {}),
    });
    await this.audits.ci.logSuccess("pipeline-update", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "ci",
      resourceId: existing.slug,
      metadata: {
        pipelineSlug: existing.slug,
        enabled: updated.enabled,
      },
    });
    return this.toResource(updated);
  }

  public async delete(
    projectId: number,
    pipelineSlug: string,
    user?: UserAccountToken,
  ): Promise<void> {
    await this.refuseJobKey(user);
    const repo = await this.requireRepo(projectId, user);
    const existing = await this.pipelines.findOne({
      where: {
        projectId: { eq: projectId },
        repositoryId: { eq: repo.id },
        slug: { eq: pipelineSlug },
      },
    });
    if (!existing) {
      throw new NotFoundError(`CI pipeline "${pipelineSlug}" not found`);
    }
    await this.pipelines.deleteById(existing.id);
    await this.audits.ci.logSuccess("pipeline-delete", {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "ci",
      resourceId: existing.slug,
      metadata: { pipelineSlug: existing.slug },
    });
  }

  protected async requireRepo(
    projectId: number,
    user?: UserAccountToken,
  ): Promise<CodeRepository> {
    let repo: CodeRepository | undefined = await this.repositories.findOne({
      where: { projectId: { eq: projectId } },
    });
    if (!repo) {
      const hasBuild = await this.projectSecurity.hasCapabilityOrRefresh(
        projectId,
        "build",
      );
      const key =
        (user
          ? await this.jobKeys.scopeOf(user).catch(() => undefined)
          : undefined) ?? (await this.jobKeys.current().catch(() => undefined));
      if (hasBuild && !key) {
        repo = await this.gitRepos.ensureDefault(projectId, user?.id);
      }
    }
    if (!repo) {
      throw new NotFoundError("This project has no Lore Git repository.");
    }
    return repo;
  }

  protected async refuseJobKey(user?: UserAccountToken): Promise<void> {
    const key =
      (user
        ? await this.jobKeys.scopeOf(user).catch(() => undefined)
        : undefined) ?? (await this.jobKeys.current().catch(() => undefined));
    if (key) {
      throw new ForbiddenError(
        "CI pipelines cannot be created, updated, or deleted using an agent or chat job key",
      );
    }
  }

  protected toResource(row: CodeCiPipelineRow): CiPipeline {
    return {
      id: row.id,
      projectId: row.projectId,
      repositoryId: row.repositoryId,
      slug: row.slug,
      name: row.name,
      enabled: row.enabled,
      triggers: row.triggers,
      jobs: row.jobs,
      updatedBy: row.updatedBy ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
