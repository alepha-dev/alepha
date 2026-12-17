import { $inject } from "alepha";
import { DateTimeProvider, type Interval } from "alepha/datetime";
import { LockProvider } from "alepha/lock";
import { $logger } from "alepha/logger";
import { ServiceUnavailableError } from "alepha/server";

/**
 * Per-repository write lock backed by {@link LockProvider} (#Q5377, #E219).
 *
 * Uses `RedisLockProvider` when `REDIS_URL` is configured (production VPS)
 * and `MemoryLockProvider` in development and unit tests. Acquires with a
 * bounded wait + exponential backoff (answering HTTP 503 on timeout), renews
 * the lease atomically with {@link LockProvider.renewIfOwner} on a heartbeat
 * interval, and releases with {@link LockProvider.delIfOwner}.
 */
export class GitRepoLock {
  public static readonly DEFAULT_TTL_MS = 30_000;
  public static readonly DEFAULT_WAIT_MS = 30_000;
  public static readonly INITIAL_BACKOFF_MS = 25;
  public static readonly MAX_BACKOFF_MS = 500;

  /**
   * Default wait ceiling when callers omit `options.waitMs`.
   */
  public waitMs = GitRepoLock.DEFAULT_WAIT_MS;

  protected readonly locks = $inject(LockProvider);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly log = $logger();

  /**
   * Lock key for one bare repository ref.
   */
  public keyOf(ref: string): string {
    return `git:repo:${ref}`;
  }

  /**
   * Acquire the write lock for `ref`, waiting with exponential backoff up to
   * `waitMs`. Throws {@link ServiceUnavailableError} (503) on timeout.
   */
  public async acquire(
    ref: string,
    options: GitRepoLockOptions = {},
  ): Promise<GitRepoLease> {
    const ttlMs = options.ttlMs ?? GitRepoLock.DEFAULT_TTL_MS;
    const waitMs = options.waitMs ?? this.waitMs;
    const heartbeatMs =
      options.heartbeatMs ?? Math.max(50, Math.floor(ttlMs / 3));
    const key = this.keyOf(ref);
    const ownerId = crypto.randomUUID();
    const deadline = this.dt.nowMillis() + waitMs;

    let backoffMs = GitRepoLock.INITIAL_BACKOFF_MS;
    for (;;) {
      if (options.signal?.aborted) {
        throw new ServiceUnavailableError(
          "Repository lock acquisition was aborted.",
        );
      }
      const value = `${ownerId},${this.dt.nowMillis() + ttlMs}`;
      const result = await this.locks.set(key, value, true, ttlMs);
      const sep = result.indexOf(",");
      const holder = sep === -1 ? result : result.slice(0, sep);
      if (holder === ownerId) {
        return this.createLease(key, ownerId, ttlMs, heartbeatMs);
      }

      const remaining = deadline - this.dt.nowMillis();
      if (remaining <= 0) {
        throw new ServiceUnavailableError(
          "Repository is busy with another write operation. Retry shortly.",
        );
      }
      await this.dt.wait(Math.min(backoffMs, remaining), {
        signal: options.signal,
      });
      backoffMs = Math.min(backoffMs * 2, GitRepoLock.MAX_BACKOFF_MS);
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

  protected createLease(
    key: string,
    ownerId: string,
    ttlMs: number,
    heartbeatMs: number,
  ): GitRepoLease {
    let released = false;
    let renewing = false;
    const interval: Interval = this.dt.createInterval(
      () => {
        if (released || renewing) return;
        renewing = true;
        this.locks
          .renewIfOwner(key, ownerId, ttlMs)
          .then((ok) => {
            if (!ok && !released) {
              this.log.warn("Lost repository lock lease before release", {
                key,
              });
              this.dt.clearInterval(interval);
            }
          })
          .catch((error) => {
            this.log.warn("Failed to renew repository lock lease", {
              key,
              error: error instanceof Error ? error.message : String(error),
            });
          })
          .finally(() => {
            renewing = false;
          });
      },
      [heartbeatMs, "millisecond"],
      true,
    );

    const release = async (): Promise<void> => {
      if (released) return;
      released = true;
      this.dt.clearInterval(interval);
      await this.locks.delIfOwner(key, ownerId).catch((error) => {
        this.log.warn("Failed to release repository lock", {
          key,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    };

    return { key, ownerId, release };
  }
}

export interface GitRepoLockOptions {
  ttlMs?: number;
  waitMs?: number;
  heartbeatMs?: number;
  signal?: AbortSignal;
}

export interface GitRepoLease {
  readonly key: string;
  readonly ownerId: string;
  release(): Promise<void>;
}
