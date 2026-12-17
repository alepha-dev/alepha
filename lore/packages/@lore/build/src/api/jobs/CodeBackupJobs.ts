import { $inject, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { GitBackend } from "../backends/GitBackend.ts";
import {
  type CodeRepository,
  codeRepositories,
} from "../entities/codeRepositories.ts";
import { GitBundleStorage } from "../services/GitBundleStorage.ts";

/**
 * Git repository bundle backups to object storage (#Q3946, #Q5377, #E219).
 *
 * Split into two `$job`s (Alepha `$job` is either queue-backed or cron-backed,
 * never both):
 *
 * 1. `code.backup` (queue): backs up a single repository (`git bundle create --all`)
 *    into `FileStorageProvider` container `code-backup-<backendRef>`, keeping
 *    the last {@link GitBundleStorage.KEEP} bundles and skipping when the
 *    refs digest matches the newest bundle. Pushed after accepted pushes with
 *    a 5-minute debounce key (`code.backup:<repoId>`).
 * 2. `code.backup-sweep` (nightly cron, `0 3 * * *`): scans all repositories
 *    and enqueues `code.backup` for every repository whose refs changed since
 *    its latest stored bundle.
 */
export class CodeBackupJobs {
  protected readonly log = $logger();
  protected readonly backend = $inject(GitBackend);
  protected readonly bundles = $inject(GitBundleStorage);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly repositories = $repository(codeRepositories);

  /**
   * Queue job: bundle one repository into object storage if its refs moved.
   */
  public readonly backupRepository = $job({
    name: "code.backup",
    description:
      "Backs up one git repository as a git bundle in object storage.",
    schema: z.object({ repositoryId: z.integer() }),
    timeout: [15, "minutes"],
    retry: { retries: 2 },
    handler: async ({ payload }) => {
      const row = await this.repositories.findById(payload.repositoryId);
      if (!row) return;
      await this.backup(row);
    },
  });

  /**
   * Nightly cron sweep: enqueue `code.backup` for every repository whose refs
   * changed since its latest bundle.
   */
  public readonly sweepBackups = $job({
    name: "code.backup-sweep",
    description:
      "Nightly sweep that schedules bundle backups for git repositories whose refs changed.",
    cron: "0 3 * * *",
    timeout: [15, "minutes"],
    retry: { retries: 2 },
    handler: async () => {
      this.bundles.warnIfNoRemoteStorage();
      const rows = await this.repositories.findMany({ limit: 10_000 });
      let queued = 0;
      for (const row of rows) {
        try {
          const refs = await this.backend.refs(row.backendRef);
          if (refs.length === 0) continue;
          if (await this.bundles.isUpToDate(row.backendRef, refs)) continue;
          await this.backupRepository.push(
            { repositoryId: row.id },
            { key: `code.backup:${row.id}` },
          );
          queued += 1;
        } catch (error) {
          this.log.warn("Could not inspect repository during backup sweep", {
            repository: row.id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      this.log.info(
        `Scheduled bundle backups for ${queued} of ${rows.length} repositories`,
      );
    },
  });

  /**
   * Schedule a debounced bundle backup after an accepted push (5-minute
   * coalescing window per repository).
   */
  public async schedule(repositoryId: number): Promise<void> {
    await this.backupRepository.push(
      { repositoryId },
      { key: `code.backup:${repositoryId}`, delay: [5, "minutes"] },
    );
  }

  /**
   * Bundle one repository unless nothing moved since its newest bundle.
   * Returns the uploaded file name, or undefined when skipped.
   */
  public async backup(repository: CodeRepository): Promise<string | undefined> {
    const refs = await this.backend.refs(repository.backendRef);
    if (refs.length === 0) return undefined;
    const digest = await this.bundles.digest(refs);
    const latest = await this.bundles.latest(repository.backendRef);
    if (latest?.endsWith(`-${digest}.bundle`)) return undefined;

    const startedAt = this.dt.nowMillis();
    const stream = await this.backend.bundle(repository.backendRef, refs);
    const name = await this.bundles.upload(
      repository.backendRef,
      digest,
      stream,
    );
    this.log.info("Backed up a repository", {
      repository: repository.id,
      file: name,
      refs: refs.length,
      ms: this.dt.nowMillis() - startedAt,
    });
    return name;
  }
}
