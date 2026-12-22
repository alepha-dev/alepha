/**
 * What was computed from a commit, kept by its sha: a commit never changes,
 * so an answer is good for good and only the room it takes bounds it. The
 * least recently read goes first; a computation that failed is not kept.
 *
 * It holds no access check: whoever reads it has passed the repository's.
 */
export class CodeShaCache<T> {
  protected readonly entries = new Map<string, Promise<T>>();
  protected readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  public forget(key: string): void {
    this.entries.delete(key);
  }

  public get(key: string, compute: () => Promise<T>): Promise<T> {
    const known = this.entries.get(key);
    if (known) {
      this.entries.delete(key);
      this.entries.set(key, known);
      return known;
    }
    const made = compute();
    this.entries.set(key, made);
    made.catch(() => {
      if (this.entries.get(key) === made) this.entries.delete(key);
    });
    if (this.entries.size > this.max) {
      this.entries.delete(this.entries.keys().next().value!);
    }
    return made;
  }
}
