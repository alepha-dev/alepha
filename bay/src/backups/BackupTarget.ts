import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import {
  chmod,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { AlephaError } from "alepha";

import { AtomicFileWriter } from "../core/AtomicFileWriter.ts";

/** One object a target holds, as a listing reports it. */
export interface TargetObject {
  key: string;
  size: number;
}

/**
 * Where backups go. Keys are `/`-separated and relative to the target's
 * own root; the target adds its prefix. Every write of a file streams it,
 * and every read hands back a stream: a backup is never held in memory.
 */
export interface BackupTarget {
  /** What it is, for logs and `bay apps backup`: `s3://bucket/prefix`. */
  readonly label: string;
  /** Stream a local file to `key`; the bytes stored. */
  putFile(key: string, path: string): Promise<number>;
  put(key: string, body: string | Uint8Array): Promise<void>;
  /** The object's bytes, or undefined when it does not exist. */
  get(key: string): Promise<Uint8Array | undefined>;
  stream(key: string): Promise<ReadableStream<Uint8Array>>;
  /** Every object under a prefix, however many pages that takes. */
  list(prefix: string): Promise<TargetObject[]>;
  delete(key: string): Promise<void>;
  /** Reach it once, cheaply: throws what went wrong. */
  probe(): Promise<void>;
  /**
   * The secret a manifest is signed with: only a holder of the backup
   * credentials can write a manifest a restore accepts.
   */
  readonly signingKey: Buffer;
}

export interface S3TargetOptions {
  endpoint: string;
  bucket: string;
  prefix: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Optional 64-character hex signing key, decoded directly when set. */
  signingKey?: string;
}

/** The S3 target, on Bun's own client: signed, multipart, streaming. */
export class S3Target implements BackupTarget {
  protected static readonly PART_SIZE = 8 * 1024 * 1024;
  protected static readonly SIGNING_KEY_HEX = /^[0-9a-f]{64}$/i;

  /**
   * Whether a target delete error is a bucket-lock refusal (Cloudflare R2
   * returns HTTP 409 with S3 error code `ObjectLockedByBucketPolicy`, exposed on
   * Bun's S3Error as `error.code`). Pruners defer locked entries to a later run
   * rather than failing the backup.
   */
  public static isLockedDeleteError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    return (error as { code?: unknown }).code === "ObjectLockedByBucketPolicy";
  }

  /**
   * Delete a backup's objects manifest-first. When deleting an object hits a
   * bucket lock, stop immediately without deleting remaining objects (so data is
   * never deleted while leaving a dangling manifest) and return `false`. Any
   * other delete error is rethrown.
   */
  public static async deleteBackupObjects(
    target: BackupTarget,
    objectsManifestFirst: string[],
    onLocked?: (key: string) => void,
  ): Promise<boolean> {
    for (const key of objectsManifestFirst) {
      try {
        await target.delete(key);
      } catch (error) {
        if (S3Target.isLockedDeleteError(error)) {
          onLocked?.(key);
          return false;
        }
        throw error;
      }
    }
    return true;
  }

  /**
   * Legacy manifest signing key derived from an S3 secret access key.
   * Used when `apps:backup:signingKey` is unset, and stored by
   * `bay set apps:backup:signingKey --pin` before rotating the bucket key.
   */
  public static deriveS3SigningKey(secretAccessKey: string): Buffer {
    return createHash("sha256")
      .update("bay-backup-manifest:v1\0")
      .update(secretAccessKey)
      .digest();
  }

  protected static trimSlashes(s: string): string {
    return s.replace(/^\/+|\/+$/g, "");
  }

  public readonly label: string;
  public readonly signingKey: Buffer;
  protected readonly client: Bun.S3Client;
  protected readonly prefix: string;

  constructor(options: S3TargetOptions) {
    this.prefix = S3Target.trimSlashes(options.prefix);
    this.label = `s3://${options.bucket}${this.prefix ? `/${this.prefix}` : ""}`;
    this.client = new Bun.S3Client({
      endpoint: options.endpoint,
      bucket: options.bucket,
      region: options.region,
      accessKeyId: options.accessKeyId,
      secretAccessKey: options.secretAccessKey,
    });
    if (options.signingKey !== undefined) {
      if (!S3Target.SIGNING_KEY_HEX.test(options.signingKey)) {
        throw new AlephaError(
          "apps:backup:signingKey must be a 64-character hex string",
        );
      }
      this.signingKey = Buffer.from(options.signingKey, "hex");
    } else {
      this.signingKey = S3Target.deriveS3SigningKey(options.secretAccessKey);
    }
  }

  protected full(key: string): string {
    return this.prefix ? `${this.prefix}/${key}` : key;
  }

  public async putFile(key: string, path: string): Promise<number> {
    // Bun streams the file and switches to a multipart upload past one part.
    const file = Bun.file(path);
    await this.client
      .file(this.full(key), {
        partSize: S3Target.PART_SIZE,
        queueSize: 2,
        retry: 3,
      })
      .write(file);
    return file.size;
  }

  public async put(key: string, body: string | Uint8Array): Promise<void> {
    await this.client.write(this.full(key), body);
  }

  public async get(key: string): Promise<Uint8Array | undefined> {
    try {
      return await this.client.file(this.full(key)).bytes();
    } catch (error) {
      if ((error as { code?: string }).code === "NoSuchKey") return undefined;
      throw error;
    }
  }

  public async stream(key: string): Promise<ReadableStream<Uint8Array>> {
    return this.client.file(this.full(key)).stream();
  }

  public async list(prefix: string): Promise<TargetObject[]> {
    const out: TargetObject[] = [];
    const strip = this.prefix ? this.prefix.length + 1 : 0;
    let continuationToken: string | undefined;
    do {
      const page = await this.client.list({
        prefix: this.full(prefix),
        continuationToken,
        maxKeys: 1000,
      });
      for (const o of page.contents ?? [])
        out.push({ key: o.key.slice(strip), size: Number(o.size ?? 0) });
      continuationToken = page.isTruncated
        ? page.nextContinuationToken
        : undefined;
    } while (continuationToken);
    return out;
  }

  public async delete(key: string): Promise<void> {
    await this.client.delete(this.full(key));
  }

  public async probe(): Promise<void> {
    // A prefix nothing lives under: cheap, and it exercises exactly what a
    // backup needs (reach, sign, list).
    await this.client.list({ prefix: this.full("bay-probe/"), maxKeys: 1 });
  }
}

