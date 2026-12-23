import { MemoryPathIndex } from "./MemoryPathIndex.ts";

/**
 * The files of a `MemoryFileSystemProvider` (path -> content): a `Map` that
 * also knows which paths have a file beneath them.
 *
 * The map keeps the index itself, rather than the provider's methods, because
 * the map is public: a test or a subclass that writes to it directly is
 * indexed like any other write.
 */
export class MemoryFileMap extends Map<string, Uint8Array> {
  protected readonly index = new MemoryPathIndex();

  // No initial entries: `Map` would add them before the index exists.
  constructor() {
    super();
  }

  /**
   * Whether a file is stored beneath `path`, at any depth.
   */
  public hasBelow(path: string): boolean {
    return this.index.hasBelow(path);
  }

  public override set(path: string, content: Uint8Array): this {
    if (!this.has(path)) {
      this.index.add(path);
    }
    return super.set(path, content);
  }

  // The engine's own versions insert without calling `set`.
  public override getOrInsert(path: string, content: Uint8Array): Uint8Array {
    return this.getOrInsertComputed(path, () => content);
  }

  public override getOrInsertComputed(
    path: string,
    compute: (path: string) => Uint8Array,
  ): Uint8Array {
    const existing = this.get(path);
    if (existing !== undefined) {
      return existing;
    }
    const content = compute(path);
    this.set(path, content);
    return content;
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
