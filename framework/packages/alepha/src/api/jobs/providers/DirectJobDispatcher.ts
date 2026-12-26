import { $hook, $inject, Alepha } from "alepha";
import { BackgroundTaskProvider } from "alepha/background";
import { DateTimeProvider, type Interval } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { jobConfig } from "../schemas/jobConfigAtom.ts";
import { JobDispatcher, type JobDispatchOptions } from "./JobDispatcher.ts";
import { JobProvider } from "./JobProvider.ts";

/**
 * Default `JobDispatcher` for environments without `AlephaApiJobsQueue`.
 *
 * Runs `JobProvider.processExecution` in the background - the caller's
 * `push()` returns immediately while the handler continues to completion
 * in the same process. The DB outbox row is the durability guarantee:
 * if the process dies before the handler finishes, the next sweep tick
 * picks the row up and re-dispatches.
 *
 * Keeping the isolate alive past the HTTP response (Cloudflare Workers) vs.
 * relying on the event loop (Node/Vercel) is delegated to
 * {@link BackgroundTaskProvider.defer} - this dispatcher stays
 * platform-agnostic. The DB outbox row remains the durability guarantee: if
 * the process dies mid-handler, the next sweep re-dispatches.
 */
export class DirectJobDispatcher extends JobDispatcher {
  public readonly kind = "direct" as const;

  protected readonly alepha = $inject(Alepha);
  protected readonly background = $inject(BackgroundTaskProvider);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly log = $logger();

  // Lazy: resolved on first dispatch to break the JobProvider ↔ Dispatcher
  // injection cycle (JobProvider injects JobDispatcher to dispatch; we need
  // JobProvider to actually run executions).
  protected jobProviderRef?: JobProvider;
  protected getJobProvider(): JobProvider {
    if (!this.jobProviderRef) {
      this.jobProviderRef = this.alepha.inject(JobProvider);
    }
    return this.jobProviderRef;
  }

  /**
   * Executions accepted but not started yet.
   *
   * Unbounded on purpose: an entry is two strings, and dropping one would lose
   * a dispatch the caller was told had been accepted. The bound that matters is
   * on *concurrency*, below. If the process dies with items still queued, the
   * outbox rows are untouched and the next sweep re-dispatches them, which is
   * the same guarantee that already covered a handler dying mid-run.
   */
  protected readonly pending: Array<[jobName: string, executionId: string]> =
    [];

  /**
   * The ids in {@link pending}, so a dispatch of an execution already waiting
   * (the sweep of another replica, a start sweep) adds no second entry.
   */
  protected readonly pendingIds = new Set<string>();

  /**
   * Keeps the rows in {@link pending} fresh while a worker runs. See
   * {@link renewPending}.
   */
  protected renewal?: Interval;

  /**
   * Workers currently pulling from {@link pending}.
   */
  protected active = 0;

  /**
   * Those of {@link active} that are running an execution. The others were
   * started and have taken nothing yet: each still has one of
   * {@link pending} to take.
   */
  protected busy = 0;

  /**
   * Set once the app starts stopping, cleared when it starts again.
   *
   * Owned here, not read off `alepha.isStopping()`: `Alepha.stop()` resets
   * that in its `finally`, timed out or not, so when a run outlived the stop
   * the worker then started the next run on a stopped app. Not `!isStarted()` either, which
   * would strand what the start sweep dispatches before `started` is set.
   */
  protected stopping = false;