/**
 * A folder as a target, for a machine with no bucket: a second disk, a
 * NAS mount. The same layout as S3, one file per key. Every file lands
 * under a temporary name and is renamed into place, so a listing never
 * shows half a file, and a manifest, written last, never names one.
 *
 * The manifests are signed with a key kept in the folder itself
 * (`.bay-backup-key`, 0600, minted on first use): a restore on a new
 * machine needs only the disk. It refuses a bundle written or edited
 * without that key, and a corrupted one; it is not a defence against a
 * user who can read the folder, who can read the databases anyway.
 */
export class DirTarget implements BackupTarget {
  protected static readonly KEY_FILE = ".bay-backup-key";
  public readonly label: string;
  public readonly root: string;
  protected key?: Buffer;

  constructor(root: string) {
    this.root = resolve(root);
    this.label = `dir://${this.root}`;
  }

  public get signingKey(): Buffer {
    if (this.key) return this.key;
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = join(this.root, DirTarget.KEY_FILE);
    if (!existsSync(file)) {
      try {
        writeFileSync(file, randomBytes(32).toString("hex"), {
          mode: 0o600,
          flag: "wx",
        });
      } catch (error) {
        // Another process minted it first: read theirs.
        if ((error as { code?: string }).code !== "EEXIST") throw error;
      }
    }
    const hex = readFileSync(file, "utf8").trim();
    if (!/^[0-9a-f]{64}$/.test(hex))
      throw new AlephaError(`${file} is not a backup key Bay wrote`);
    this.key = createHash("sha256")
      .update("bay-backup-manifest:v1\0")
      .update(hex)
      .digest();
    return this.key;
  }

  protected path(key: string): string {
    const parts = key.split("/");
    if (
      !key ||
      key.startsWith("/") ||
      parts.some((p) => !p || p === "." || p === ".." || p.startsWith(".bay-"))
    )
      throw new AlephaError(`not a backup key: ${key}`);
    return join(this.root, ...parts);
  }

  protected async place(key: string, write: (tmp: string) => Promise<void>) {
    await AtomicFileWriter.writeWith(this.path(key), write, {
      suffix: ".part",
    });
  }

  public async putFile(key: string, path: string): Promise<number> {
    let size = 0;
    await this.place(key, async (tmp) => {
      await copyFile(path, tmp);
      await chmod(tmp, 0o600);
      size = (await stat(tmp)).size;
    });
    return size;
  }

  public async put(key: string, body: string | Uint8Array): Promise<void> {
    await AtomicFileWriter.write(this.path(key), body, {
      mode: 0o600,
      suffix: ".part",
    });
  }

  public async get(key: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await readFile(this.path(key)));
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return undefined;
      throw error;
    }
  }

  public async stream(key: string): Promise<ReadableStream<Uint8Array>> {
    const path = this.path(key);
    await stat(path);
    return Bun.file(path).stream();
  }

  public async list(prefix: string): Promise<TargetObject[]> {
    const out: TargetObject[] = [];
    const walk = async (dir: string, rel: string) => {
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch (error) {
        if ((error as { code?: string }).code === "ENOENT") return;
        throw error;
      }
      for (const e of entries) {
        if (e.name.startsWith(".bay-") || e.name.endsWith(".part")) continue;
        const key = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) {
          if (key.startsWith(prefix) || prefix.startsWith(`${key}/`))
            await walk(join(dir, e.name), key);
        } else if (e.isFile() && key.startsWith(prefix)) {
          out.push({ key, size: (await stat(join(dir, e.name))).size });
        }
      }
    };
    await walk(this.root, "");
    return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  public async delete(key: string): Promise<void> {
    const path = this.path(key);
    await rm(path, { force: true });
    // Leave no empty folder behind, up to the root.
    let dir = dirname(path);
    while (dir.startsWith(`${this.root}/`)) {
      try {
        await rmdir(dir);
      } catch {
        break;
      }
      dir = dirname(dir);
    }
  }

  public async probe(): Promise<void> {
    const file = join(this.root, `.bay-probe-${process.pid}`);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeFile(file, "probe");
    await rm(file, { force: true });
    void this.signingKey;
  }
}
