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
import { GitDailyBundleStorage } from "../services/GitDailyBundleStorage.ts";

/**
 * Git repository bundle backups to object storage (#Q3946, #Q5377, #E219).
 *
 * Split into several `$job`s (Alepha `$job` is either queue-backed or cron-backed,
 * never both):
 *
 * 1. `code.backup` (queue): backs up a single repository (`git bundle create --all`)
 *    into `FileStorageProvider` container `code-backup-<backendRef>`, keeping
 *    the last {@link GitBundleStorage.KEEP} bundles and skipping when the
 *    refs digest matches the newest bundle. Pushed after accepted pushes with
 *    a 5-minute debounce key (`code.backup:<repoId>`).
 * 2. `code.backup-sweep` (nightly cron, `0 3 * * *`): scans all repositories
 *    and enqueues `code.backup` for every repository whose refs changed since
 *    its latest stored bundle, and `code.backup-daily` for every one owed its
 *    daily bundle.
 * 3. `code.backup-daily` (queue): one bundle in the daily tier
 *    ({@link GitDailyBundleStorage}, #Q6161). Written by the sweep only, never
 *    by a push, so a burst of pushes adds none.
 * 4. `code.backup-daily-expire` (queue, delayed): drops a deleted repository's
 *    daily bundles once their retention has ended.
 */
export class CodeBackupJobs {
  protected readonly log = $logger();
  protected readonly backend = $inject(GitBackend);
  protected readonly bundles = $inject(GitBundleStorage);
  protected readonly daily = $inject(GitDailyBundleStorage);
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
   * Queue job: write one repository's daily bundle if it is owed one.
   */
  public readonly backupDaily = $job({
    name: "code.backup-daily",
    description:
      "Writes one git repository's daily bundle, kept for 30 days apart from the recent ones.",
    schema: z.object({ repositoryId: z.integer() }),
    timeout: [15, "minutes"],
    retry: { retries: 2 },
    handler: async ({ payload }) => {
      const row = await this.repositories.findById(payload.repositoryId);
      if (!row) return;
      await this.backupForToday(row);
    },
  });

  /**
   * Queue job: drop what is left of a deleted repository's daily bundles.
   */
  public readonly expireDaily = $job({
    name: "code.backup-daily-expire",
    description:
      "Drops the daily bundles of a deleted repository once their 30 days have ended.",
    schema: z.object({ backendRef: z.string() }),
    timeout: [15, "minutes"],
    retry: { retries: 2 },
    handler: async ({ payload }) => this.daily.prune(payload.backendRef),
  });

  /**
   * Nightly cron sweep: enqueue `code.backup` for every repository whose refs
   * changed since its latest bundle, and `code.backup-daily` for every one
   * owed its daily bundle.
   */
  public readonly sweepBackups = $job({
    name: "code.backup-sweep",
    description:
      "Nightly sweep that schedules the bundle backups git repositories are owed, recent and daily.",
    cron: "0 3 * * *",
    timeout: [15, "minutes"],
    retry: { retries: 2 },
    handler: async () => {
      this.bundles.warnIfNoRemoteStorage();
      const rows = await this.repositories.findMany({ limit: 10_000 });
      let queued = 0;
      let daily = 0;
      for (const row of rows) {
        // Each tier on its own: one bucket out of reach must not cost the
        // other its bundle.
        await this.inspecting(row, async () => {
          const refs = await this.backend.refs(row.backendRef);
          if (await this.bundles.isUpToDate(row.backendRef, refs)) return;
          await this.backupRepository.push(
            { repositoryId: row.id },
            { key: `code.backup:${row.id}` },
          );
          queued += 1;
        });
        await this.inspecting(row, async () => {
          const refs = await this.backend.refs(row.backendRef);
          if (refs.length === 0) return;
          const digest = await this.bundles.digest(refs);
          if (!(await this.daily.isDue(row.backendRef, digest))) return;
          await this.backupDaily.push(
            { repositoryId: row.id },
            { key: `code.backup-daily:${row.id}` },
          );
          daily += 1;
        });
      }
      this.log.info(
        `Scheduled bundle backups for ${queued} of ${rows.length} repositories, and ${daily} daily ones`,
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
   * After a repository was deleted: its daily bundles outlive it, and go once
   * the last of them is past its retention.
   */
  public async expireDailyLater(backendRef: string): Promise<void> {
    await this.expireDaily.push(
      { backendRef },
      {
        key: `code.backup-daily-expire:${backendRef}`,
        delay: [GitDailyBundleStorage.KEEP_DAYS + 1, "days"],
      },
    );
  }

  /**
   * Write today's daily bundle, unless it is not owed. Returns the file name,
   * or undefined when skipped.
   */
  public async backupForToday(
    repository: CodeRepository,
  ): Promise<string | undefined> {
    const refs = await this.backend.refs(repository.backendRef);
    if (refs.length === 0) return undefined;
    const digest = await this.bundles.digest(refs);
    if (!(await this.daily.isDue(repository.backendRef, digest))) {
      return undefined;
    }
    const stream = await this.backend.bundle(repository.backendRef, refs);
    const name = await this.daily.upload(repository.backendRef, digest, stream);
    this.log.info("Wrote a repository's daily bundle", {
      repository: repository.id,
      file: name,
    });
    return name;
  }

  protected async inspecting(
    row: CodeRepository,
    inspect: () => Promise<void>,
  ): Promise<void> {
    try {
      await inspect();
    } catch (error) {
      this.log.warn("Could not inspect repository during backup sweep", {
        repository: row.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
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
