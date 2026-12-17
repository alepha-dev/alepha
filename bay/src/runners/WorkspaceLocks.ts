import { AlephaError } from "alepha";
/**
 * The runner's locks, in this process: a workspace held by one write job
 * alone or shared by read jobs, a read tree held by its readers, and each
 * project's mirror, taken for a fetch or a `git worktree` change. Every job,
 * and every removal (`bay runners workspace rm` reaches the daemon), goes
 * through this one Bay, so a restart releases them all, as a dead Bay
 * released Go Bay's file locks.
 */
export class WorkspaceLocks {
  protected readonly exclusive = new Set<string>();
  protected readonly shared = new Map<string, number>();
  protected readonly mutexes = new Map<string, Promise<void>>();

  /** Hold `key` alone, or answer undefined when anyone holds it. */
  public tryExclusive(key: string): (() => void) | undefined {
    if (this.exclusive.has(key) || (this.shared.get(key) ?? 0) > 0) {
      return undefined;
    }
    this.exclusive.add(key);
    return WorkspaceLocks.once(() => this.exclusive.delete(key));
  }

  /**
   * Share `key` with other readers, or answer undefined when a writer holds
   * it. `whileAlone` runs when no reader held it yet: the one moment a
   * reader may change what every reader sees.
   */
  public async tryShared(
    key: string,
    whileAlone?: () => Promise<void>,
  ): Promise<(() => void) | undefined> {
    if (this.exclusive.has(key)) return undefined;
    const alone = (this.shared.get(key) ?? 0) === 0;
    if (alone && whileAlone) {
      this.exclusive.add(key);
      try {
        await whileAlone();
      } finally {
        this.exclusive.delete(key);
      }
    }
    this.shared.set(key, (this.shared.get(key) ?? 0) + 1);
    return WorkspaceLocks.once(() => {
      const left = (this.shared.get(key) ?? 1) - 1;
      if (left > 0) this.shared.set(key, left);
      else this.shared.delete(key);
    });
  }

  public held(key: string): boolean {
    return this.exclusive.has(key) || (this.shared.get(key) ?? 0) > 0;
  }

  /** Take a mutex, waiting for it, until `signal` aborts. */
  public async mutex(key: string, signal?: AbortSignal): Promise<() => void> {
    for (;;) {
      const current = this.mutexes.get(key);
      if (!current) break;
      await Promise.race([
        current,
        new Promise<void>((_, reject) => {
          if (signal?.aborted)
            reject(new AlephaError(`${key} stayed locked by another job`));
          signal?.addEventListener("abort", () =>
            reject(new AlephaError(`${key} stayed locked by another job`)),
          );
        }),
      ]);
    }
    let release!: () => void;
    this.mutexes.set(key, new Promise<void>((resolve) => (release = resolve)));
    return WorkspaceLocks.once(() => {
      this.mutexes.delete(key);
      release();
    });
  }

  /** Take a mutex now, or answer undefined. */
  public tryMutex(key: string): (() => void) | undefined {
    if (this.mutexes.has(key)) return undefined;
    let release!: () => void;
    this.mutexes.set(key, new Promise<void>((resolve) => (release = resolve)));
    return WorkspaceLocks.once(() => {
      this.mutexes.delete(key);
      release();
    });
  }

  protected static once(fn: () => void): () => void {
    let done = false;
    return () => {
      if (done) return;
      done = true;
      fn();
    };
  }
}
