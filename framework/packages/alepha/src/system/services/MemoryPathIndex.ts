/**
 * Counts, for every path, the stored entries that lie beneath it, so asking
 * whether a directory is implied by what it holds needs no scan.
 *
 * Paths are read as they are given, with no normalization: `a` is above every
 * key that starts with `a/`, and nothing else.
 */
export class MemoryPathIndex {
  protected readonly counts = new Map<string, number>();

  /**
   * Counts one more entry under each of `path`'s parents.
   */
  public add(path: string): void {
    this.countAbove(path, 1);
  }

  /**
   * Counts one entry less under each of `path`'s parents.
   */
  public remove(path: string): void {
    this.countAbove(path, -1);
  }

  /**
   * Whether an entry lies beneath `path`. The path itself does not count.
   */
  public hasBelow(path: string): boolean {
    return this.counts.has(path);
  }

  public clear(): void {
    this.counts.clear();
  }

  protected countAbove(path: string, change: number): void {
    let index = path.indexOf("/");
    while (index >= 0) {
      const parent = path.slice(0, index);
      const count = (this.counts.get(parent) ?? 0) + change;
      if (count > 0) {
        this.counts.set(parent, count);
      } else {
        this.counts.delete(parent);
      }
      index = path.indexOf("/", index + 1);
    }
  }
}
