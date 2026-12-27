import { $inject } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider, type DurationLike } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { LeaseLostError } from "../errors/LeaseLostError.ts";
import { LockAcquireError } from "../errors/LockAcquireError.ts";
import { LockProvider } from "./LockProvider.ts";

/**
 * Runs a function while holding a key, over {@link LockProvider}.
 *
 * `$lock` guards a whole handler, for a duration fixed in advance. A lease is
 * taken anywhere in a method, on any key, and is renewed for as long as the
 * function runs, so a short `ttl` frees the key soon after a crash without
 * cutting a long run.
 *
 * ```ts
 * class Imports {
 *   leases = $inject(LeaseProvider);
 *
 *   async run(accountId: string) {
 *     await this.leases.run(`import:${accountId}`, async (lease) => {
 *       // one caller at a time per account; `lease.signal` aborts if the
 *       // key is lost while this runs
 *     });
 *   }
 * }
 * ```
 *
 * Callers of one container queue here, first come first served, and only the
 * first of them contends for the key: a caller waiting on its own process
 * never polls. Between instances there is no order.
 *
 * A lease is not reentrant: taking a key inside a function that already holds
 * it waits for itself, until `wait` runs out.
 */
export class LeaseProvider {
  protected readonly lockProvider = $inject(LockProvider);
  protected readonly dateTimeProvider = $inject(DateTimeProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly log = $logger();

  /**
   * Delay before a contended key is tried again, doubled up to the maximum.
   */
  protected readonly minBackoffMs: number = 25;
  protected readonly maxBackoffMs: number = 500;

  /**
   * The callers of this container in line for each key, the first of them
   * holding it or contending for it.
   */
  protected readonly lines = new Map<string, LeaseTurn[]>();

  /**
   * Takes `key`, runs `fn`, and releases the key whether `fn` returned or
   * threw.
   *
   * `fn` is not interrupted when the lease is lost: `lease.signal` aborts, and
   * what to do about it is `fn`'s to decide.
   *
   * @throws LockAcquireError when the key is still held after `options.wait`.
   */
  public async run<T>(
    key: string,
    fn: (lease: Lease) => Promise<T> | T,
    options: LeaseOptions = {},
  ): Promise<T> {
    const lease = await this.acquire(key, options);
    try {
      return await fn(lease);
    } finally {
      await lease.release();
    }
  }

  /**
   * Takes `key` and leaves the release to the caller, for a hold that does not
   * end with a function. Prefer {@link run}: a lease nobody releases is
   * renewed for as long as the process lives.
   *
   * @throws LockAcquireError when the key is still held after `options.wait`.
   */
  public async acquire(
    key: string,
    options: LeaseOptions = {},
  ): Promise<Lease> {
    const ttlMs = this.toMs(options.ttl ?? [30, "seconds"]);
    const waitMs = this.toMs(options.wait ?? [30, "seconds"]);
    const deadline = this.dateTimeProvider.nowMillis() + waitMs;
    const turn = this.enqueue(key);
    try {
      if (!turn.first) {
        await this.waitTurn(key, turn, deadline, options.signal);
      }
      return await this.take(key, ttlMs, deadline, turn.leave, options);
    } catch (error) {
      turn.leave();
      throw error;
    }
  }

  protected toMs(duration: DurationLike): number {
    return this.dateTimeProvider.duration(duration).asMilliseconds();
  }

  /**
   * Joins the line for `key` in this container, at its end.
   */
  protected enqueue(key: string): LeaseTurn {
    const line = this.lines.get(key) ?? [];
    this.lines.set(key, line);
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    const turn: LeaseTurn = {
      first: line.length === 0,
      entered,
      enter: () => {
        turn.first = true;
        enter();
      },
      leave: () => {
        const index = line.indexOf(turn);
        if (index === -1) return;
        line.splice(index, 1);
        if (line.length === 0) this.lines.delete(key);
        else if (index === 0) line[0]!.enter();
      },
    };
    line.push(turn);
    return turn;
  }

  /**
   * Waits for the callers before this one, up to `deadline`.
   */
  protected async waitTurn(
    key: string,
    turn: LeaseTurn,
    deadline: number,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted();
    const remaining = deadline - this.dateTimeProvider.nowMillis();
    if (remaining <= 0) {
      throw new LockAcquireError({ lock: key });
    }
    const settled = new AbortController();
    try {
      await Promise.race([
        turn.entered,
        this.dateTimeProvider.wait(remaining, {
          signal: signal
            ? AbortSignal.any([signal, settled.signal])
            : settled.signal,
        }),
      ]);
    } finally {
      settled.abort();
    }
    signal?.throwIfAborted();
    if (!turn.first) {
      throw new LockAcquireError({ lock: key });
    }
  }

  /**
   * Contends with the other instances for the key itself.
   */
  protected async take(
    key: string,
    ttlMs: number,
    deadline: number,
    leave: () => void,
    options: LeaseOptions,
  ): Promise<Lease> {
    const id = this.crypto.randomUUID();
    let backoffMs = this.minBackoffMs;
    for (;;) {
      options.signal?.throwIfAborted();
      const now = this.dateTimeProvider.nowMillis();
      const value = await this.lockProvider.set(
        key,
        `${id},${this.dateTimeProvider.nowISOString()}`,
        true,
        ttlMs,
      );
      if (value.split(",")[0] === id) {
        return this.hold(key, id, ttlMs, now + ttlMs, leave, options);
      }
      const remaining = deadline - this.dateTimeProvider.nowMillis();
      if (remaining <= 0) {
        throw new LockAcquireError({ lock: key });
      }
      await this.dateTimeProvider.wait(Math.min(backoffMs, remaining), {
        signal: options.signal,
      });
      backoffMs = Math.min(backoffMs * 2, this.maxBackoffMs);
    }
  }

  /**
   * The lease of a key just taken, renewed until it is released or lost.
   *
   * `expiresAt` is counted from before each request, so this side gives the
   * lease up no later than the backend does. It is what tells a lease is lost
   * when the backend cannot be reached, or does not answer.
   */
  protected hold(
    key: string,
    id: string,
    ttlMs: number,
    expiresAt: number,
    leave: () => void,
    options: LeaseOptions,
  ): Lease {
    const lost = new AbortController();
    let released: Promise<void> | undefined;
    let renewing = false;

    const lose = () => {
      if (released || lost.signal.aborted) return;
      this.dateTimeProvider.clearInterval(interval);
      this.log.warn(`Lease on '${key}' lost before its release`);
      lost.abort(new LeaseLostError({ lock: key }));
      // The key is anybody's now, the next caller here included.
      leave();
    };

    const renew = async () => {
      const now = this.dateTimeProvider.nowMillis();
      if (now >= expiresAt) return lose();
      if (renewing) return;
      renewing = true;
      try {
        if (await this.lockProvider.renewIfOwner(key, id, ttlMs)) {
          expiresAt = now + ttlMs;
        } else {
          lose();
        }
      } catch (error) {
        this.log.warn(`Lease on '${key}' could not be renewed`, error);
      } finally {
        renewing = false;
      }
    };

    const interval = this.dateTimeProvider.createInterval(
      renew,
      options.renewEvery ?? [Math.max(1, Math.floor(ttlMs / 3)), "millisecond"],
      true,
    );

    const release = async () => {
      this.dateTimeProvider.clearInterval(interval);
      try {
        // Only while it is still ours: an expired key may have a new holder.
        await this.lockProvider.delIfOwner(key, id);
      } catch (error) {
        this.log.warn(
          `Lease on '${key}' could not be released (it will expire)`,
          error,
        );
      } finally {
        leave();
      }
    };

    return {
      key,
      id,
      signal: lost.signal,
      release: () => (released ??= release()),
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * A caller's place in its container's line for a key.
 */
interface LeaseTurn {
  /**
   * Nobody is before this caller any more: the key is its to contend for.
   */
  first: boolean;

  /**
   * Resolves when `first` turns true.
   */
  readonly entered: Promise<void>;
  readonly enter: () => void;

  /**
   * Gives the place up, held or not, and lets the next caller in.
   */
  readonly leave: () => void;
}

/**
 * A key held by {@link LeaseProvider}.
 */
export interface Lease {
  readonly key: string;

  /**
   * The owner id written on the key, one per lease.
   */
  readonly id: string;

  /**
   * Aborts, with a `LeaseLostError`, when the lease ends before its release:
   * from then on another caller may hold the key. It never aborts on a normal
   * release.
   */
  readonly signal: AbortSignal;

  /**
   * Lets the key go, if it is still held. Never throws, and a second call does
   * nothing.
   */
  release(): Promise<void>;
}

/**
 * Options for {@link LeaseProvider}.
 */
export interface LeaseOptions {
  /**
   * How long to wait for a held key before `LockAcquireError`. `0` tries once.
   *
   * @default [30, "seconds"]
   */
  wait?: DurationLike;

  /**
   * How long the key outlives its last renewal: what a crashed holder blocks
   * the others for. It does not limit how long the function may run.
   *
   * @default [30, "seconds"]
   */
  ttl?: DurationLike;

  /**
   * How often the key is renewed. Keep it well under `ttl`.
   *
   * @default a third of `ttl`
   */
  renewEvery?: DurationLike;

  /**
   * Stops waiting for the key: the call rejects with the signal's reason. It
   * has no effect once the lease is held.
   */
  signal?: AbortSignal;
}
