import { $inject } from "alepha";
import { LeaseProvider, type Lease } from "alepha/lock";
import { $logger } from "alepha/logger";

/**
 * One at a time per conversation, across every replica (#Q6424): turns, log
 * frames, job ends, command acks and decisions of one chat session or one Job
 * session each run under a lease on its key.
 *
 * ⚠️ **It orders, it does not decide.** What must happen once is guarded in
 * the write itself (a conditional `UPDATE`), because a lease can be lost. So
 * work whose lease cannot be had, Redis being down or its holder stuck, runs
 * without it: a job's end dropped here would leave its answer running for
 * ever, since nothing says it twice. Inside one process it still waits its
 * turn: the services keep what they read of a turn in memory, where no
 * statement guards it.
 *
 * Not reentrant: work running under a key never asks for the same one.
 */
export class ChatSerializer {
  /**
   * How long work waits for its turn. Longer than {@link TTL_MS}, so the key
   * of a replica that died is free again before anybody gives up on it.
   */
  public static readonly WAIT_MS = 45_000;

  /**
   * How long a replica that died holds a conversation back.
   */
  public static readonly TTL_MS = 20_000;

  protected readonly leases = $inject(LeaseProvider);
  protected readonly log = $logger();

  /**
   * The work under way in this process, by the service it is for.
   */
  protected readonly running = new Map<object, Set<Promise<unknown>>>();

  /**
   * The last work of each key in this process, for the next one to follow.
   */
  protected readonly tails = new Map<string, Promise<unknown>>();

  public async run<T>(
    owner: object,
    key: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const work = this.inTurn(key, () => this.underLease(key, fn));
    const running = this.running.get(owner) ?? new Set();
    this.running.set(owner, running);
    running.add(work);
    try {
      return await work;
    } finally {
      running.delete(work);
    }
  }

  /**
   * Waits for the work `owner` has under way in this process (for specs).
   */
  public async settled(owner: object): Promise<void> {
    const running = this.running.get(owner);
    if (running) await Promise.allSettled(running);
  }

  /**
   * Runs `fn` once this process is done with the work asked before it for the
   * same key, whether that work failed or not.
   */
  protected async inTurn<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const before = this.tails.get(key);
    const work = before ? before.then(fn, fn) : fn();
    this.tails.set(key, work);
    try {
      return await work;
    } finally {
      if (this.tails.get(key) === work) this.tails.delete(key);
    }
  }

  protected async underLease<T>(key: string, fn: () => Promise<T>): Promise<T> {
    let lease: Lease | undefined;
    try {
      lease = await this.leases.acquire(`chat:${key}`, {
        ttl: ChatSerializer.TTL_MS,
        wait: ChatSerializer.WAIT_MS,
      });
    } catch (error) {
      this.log.warn("A chat session's work runs without its lease", {
        key,
        error,
      });
    }
    try {
      return await fn();
    } finally {
      await lease?.release();
    }
  }
}
