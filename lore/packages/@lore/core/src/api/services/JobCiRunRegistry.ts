import { $inject, AlephaError } from "alepha";
import { $logger } from "alepha/logger";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError } from "alepha/server";

import type { JobCiProvider, JobCiRun } from "../schemas/jobCiRunSchema.ts";
import { ProjectPermissions } from "../security/ProjectPermissions.ts";

/**
 * Which runs to read: those the given agent jobs started, or without them
 * every one a job started that has not ended.
 */
export interface JobCiRunQuery {
  jobIds?: string[];
}

/**
 * One step's log: a step of a job by its place, and a task of that step by
 * its own.
 */
export interface JobCiStepLogQuery {
  ciJobId: string;
  step: number;
  task?: number;
}

/**
 * A CI an agent job starts runs on.
 */
export interface JobCiRunSource {
  ci: JobCiProvider;
  /**
   * What its runs ask of a reader: without it they are left out.
   */
  requires: string;
  list(projectId: number, query: JobCiRunQuery): Promise<JobCiRun[]>;
  /**
   * Absent on a CI whose log Lore does not hold.
   */
  stepLog?(projectId: number, query: JobCiStepLogQuery): Promise<string[]>;
}

/**
 * The CI runs agent jobs start (#E266): Lore CI is Build's and GitHub Actions
 * Ship's, and a session shows both, so each registers its source here.
 */
export class JobCiRunRegistry {
  protected readonly log = $logger();
  protected readonly permissions = $inject(ProjectPermissions);
  protected readonly sources = new Map<JobCiProvider, JobCiRunSource>();

  public register(source: JobCiRunSource): void {
    if (this.sources.has(source.ci)) {
      throw new AlephaError(`CI source '${source.ci}' is registered twice`);
    }
    this.sources.set(source.ci, source);
  }

  /**
   * The runs a reader may see, oldest first. A source that fails is left
   * out: the session it is drawn in is not about it.
   */
  public async list(
    projectId: number,
    query: JobCiRunQuery,
    user: UserAccountToken,
  ): Promise<JobCiRun[]> {
    const read = await Promise.all(
      [...this.sources.values()].map(async (source) => {
        if (!(await this.permissions.can(projectId, user, source.requires))) {
          return [];
        }
        try {
          return await source.list(projectId, query);
        } catch (error) {
          this.log.warn("The CI runs of a project's jobs could not be read", {
            ci: source.ci,
            projectId,
            error,
          });
          return [];
        }
      }),
    );
    return read
      .flat()
      .sort((a, b) => a.requestedAt.localeCompare(b.requestedAt));
  }

  public async stepLog(
    projectId: number,
    ci: JobCiProvider,
    query: JobCiStepLogQuery,
    user: UserAccountToken,
  ): Promise<string[]> {
    const source = this.sources.get(ci);
    if (
      !source?.stepLog ||
      !(await this.permissions.can(projectId, user, source.requires))
    ) {
      throw new NotFoundError("No such log");
    }
    return source.stepLog(projectId, query);
  }
}
