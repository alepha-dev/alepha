import { projectCapabilities, projects } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import {
  type CodeRepository,
  codeRepositories,
} from "../entities/codeRepositories.ts";
import { CodeDependencyService } from "../services/CodeDependencyService.ts";
import { NpmPackageService } from "../services/NpmPackageService.ts";
import { VendoredSourceService } from "../services/VendoredSourceService.ts";

/**
 * When a repository's dependencies are checked against npm (#E270).
 *
 * - **`code.dependencies`** (one repository), pushed under the key
 *   `code.dependencies:<repositoryId>` by a push to the default branch, by
 *   the first page that finds no snapshot of the branch's tip, and by "Check
 *   now".
 *   ⚠️ A push on a key already in flight is dropped, so the check says at its
 *   end whether something moved while it ran, and runs again.
 * - **`code.dependencies-sweep`** (nightly, an hour after the backups):
 *   checks every repository of a project in use, one after another in its own
 *   run. A job each would hold every slot the process has for its other jobs
 *   while they wait for npm.
 */
export class CodeDependencyJobs {
  public static readonly RETRIES = 2;
  public static readonly SWEEP_MAX = 10_000;

  protected readonly log = $logger();
  protected readonly dependencies = $inject(CodeDependencyService);
  protected readonly npm = $inject(NpmPackageService);
  protected readonly vendored = $inject(VendoredSourceService);
  protected readonly repositories = $repository(codeRepositories);
  protected readonly projects = $repository(projects);
  protected readonly capabilities = $repository(projectCapabilities);

  public readonly checkRepository = $job({
    name: "code.dependencies",
    description:
      "Compares a repository's dependencies with what npm has published.",
    schema: z.object({ repositoryId: z.integer() }),
    // It waits for the check before it to have asked npm.
    timeout: [30, "minutes"],
    retry: { retries: CodeDependencyJobs.RETRIES },
    handler: async ({ payload, attempt, reschedule }) => {
      const repository = await this.repositories.findById(payload.repositoryId);
      if (!repository) return;
      try {
        if (await this.dependencies.check(repository)) {
          reschedule({ delay: [1, "second"] });
        }
      } catch (error) {
        if (attempt > CodeDependencyJobs.RETRIES) {
          await this.dependencies.giveUp(repository);
        }
        throw error;
      }
    },
  });

  public readonly sweep = $job({
    name: "code.dependencies-sweep",
    description:
      "Nightly check of every repository's dependencies against npm.",
    cron: "0 4 * * *",
    timeout: [3, "hours"],
    rules: {
      "db.repeated-query": {
        limit: CodeDependencyJobs.SWEEP_MAX * 6,
        reason:
          "Each repository is a check of its own, with its snapshot and its packages read and written: together they would hold every repository's packages in memory, and one that fails would fail the others",
      },
    },
    handler: async ({ signal }) => {
      await this.npm.deleteUnused();
      await this.vendored.deleteUnused();
      const repositories = await this.inUse();
      // All at once, so that one this run does not reach is still owed.
      await this.dependencies.requestAll(repositories.map((it) => it.id));
      let failed = 0;
      for (const repository of repositories) {
        if (signal.aborted) return;
        try {
          if (await this.dependencies.check(repository)) {
            await this.start(repository.id);
          }
        } catch (error) {
          failed += 1;
          this.log.warn("A repository's dependencies could not be checked", {
            repository: repository.id,
            error: error instanceof Error ? error.message : String(error),
          });
          await this.retry(repository.id);
        }
      }
      this.log.info(
        `Checked the dependencies of ${repositories.length - failed} repositories`,
      );
    },
  });

  /**
   * Queue the check of one repository, unless one is in flight already.
   */
  public async start(repositoryId: number): Promise<void> {
    await this.checkRepository.push(
      { repositoryId },
      { key: `code.dependencies:${repositoryId}` },
    );
  }

  /**
   * Leaves a repository the night failed on to its own job, which tries again
   * and gives up properly.
   */
  protected async retry(repositoryId: number): Promise<void> {
    try {
      await this.start(repositoryId);
    } catch (error) {
      this.log.warn("A dependency check could not be queued", {
        repository: repositoryId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * The repositories of the projects with Build on that are not archived:
   * the row of a project that turned Build off stays, and its package names
   * are not to leave for a feature nobody uses.
   */
  protected async inUse(): Promise<CodeRepository[]> {
    const rows = await this.repositories.findMany({
      limit: CodeDependencyJobs.SWEEP_MAX,
    });
    if (rows.length === 0) return [];
    const projectIds = rows.map((it) => it.projectId);
    const [open, building] = await Promise.all([
      this.projects.findMany({
        columns: ["id"],
        where: { id: { inArray: projectIds }, archivedAt: { isNull: true } },
        limit: CodeDependencyJobs.SWEEP_MAX,
      }),
      this.capabilities.findMany({
        columns: ["projectId"],
        where: { projectId: { inArray: projectIds }, key: { eq: "build" } },
        limit: CodeDependencyJobs.SWEEP_MAX,
      }),
    ]);
    const kept = new Set(building.map((it) => it.projectId));
    const live = new Set(open.map((it) => it.id));
    return rows.filter(
      (it) => kept.has(it.projectId) && live.has(it.projectId),
    );
  }
}
