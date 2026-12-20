import { $inject, AlephaError } from "alepha";
import { FileSystemProvider, MemoryFileSystemProvider } from "alepha/system";

import { LogFileProvider } from "./LogFileProvider.ts";

/**
 * {@link LogFileProvider} for specs: records redirects and renames, and fails
 * when {@link failure} or {@link renameFailure} is set.
 */
export class MemoryLogFileProvider extends LogFileProvider {
  protected readonly fs = $inject(FileSystemProvider);
  public redirects: string[] = [];
  public renames: Array<{ from: string; to: string }> = [];
  public failure?: Error;
  public renameFailure?: Error;

  public async redirect(file: string): Promise<void> {
    if (this.failure) {
      throw this.failure;
    }
    this.redirects.push(file);
  }

  public async rename(from: string, to: string): Promise<void> {
    if (this.renameFailure) {
      throw this.renameFailure;
    }
    this.renames.push({ from, to });
    if (this.fs instanceof MemoryFileSystemProvider) {
      const fromKey = this.fs.resolve(from);
      const toKey = this.fs.resolve(to);
      const content = this.fs.files.get(fromKey);
      if (!content) {
        throw Object.assign(
          new AlephaError(
            `ENOENT: no such file or directory, rename '${from}' -> '${to}'`,
          ),
          { code: "ENOENT" },
        );
      }
      if (fromKey === toKey) {
        return;
      }
      this.fs.files.set(toKey, content);
      this.fs.files.delete(fromKey);
      const mtime = this.fs.mtimes.get(fromKey);
      if (mtime !== undefined) {
        this.fs.mtimes.set(toKey, mtime);
        this.fs.mtimes.delete(fromKey);
      } else {
        this.fs.mtimes.delete(toKey);
      }
      const mode = this.fs.modes.get(fromKey);
      if (mode !== undefined) {
        this.fs.modes.set(toKey, mode);
        this.fs.modes.delete(fromKey);
      } else {
        this.fs.modes.delete(toKey);
      }
      return;
    }
    await this.fs.rm(to, { force: true });
    await this.fs.cp(from, to);
    await this.fs.rm(from);
  }
}
