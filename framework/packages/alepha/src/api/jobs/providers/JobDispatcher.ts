/**
 * Abstract dispatcher for queued/direct job executions.
 *
 * The default implementation, {@link DirectJobDispatcher}, runs the handler
 * in-process after the caller's `push()` returns - fast and dependency-free.
 *
 * `AlephaApiJobsQueue` substitutes this with `JobQueueProvider`, which
 * publishes the executionId to `AlephaQueue` so a worker pool can consume
 * the work asynchronously.
 *
 * `JobProvider` resolves one of those two classes by name, so a custom
 * dispatcher takes the place of the one in use, ahead of the module:
 * ```ts
 * Alepha.create()
 *   .with({ provide: DirectJobDispatcher, use: MyCustomDispatcher })
 *   .with(AlephaApiJobs);
 * ```
 *
 * The `kind` getter is read by the `JobProvider.effectiveMode` accessor
 * and by the admin UI so users can see which dispatcher is currently active.
 */
export abstract class JobDispatcher {
  /**
   * Identifier for this dispatcher's effective mode. Reported to the admin
   * UI so operators can see whether `$job` is running in `queue` or
   * `direct` mode.
   */
  public abstract readonly kind: "queue" | "direct";

  /**
   * Hand off a single execution. The caller's `push()` awaits this so the
   * caller can be sure the dispatch has at least been initiated. Long-running
   * work must NOT be awaited here (use background scheduling instead), this
   * call should return as quickly as possible.
   */
  public abstract dispatch(
    jobName: string,
    executionId: string,
    options?: JobDispatchOptions,
  ): Promise<void>;

  /**
   * Whether this process still holds the execution, accepted and waiting for
   * its turn. The sweep leaves such a row alone: its delivery is late, not
   * lost. A dispatcher that hands its work to a broker cannot tell, and
   * answers `false`.
   */
  public holds(_executionId: string): boolean {
    return false;
  }

  /**
   * Optional batch dispatch. The default implementation loops, but
   * dispatchers backed by a real queue should override this to use the
   * provider's batch send (e.g. Cloudflare Queues `sendBatch`).
   *
   * `options` applies to the whole batch. `pushMany` passes none for the rows
   * to run now, and the delay of a batch of rows due at the same instant.
   */
  public async dispatchMany(
    items: Array<{ jobName: string; executionId: string }>,
    options?: JobDispatchOptions,
  ): Promise<void> {
    for (const item of items) {
      await this.dispatch(item.jobName, item.executionId, options);
    }
  }

  /**
   * Called when the app begins to stop: take no further message from the
   * broker. Nothing to do for a dispatcher that has none.
   */
  public stopReceiving(): void {}
}

/**
 * Per-dispatch options.
 */
export interface JobDispatchOptions {
  /**
   * Do not deliver this execution before `delaySeconds` from now.
   *
   * > `delaySeconds` is an optimisation. The outbox row's `scheduledAt` is
   * > the truth, and the sweep is the backstop. A backend that cannot honour
   * > a delay must **decline to enqueue** rather than enqueue immediately.
   *
   * That rule is the entire reason three backends at three capability levels
   * can share one interface with no `supports()` check anywhere in `$job`.
   *
   * "Decline" is not the same as "ignore". For a push transport, ignoring a
   * delay means **delivering now**, and for a retry that is strictly worse
   * than declining: declining leaves the row `scheduled` for the sweep,
   * while delivering now means zero backoff against a downstream that has
   * just failed.
   *
   * What each dispatcher does with it:
   *
   * - `DirectJobDispatcher` arms a local timer that promotes the row and
   *   then dispatches it. Exact on Node. **On Cloudflare Workers a timer
   *   armed after the response never fires**, so direct mode there cannot
   *   honour a delay at all and the retry keeps sweep granularity. Load
   *   `AlephaApiJobsQueue` if that matters.
   * - `JobQueueProvider` passes it to the backend, and falls back to the
   *   same local timer when the backend declines. Every backend that ships
   *   with Alepha honours a delay - Cloudflare Queues natively, Redis on a
   *   due-time sorted set, memory on a due timestamp - so that fallback is
   *   there for a custom one.
   *
   * Whatever happens, the row is `scheduled` with its own `scheduledAt`, so
   * nothing here can lose an execution: the worst case is that it waits for
   * the next sweep tick.
   */
  delaySeconds?: number;
}
