import { $env, $inject, Alepha, AlephaError, z } from "alepha";

import { FileSystemProvider } from "../providers/FileSystemProvider.ts";

/**
 * The directory where an app keeps its local data on disk.
 *
 * One root for everything the framework writes locally by default (the local
 * `$storage` blobs, the dev email and SMS outboxes, the dev SQLite database),
 * and the place an app puts its own files so they land on the same disk:
 *
 * ```ts
 * import { $inject } from "alepha";
 * import { DataDirectory } from "alepha/system";
 *
 * class AlbumExport {
 *   protected readonly dataDir = $inject(DataDirectory);
 *
 *   async zipPath(albumId: string) {
 *     // <DATA_DIR>/exports, created if missing
 *     const dir = await this.dataDir.path("exports");
 *     return `${dir}/${albumId}.zip`;
 *   }
 * }
 * ```
 *
 * The root is `DATA_DIR`, else `node_modules/.alepha`. That default sits inside
 * the deployed bundle, so any host that unpacks each release into its own
 * directory loses it on redeploy: set `DATA_DIR` to a writable path outside
 * the bundle in production.
 *
 * A serverless runtime (a Cloudflare Worker, Vercel) and the browser have no
 * local disk: reading the root there throws. Keep files in `$storage`
 * (`alepha/api/files`) or a `FileStorageProvider` (`alepha/bucket`) instead.
 */
export class DataDirectory {
  /**
   * The root when `DATA_DIR` is unset.
   */
  public static readonly DEFAULT_ROOT = "node_modules/.alepha";

  protected readonly alepha = $inject(Alepha);
  protected readonly fs = $inject(FileSystemProvider);
  protected readonly env = $env(
    z.object({
      /**
       * Root directory for an app's local data: local file storage, the dev
       * email and SMS outboxes, the dev SQLite database, and the app's own
       * files.
       *
       * Defaults to `node_modules/.alepha`, inside the deployed bundle. Any
       * host that unpacks each release into its own directory loses that data
       * on redeploy: set this to a writable path outside the bundle.
       *
       * @example
       * DATA_DIR=/var/lib/myapp
       */
      DATA_DIR: z.text({
        default: "",
        secret: false,
        description:
          "Root directory for the app's local data (file storage, dev outboxes, dev SQLite, the app's own files). Defaults to node_modules/.alepha, inside the deployed bundle: set it to a writable path outside it on any host that unpacks releases.",
      }),
    }),
  );

  /**
   * The data root: `DATA_DIR`, else `node_modules/.alepha`.
   *
   * Throws on a runtime with no local disk (serverless, browser).
   */
  public get root(): string {
    if (this.alepha.isBrowser() || this.alepha.isServerless()) {
      throw new AlephaError(
        "DataDirectory: this runtime has no local disk (serverless or browser). Keep files in a $storage (alepha/api/files) or a FileStorageProvider (alepha/bucket) instead.",
      );
    }
    return this.env.DATA_DIR || DataDirectory.DEFAULT_ROOT;
  }

  /**
   * A path under the root, without touching the disk.
   *
   * Refuses any segment that would leave the root: `..`, or an absolute path.
   *
   * @example dataDir.resolve("exports", "album.zip") // <root>/exports/album.zip
   */
  public resolve(...segments: string[]): string {
    for (const segment of segments) {
      if (this.isAbsolute(segment)) {
        throw new AlephaError(
          `DataDirectory: '${segment}' is an absolute path; segments are relative to the data root.`,
        );
      }
      if (segment.split(/[\\/]/).includes("..")) {
        throw new AlephaError(
          `DataDirectory: '${segment}' climbs out of the data root.`,
        );
      }
    }
    // A plain "/" join rather than `FileSystemProvider.join`: Node accepts "/"
    // on every platform, and the root (an env value) is kept as written.
    const root = this.root.replace(/[\\/]+$/, "") || this.root;
    const parts = segments.filter((segment) => segment.length > 0);
    return parts.length === 0 ? root : [root, ...parts].join("/");
  }

  /**
   * A directory under the root, created (with its parents) if missing.
   *
   * @example await dataDir.path("exports") // <root>/exports, now existing
   */
  public async path(...segments: string[]): Promise<string> {
    const dir = this.resolve(...segments);
    await this.fs.mkdir(dir, { recursive: true });
    return dir;
  }

  protected isAbsolute(segment: string): boolean {
    return (
      segment.startsWith("/") ||
      segment.startsWith("\\") ||
      /^[a-zA-Z]:[\\/]/.test(segment)
    );
  }
}
