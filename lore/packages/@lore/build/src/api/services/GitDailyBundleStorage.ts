import { $inject, Alepha, type FileLike } from "alepha";
import { FileStorageProvider } from "alepha/bucket";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import { CodeBackupS3Provider } from "../providers/CodeBackupS3Provider.ts";

/**
 * The daily tier of the repository bundles (#Q6161): at most one per
 * repository per UTC day, kept 30 days, beside the few recent ones of
 * `GitBundleStorage`, which a burst of pushes replaces within the hour.
 *
 * It lives in its own bucket when `CODE_BACKUP_S3_ENDPOINT` is set, else in
 * the app's storage. Deleting a repository leaves it alone: whoever can
 * delete the repository must not take its history with it.
 *
 * The bucket is meant to be locked, with its own lifecycle rule clearing what
 * the lock let go of. Lore therefore treats a refused delete as normal.
 */
export class GitDailyBundleStorage {
  /**
   * Days a bundle is kept.
   */
  public static readonly KEEP_DAYS = 30;

  /**
   * Age, in days, at which the newest bundle is written again though nothing
   * moved. A lock and a lifecycle rule go by age alone and would leave a quiet
   * repository with nothing: this leaves ten days of failed sweeps to spare.
   */
  public static readonly REFRESH_DAYS = 20;

  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly log = $logger();
  protected readonly storage: FileStorageProvider = this.alepha.env
    .CODE_BACKUP_S3_ENDPOINT
    ? $inject(CodeBackupS3Provider)
    : $inject(FileStorageProvider);

  /**
   * Storage container name for one repository's daily bundles.
   */
  public container(backendRef: string): string {
    return `code-backup-daily-${backendRef}`;
  }

  /**
   * Bundle file names for `backendRef`, newest first.
   */
  public async list(backendRef: string): Promise<string[]> {
    const names = await this.storage.list(this.container(backendRef));
    return names
      .filter((name) => /^\d{14}-.+\.bundle$/.test(name))
      .toSorted()
      .toReversed();
  }

  /**
   * Whether today's bundle is owed: none was written today, and the refs
   * moved since the newest one or it is {@link REFRESH_DAYS} old.
   */
  public async isDue(backendRef: string, digest: string): Promise<boolean> {
    const [newest] = await this.list(backendRef);
    if (!newest) return true;
    if (newest.slice(0, 8) === this.stamp().slice(0, 8)) {
      return false;
    }
    return (
      !newest.endsWith(`-${digest}.bundle`) ||
      this.ageInDays(newest) >= GitDailyBundleStorage.REFRESH_DAYS
    );
  }

  /**
   * Store today's bundle, then drop those past {@link KEEP_DAYS}. Returns the
   * file name.
   */
  public async upload(
    backendRef: string,
    digest: string,
    stream: ReadableStream<Uint8Array>,
  ): Promise<string> {
    const name = `${this.stamp()}-${digest}.bundle`;
    await this.storage.upload(
      this.container(backendRef),
      this.fs.createFile({ stream, name, type: "application/x-git-bundle" }),
      name,
    );
    await this.prune(backendRef);
    return name;
  }

  /**
   * Download a stored bundle file.
   */
  public async download(backendRef: string, name: string): Promise<FileLike> {
    return this.storage.download(this.container(backendRef), name);
  }

  /**
   * Delete the bundles past {@link KEEP_DAYS}, one by one: a lock or a key
   * that cannot delete refuses each on its own, and that is no failure.
   */
  public async prune(backendRef: string): Promise<void> {
    const expired = (await this.list(backendRef)).filter(
      (name) => this.ageInDays(name) > GitDailyBundleStorage.KEEP_DAYS,
    );
    let refused = 0;
    for (const name of expired) {
      try {
        await this.storage.delete(this.container(backendRef), name);
      } catch (error) {
        refused += 1;
        this.log.debug("Daily bundle not deleted", { name, error });
      }
    }
    if (refused > 0) {
      this.log.info(
        `Left ${refused} expired daily bundles to the bucket's own lifecycle rule`,
        { backendRef },
      );
    }
  }

  /**
   * Now, in UTC, as a file name starts: `YYYYMMDDHHmmss`.
   */
  protected stamp(): string {
    return this.dt.nowISOString().replace(/\D/g, "").slice(0, 14);
  }

  protected ageInDays(name: string): number {
    const [, y, m, d, h, min, s] =
      /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)/.exec(name)!;
    const writtenAt = this.dt.of(`${y}-${m}-${d}T${h}:${min}:${s}Z`);
    return this.dt.now().diff(writtenAt, "minute") / (24 * 60);
  }
}