  protected readonly onStart = $hook({
    on: "start",
    priority: "first",
    handler: () => {
      this.stopping = false;
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    priority: "first",
    handler: () => {
      this.stopping = true;
    },
  });

  /**
   * Accept an execution and return immediately.
   *
   * Previously this deferred `processExecution` per call with nothing in
   * between, so a `pushMany` of a few thousand notifications started a few
   * thousand handlers at once and took the database pool down with it. Now the
   * work is queued and drained by a bounded pool.
   *
   * `delaySeconds` is honoured with a local timer that **promotes** the row
   * and only then dispatches it, which is what makes it safe across replicas:
   * the promotion is a guarded `scheduled -> pending` update, so exactly one
   * replica wins, and a replica that dies holding a timer leaves the row
   * untouched for the sweep. See {@link JobDispatchOptions.delaySeconds}.
   */
  public async dispatch(
    jobName: string,
    executionId: string,
    options?: JobDispatchOptions,
  ): Promise<void> {
    const delayMs = Math.max(0, (options?.delaySeconds ?? 0) * 1000);
    if (delayMs > 0) {
      this.getJobProvider().scheduleLocalPromotion(
        jobName,
        executionId,
        delayMs,
      );
      return;
    }
    if (!this.pendingIds.has(executionId)) {
      this.pendingIds.add(executionId);
      this.pending.push([jobName, executionId]);
    }
    this.ensureWorkers();
  }

  /**
   * Only while a worker is there to reach it: what a stop left in the list is
   * for the sweep to dispatch again.
   */
  public override holds(executionId: string): boolean {
    return this.active > 0 && this.pendingIds.has(executionId);
  }

  /**
   * Tell the other replicas that the rows waiting here are not lost.
   *
   * Their sweep sees only the database, where a `pending` row untouched for
   * `staleThreshold` reads as a lost delivery: it was dispatched again on
   * each tick, then ended as never claimed, after an hour of waiting behind
   * longer jobs. This process's own sweep asks {@link holds} instead.
   */
  protected async renewPending(): Promise<void> {
    if (this.stopping || this.pending.length === 0) {
      return;
    }
    try {
      await this.getJobProvider().renewPending(
        this.pending.map(([, executionId]) => executionId),
      );
    } catch (error) {
      this.log.warn(
        "Failed to renew the executions waiting for a slot, will retry next tick",
        { error },
      );
    }
  }

  /**
   * Three renewals per `staleThreshold`, so one that fails is not enough for
   * a row to read as lost.
   */
  protected startRenewal(): void {
    if (this.renewal) {
      return;
    }
    const { staleThreshold } = this.alepha.store.get(jobConfig);
    this.renewal = this.dt.createInterval(
      () => this.renewPending(),
      [Math.max(250, Math.floor(staleThreshold / 3)), "millisecond"],
      true,
    );
  }

  protected stopRenewal(): void {
    if (this.renewal) {
      this.dt.clearInterval(this.renewal);
      this.renewal = undefined;
    }
  }

  /**
   * Top the pool up to what the queue currently justifies.
   *
   * Called on every dispatch rather than once per drain cycle: a `pushMany`
   * enqueues one at a time, so a pool sized from the queue length at the first
   * dispatch would be a pool of one, and the whole blast would run serially,
   * bounded, but pointlessly slow.
   *
   * What the pool is for is the runs in progress plus the executions waiting:
   * sized on the waiting ones alone, an execution pushed beside a long run
   * waited for it to end.
   */
  protected ensureWorkers(): void {
    const limit = Math.max(
      1,
      this.alepha.store.get(jobConfig).directMaxConcurrency,
    );
    while (this.active < Math.min(limit, this.busy + this.pending.length)) {
      this.active++;
      // One deferred task per worker, so at most `limit` of them, not one per
      // execution. On Cloudflare the isolate is held open by `waitUntil`, and
      // handing it thousands of separate promises is its own problem.
      this.background.defer(() => this.worker());
    }
  }

  /**
   * Pulls until the queue is empty. Never rejects, a failed run is logged.
   */
  protected async worker(): Promise<void> {
    this.startRenewal();
    try {
      for (;;) {
        // Not once stop began: the drain awaits the runs already in flight,
        // so a run started now would be cut by the database closing. What
        // is left here is still `pending` in the outbox, for the sweep.
        if (this.stopping) {
          return;
        }
        const next = this.pending.shift();
        if (!next) {
          return;
        }
        const [jobName, executionId] = next;
        this.pendingIds.delete(executionId);
        this.busy++;
        try {
          await this.getJobProvider().processExecution(jobName, executionId);
        } catch (err) {
          this.log.warn(
            `Direct execution failed for '${jobName}' (sweep will retry)`,
            err,
          );
        } finally {
          this.busy--;
        }
      }
    } finally {
      this.active--;
      if (this.active === 0) {
        this.stopRenewal();
      }
      // A dispatch that landed between this worker's last empty `shift()` and
      // here would otherwise wait for the next unrelated dispatch to revive
      // the pool.
      if (this.pending.length > 0 && !this.stopping) {
        this.ensureWorkers();
      }
    }
  }
}
