import { randomBytes } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fchownSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { chmod, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface AtomicWriteOptions {
  /** File mode set via `fchmod`/`chmod` before rename (default: `0o600`). */
  mode?: number;
  /** Parent directory mode when creating missing folders (default: `0o700`). */
  dirMode?: number;
  /** Optional owner applied via `fchown` before rename. */
  chown?: { uid: number; gid: number; ignoreError?: boolean };
  /** Temporary file suffix (default: `".tmp"`; streaming backups use `".part"`). */
  suffix?: string;
}

export interface AtomicJsonOptions extends AtomicWriteOptions {
  /** Pretty-print with 2-space indent + trailing newline (default: `false`). */
  pretty?: boolean;
}

/**
 * Unified atomic file writer for Bay's config, state, secrets, credentials,
 * tokens, and streamed backup files.
 *
 * Writes to a fresh sibling temporary file opened with `O_CREAT | O_EXCL |
 * O_NOFOLLOW`, flushes with `fsync`, applies explicit `fchmod` (and optional
 * `fchown`), closes, and atomically renames over the target. Any failure
 * unlinks the temporary file before rethrowing.
 */
export class AtomicFileWriter {
  protected static readonly DEFAULT_MODE = 0o600;
  protected static readonly DEFAULT_DIR_MODE = 0o700;
  protected static readonly DEFAULT_SUFFIX = ".tmp";

  protected static tempPath(path: string, suffix: string): string {
    return join(dirname(path), `.${randomBytes(6).toString("hex")}${suffix}`);
  }

  public static async write(
    path: string,
    content: string | Uint8Array,
    options: AtomicWriteOptions = {},
  ): Promise<void> {
    const mode = options.mode ?? AtomicFileWriter.DEFAULT_MODE;
    const dirMode = options.dirMode ?? AtomicFileWriter.DEFAULT_DIR_MODE;
    const suffix = options.suffix ?? AtomicFileWriter.DEFAULT_SUFFIX;
    await mkdir(dirname(path), { recursive: true, mode: dirMode });
    const tmp = AtomicFileWriter.tempPath(path, suffix);
    const flags =
      constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW;
    const handle = await open(tmp, flags, mode);
    let closed = false;
    try {
      await handle.writeFile(content);
      await handle.sync();
      await handle.chmod(mode);
      if (options.chown) {
        try {
          await handle.chown(options.chown.uid, options.chown.gid);
        } catch (error) {
          if (!options.chown.ignoreError) throw error;
        }
      }
      await handle.close();
      closed = true;
      await rename(tmp, path);
    } catch (error) {
      if (!closed) await handle.close().catch(() => {});
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  public static writeSync(
    path: string,
    content: string | Uint8Array,
    options: AtomicWriteOptions = {},
  ): void {
    const mode = options.mode ?? AtomicFileWriter.DEFAULT_MODE;
    const dirMode = options.dirMode ?? AtomicFileWriter.DEFAULT_DIR_MODE;
    const suffix = options.suffix ?? AtomicFileWriter.DEFAULT_SUFFIX;
    mkdirSync(dirname(path), { recursive: true, mode: dirMode });
    const tmp = AtomicFileWriter.tempPath(path, suffix);
    const fd = openSync(
      tmp,
      constants.O_WRONLY |
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_NOFOLLOW,
      mode,
    );
    let closed = false;
    try {
      writeFileSync(fd, content);
      fsyncSync(fd);
      fchmodSync(fd, mode);
      if (options.chown) {
        try {
          fchownSync(fd, options.chown.uid, options.chown.gid);
        } catch (error) {
          if (!options.chown.ignoreError) throw error;
        }
      }
      closeSync(fd);
      closed = true;
      renameSync(tmp, path);
    } catch (error) {
      if (!closed) {
        try {
          closeSync(fd);
        } catch {}
      }
      rmSync(tmp, { force: true });
      throw error;
    }
  }

  public static async writeJson(
    path: string,
    value: unknown,
    options: AtomicJsonOptions = {},
  ): Promise<void> {
    const text = options.pretty
      ? `${JSON.stringify(value, null, 2)}\n`
      : JSON.stringify(value);
    await AtomicFileWriter.write(path, text, options);
  }

  public static writeJsonSync(
    path: string,
    value: unknown,
    options: AtomicJsonOptions = {},
  ): void {
    const text = options.pretty
      ? `${JSON.stringify(value, null, 2)}\n`
      : JSON.stringify(value);
    AtomicFileWriter.writeSync(path, text, options);
  }

  /**
   * Callback-driven atomic writer for streaming large files (e.g. backup
   * bundles) without buffering in memory. Creates a sibling path ending with
   * `suffix` (e.g. `".part"`), invokes `writer(tmp)`, optionally enforces
   * `mode`, and renames over `path`, removing `tmp` on any failure.
   */
  public static async writeWith(
    path: string,
    writer: (tmp: string) => Promise<void>,
    options: AtomicWriteOptions = {},
  ): Promise<void> {
    const dirMode = options.dirMode ?? AtomicFileWriter.DEFAULT_DIR_MODE;
    const suffix = options.suffix ?? AtomicFileWriter.DEFAULT_SUFFIX;
    await mkdir(dirname(path), { recursive: true, mode: dirMode });
    const tmp = `${path}.${randomBytes(4).toString("hex")}${suffix}`;
    try {
      await writer(tmp);
      if (options.mode !== undefined) {
        await chmod(tmp, options.mode);
      }
      await rename(tmp, path);
    } catch (error) {
      await rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
  }

  public write(
    path: string,
    content: string | Uint8Array,
    options?: AtomicWriteOptions,
  ): Promise<void> {
    return AtomicFileWriter.write(path, content, options);
  }

  public writeSync(
    path: string,
    content: string | Uint8Array,
    options?: AtomicWriteOptions,
  ): void {
    AtomicFileWriter.writeSync(path, content, options);
  }

  public writeJson(
    path: string,
    value: unknown,
    options?: AtomicJsonOptions,
  ): Promise<void> {
    return AtomicFileWriter.writeJson(path, value, options);
  }

  public writeJsonSync(
    path: string,
    value: unknown,
    options?: AtomicJsonOptions,
  ): void {
    AtomicFileWriter.writeJsonSync(path, value, options);
  }

  public writeWith(
    path: string,
    writer: (tmp: string) => Promise<void>,
    options?: AtomicWriteOptions,
  ): Promise<void> {
    return AtomicFileWriter.writeWith(path, writer, options);
  }
}
