import { $inject, Alepha, type FileLike } from "alepha";
import { FileStorageProvider } from "alepha/bucket";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

import type { GitRefTip } from "../backends/GitBackend.ts";

/**
 * Object-storage persistence for git repository bundles (#Q5377, #E219).
 *
 * Kept separate from {@link CodeBackupJobs} so {@link LocalGitBackend} can
 * auto-hydrate missing bare repositories on disk without a circular DI edge.
 *
 * Each repository owns container `code-backup-<backendRef>`, storing up to
 * {@link GitBundleStorage.KEEP} timestamped bundle files
 * `<YYYYMMDDHHmmss>-<digest>.bundle`.
 */
export class GitBundleStorage {
  public static readonly KEEP = 7;

  protected readonly alepha = $inject(Alepha);
  protected readonly storage = $inject(FileStorageProvider);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly log = $logger();

  /**
   * Storage container name for one repository's bundles.
   */
  public container(backendRef: string): string {
    return `code-backup-${backendRef}`;
  }

  /**
   * Warn when `S3_ENDPOINT` is unset so operators know bundle backups are
   * landing on local storage instead of remote object storage (e.g. R2).
   */
  public warnIfNoRemoteStorage(): void {
    if (!this.alepha.env.S3_ENDPOINT) {
      this.log.warn(
        "S3_ENDPOINT is not set: git bundle backups are stored on local storage rather than remote object storage.",
      );
    }
  }

  /**
   * Twelve hex characters of the refs' SHA-256: equal refs, equal digest.
   */
  public async digest(refs: GitRefTip[]): Promise<string> {
    const text = refs
      .map((tip) => `${tip.sha} ${tip.name}`)
      .sort()
      .join("\n");
    const hash = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(text),
    );
    return [...new Uint8Array(hash)]
      .slice(0, 6)
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
  }

  /**
   * Bundle file names for `backendRef`, newest first.
   */
  public async list(backendRef: string): Promise<string[]> {
    const names = await this.storage.list(this.container(backendRef));
    return names
      .filter((name) => name.endsWith(".bundle"))
      .toSorted()
      .toReversed();
  }

  /**
   * Newest bundle file name for `backendRef`, or undefined when none exists.
   */
  public async latest(backendRef: string): Promise<string | undefined> {
    const existing = await this.list(backendRef);
    return existing[0];
  }

  /**
   * Whether the newest stored bundle already matches `refs`.
   */
  public async isUpToDate(
    backendRef: string,
    refs: GitRefTip[],
  ): Promise<boolean> {
    if (refs.length === 0) return true;
    const latest = await this.latest(backendRef);
    if (!latest) return false;
    const digest = await this.digest(refs);
    return latest.endsWith(`-${digest}.bundle`);
  }

  /**
   * Upload a new bundle stream and prune older backups beyond
   * {@link GitBundleStorage.KEEP}. Returns the uploaded file name.
   */
  public async upload(
    backendRef: string,
    digest: string,
    stream: ReadableStream<Uint8Array>,
  ): Promise<string> {
    this.warnIfNoRemoteStorage();
    const container = this.container(backendRef);
    const existing = await this.list(backendRef);
    const name = `${this.dt.now().format("YYYYMMDDHHmmss")}-${digest}.bundle`;
    await this.storage.upload(
      container,
      this.fs.createFile({
        stream,
        name,
        type: "application/x-git-bundle",
      }),
      name,
    );
    const stale = [name, ...existing.filter((it) => it !== name)].slice(
      GitBundleStorage.KEEP,
    );
    if (stale.length > 0) {
      await this.storage.deleteMany(container, stale);
    }
    return name;
  }

  /**
   * Download a stored bundle file.
   */
  public async download(backendRef: string, name: string): Promise<FileLike> {
    return this.storage.download(this.container(backendRef), name);
  }

  /**
   * Delete every stored bundle for a deleted repository.
   */
  public async deleteAll(backendRef: string): Promise<void> {
    const existing = await this.list(backendRef);
    if (existing.length > 0) {
      await this.storage.deleteMany(this.container(backendRef), existing);
    }
  }
}
