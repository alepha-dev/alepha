import { $inject } from "alepha";
import { type Lease, LeaseProvider, LockAcquireError } from "alepha/lock";
import { ServiceUnavailableError } from "alepha/server";

/**
 * Per-repository write lock: a lease of {@link LeaseProvider} (#Q5377, #E219,
 * #Q6416), shared by every replica when `REDIS_URL` is configured (the
 * production VPS), which waits a bounded time and answers HTTP 503 past it.
 */
export class GitRepoLock {
  public static readonly DEFAULT_TTL_MS = 30_000;
  public static readonly DEFAULT_WAIT_MS = 30_000;

  /**
   * Default wait ceiling when callers omit `options.waitMs`.
   */
  public waitMs = GitRepoLock.DEFAULT_WAIT_MS;

  protected readonly leases = $inject(LeaseProvider);

  /**
   * Lock key for one bare repository ref.
   */
  public keyOf(ref: string): string {
    return `git:repo:${ref}`;
  }

  /**
   * Acquire the write lock for `ref`, waiting up to `waitMs`. Throws
   * {@link ServiceUnavailableError} (503) on timeout.
   */
  public async acquire(
    ref: string,
    options: GitRepoLockOptions = {},
  ): Promise<Lease> {
    try {
      return await this.leases.acquire(this.keyOf(ref), {
        ttl: options.ttlMs ?? GitRepoLock.DEFAULT_TTL_MS,
        wait: options.waitMs ?? this.waitMs,
        renewEvery: options.heartbeatMs,
        signal: options.signal,
      });
    } catch (error) {
      if (options.signal?.aborted) {
        throw new ServiceUnavailableError(
          "Repository lock acquisition was aborted.",
        );
      }
      if (error instanceof LockAcquireError) {
        throw new ServiceUnavailableError(
          "Repository is busy with another write operation. Retry shortly.",
        );
      }
      throw error;
    }
  }

  /**
   * Run `fn` while holding the exclusive write lock for `ref`.
   */
  public async withLock<T>(
    ref: string,
    fn: () => Promise<T>,
    options: GitRepoLockOptions = {},
  ): Promise<T> {
    const lease = await this.acquire(ref, options);
    try {
      return await fn();
    } finally {
      await lease.release();
    }
  }
}

export interface GitRepoLockOptions {
  ttlMs?: number;
  waitMs?: number;
  heartbeatMs?: number;
  signal?: AbortSignal;
}
