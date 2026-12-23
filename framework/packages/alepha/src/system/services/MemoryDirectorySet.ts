import { MemoryPathIndex } from "./MemoryPathIndex.ts";

/**
 * The directories of a `MemoryFileSystemProvider`: a `Set` that also knows
 * which paths have a directory beneath them, whoever writes to it, as
 * `MemoryFileMap` does for the files.
 */
export class MemoryDirectorySet extends Set<string> {
  protected readonly index = new MemoryPathIndex();

  // No initial values: `Set` would add them before the index exists.
  constructor() {
    super();
  }

  /**
   * Whether a directory is registered beneath `path`, at any depth.
   */
  public hasBelow(path: string): boolean {
    return this.index.hasBelow(path);
  }

  public override add(path: string): this {
    if (!this.has(path)) {
      this.index.add(path);
    }
    return super.add(path);
  }

  public override delete(path: string): boolean {
    const deleted = super.delete(path);
    if (deleted) {
      this.index.remove(path);
    }
    return deleted;
  }

  public override clear(): void {
    super.clear();
    this.index.clear();
  }
}
