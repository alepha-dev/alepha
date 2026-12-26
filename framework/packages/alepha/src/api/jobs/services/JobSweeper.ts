import { $inject, $store, Alepha, AlephaError } from "alepha";
import { type DateTime, DateTimeProvider } from "alepha/datetime";
import { $logger, type LogEntry } from "alepha/logger";
import { DbEntityNotFoundError, type Repository } from "alepha/orm";

import type {
  JobExecutionEntity,
  JobStatus,
  jobExecutionEntity,
} from "../entities/jobExecutionEntity.ts";
import type { JobDispatchOptions } from "../providers/JobDispatcher.ts";
import type {
  JobClaimFence,
  JobRuntimeRegistration,
  SweepEntry,
} from "../providers/JobProvider.ts";
import { JobRetentionProvider } from "../providers/JobRetentionProvider.ts";
import { jobConfig } from "../schemas/jobConfigAtom.ts";

// -----------------------------------------------------------------------------------------------------------------

type JobExecutionRepository = Repository<typeof jobExecutionEntity.schema>;

export interface JobSweeperHost {
  getExecutions: () => JobExecutionRepository;
  getJobs: () => Map<string, JobRuntimeRegistration>;
  getAbortControllers: () => Map<string, AbortController>;
  isStopping: () => boolean;
  getMaxOptimisticDelayMs: () => number;
  getSweepTable: () => SweepEntry[];
  crashThresholdMs: (registration: JobRuntimeRegistration) => number;
  guardedUpdate: (
    executionId: string,
    fromStatuses: JobStatus[],
    patch: Parameters<JobExecutionRepository["updateById"]>[1],
    label: string,
    fence?: JobClaimFence,
  ) => Promise<boolean>;
  dropOrKeep: (
    executionId: string,
    statuses: JobStatus[],
    fence: JobClaimFence | undefined,
    patch: Parameters<JobExecutionRepository["updateById"]>[1],
    label: string,
  ) => Promise<boolean>;
  handleFailure: (
    executionId: string,
    registration: JobRuntimeRegistration,
    attempt: number,
    error: Error,
    logs?: LogEntry[],
    fence?: JobClaimFence,
  ) => Promise<void>;
  dispatch: (
    jobName: string,
    executionId: string,
    options?: JobDispatchOptions,
  ) => Promise<void>;
  /**
   * How a dispatch travels, see `JobDispatcher.kind`.
   */
  dispatchKind: () => "queue" | "direct";
  /**
   * Whether this process holds the execution, waiting for a free slot.
   */
  holds: (executionId: string) => boolean;
}

/**
 * How far the queue got, read across every replica. All in epoch ms.
 */
export interface QueueProgress {
  /**
   * The last claim, `0` for none.
   */
  claimedAt: number;
  /**
   * The latest dispatch among the claimed rows, `0` for none.
   */
  newestDispatch: number;
  /**
   * The earliest dispatch among the rows running now, `Infinity` for none.
   */
  oldestRunning: number;
}

// -----------------------------------------------------------------------------------------------------------------

/**
 * Background reconciliation sweep, crash recovery, and scheduled promotion
 * for {@link JobProvider}.
 *
 * Receives state and callbacks through {@link JobSweeperHost} so there is no
 * circular DI and subclasses overriding `sweepTable()`, `executions`, or
 * `dispatch()` keep working transparently.
 */
export class JobSweeper {
  protected readonly alepha = $inject(Alepha);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly config = $store(jobConfig);
  protected readonly retention = $inject(JobRetentionProvider);
  protected readonly log = $logger();

  /**
   * What a sweep read loads: the columns its three actions use, and nothing
   * else. `steps` above all: every due `scheduled` row is a candidate for
   * `promote-due`, a sleeping run is exactly that, and its `steps` may hold
   * up to `jobConfig.stepsMaxBytes`; a full batch of them would be about
   * 100 MB in one tick, on a runtime with 128 MB. `payload` and `logs` go
   * for the same reason.
   */
  protected readonly sweepColumns = [
    "id",
    "jobName",
    "status",
    "attempt",
    "startedAt",
    "updatedAt",
    "redispatchCount",
  ] as const;

  /**
   * The last delivery this process claimed, and the latest dispatch time
   * among all of them, in epoch ms. What {@link isQueueBehind} reads.
   */
  protected lastDelivery?: { claimedAt: number; dispatchedAt: number };
  protected newestDispatchDelivered = 0;

  /**
   * Note a delivery that led to a claim.
   */
  public delivered(
    exec: Pick<JobExecutionEntity, "createdAt" | "scheduledAt">,
  ): void {
    const dispatchedAt = this.dispatchedAt(exec);
    this.lastDelivery = { claimedAt: this.dt.nowMillis(), dispatchedAt };
    this.newestDispatchDelivered = Math.max(
      this.newestDispatchDelivered,
      dispatchedAt,
    );
  }

  /**
   * When a row was first handed to the dispatcher, in epoch ms: when it fell
   * due for one that was delayed or is retrying, at its creation otherwise.
   */
  protected dispatchedAt(
    exec: Pick<JobExecutionEntity, "createdAt" | "scheduledAt">,
  ): number {
    return Math.max(
      Date.parse(exec.createdAt),
      exec.scheduledAt ? Date.parse(exec.scheduledAt) : 0,
    );
  }

  public async sweep(host: JobSweeperHost): Promise<void> {
    if (host.isStopping()) return;
    this.log.trace("Starting job sweep");
    const now = this.dt.now();

    // Each phase is contained independently: one failing phase (or one bad
    // row inside it) must not skip the others until the next tick, which is
    // 15 minutes away by default.
    for (const entry of host.getSweepTable()) {
      await this.sweepPhase(entry.label, () =>
        this.runSweepEntry(host, entry, now),
      );
    }
  }

  /**
   * The sweep's recovery table: one entry per status the sweep may act on.
   *
   * Two rules keep the entries honest, and both are visible here rather than
   * spread across three methods:
   *
   * - **The statuses are disjoint.** No row can be claimed by two entries in
   *   one tick. `ok`, `error` and `cancelled` appear nowhere, which is what
   *   makes "the sweep never touches a terminal row" a property of the table
   *   instead of an accident.
   * - **One clock.** Staleness is `updatedAt`, the same value the lease
   *   heartbeat renews, never `createdAt`.
   */
  public sweepTable(host: JobSweeperHost): SweepEntry[] {
    // Read at most once per sweep, and only when a stale row asks for it.
    let progress: Promise<QueueProgress> | undefined;
    const readProgress = () => (progress ??= this.queueProgress(host));

    return [
      {
        label: "promote-due",
        status: "scheduled",
        // Oldest due first, so a backlog is served in the order it fell due.
        orderBy: { column: "scheduledAt", direction: "asc" },
        // Due when its own scheduledAt has arrived.
        where: (where, now) => {
          where.scheduledAt = { lte: now.toISOString() };
        },
        act: (exec) => this.promoteDue(host, exec),
      },
      {
        label: "redispatch-stale",
        status: "pending",
        // Longest untouched first, the same clock the phase measures
        // staleness with, and the ordering `recover-crashed` already uses.
        orderBy: { column: "updatedAt", direction: "asc" },
        // Pending and untouched for `staleThreshold`: the delivery was lost,
        // or a queue is that far behind (see `isQueueBehind`). A row waiting
        // for a slot in direct mode is renewed by the process that holds it.
        // `updatedAt` is the clock, and the (status, updatedAt) index serves
        // both the bound and the order.
        where: (where, now) => {
          where.updatedAt = {
            lte: now
              .subtract(this.config.staleThreshold, "millisecond")
              .toISOString(),
          };
        },
        claims: (exec) => !host.holds(exec.id),
        act: async (exec) =>
          this.redispatchStale(host, exec, {
            waiting: await this.isQueueBehind(host, exec, readProgress),
          }),
      },
      {
        label: "recover-crashed",
        status: "running",
        // No SQL bound: the lease length is per job, so the threshold cannot
        // be expressed as one comparison across the whole result set.
        where: () => {},
        // Ordering by `updatedAt` ascending makes the batch bound safe:
        // `updatedAt` is the value the lease heartbeat renews, so the oldest
        // lease sorts first and a bounded batch is exactly the rows most
        // likely to be crashed. A live job renews and sorts itself to the
        // back.
        orderBy: { column: "updatedAt", direction: "asc" },
        claims: (exec, registration, now) => {
          if (host.getAbortControllers().has(exec.id)) return false; // alive here
          // The lease is whichever is fresher: the claim (startedAt) or the
          // last heartbeat (updatedAt). A legitimately long-running job on
          // another instance keeps renewing; only a stale lease is a crash.
          const lastAliveMs = Math.max(
            exec.startedAt ? new Date(exec.startedAt).getTime() : 0,
            exec.updatedAt ? new Date(exec.updatedAt).getTime() : 0,
          );
          if (lastAliveMs === 0) return false;
          return (
            now.valueOf() - lastAliveMs > host.crashThresholdMs(registration)
          );
        },
        act: (exec, registration) =>
          this.recoverCrashed(host, exec, registration),
      },
    ];
  }

  /**
   * Run one entry of the sweep table: read the rows it owns, drop the ones
   * its own predicate rejects, and act on the rest. Per-row containment lives
   * in the actions, so one unrecoverable row cannot strand the others.
   */
  public async runSweepEntry(
    host: JobSweeperHost,
    entry: SweepEntry,
    now: DateTime,
  ): Promise<void> {
    const executions = host.getExecutions();
    const jobs = host.getJobs();
    const where = executions.createQueryWhere();
    where.status = { eq: entry.status };
    entry.where(where, now);

    const limit = Math.max(1, this.config.sweepBatchSize);
    const rows = (await executions.findMany({
      where,
      limit,
      columns: [...this.sweepColumns],
      ...(entry.orderBy ? { orderBy: entry.orderBy } : {}),
    })) as JobExecutionEntity[];

    if (rows.length >= limit) {
      // A full batch means a backlog. Say so rather than leaving it to be
      // inferred from a graph: from the outside a bounded sweep that is
      // behind looks exactly like one that is up to date.
      this.log.info(
        `Sweep phase '${entry.label}' filled its batch (${rows.length}/${limit}); the remainder waits for the next tick`,
      );
    }

    for (const exec of rows) {
      const registration = jobs.get(exec.jobName);
      if (!registration) continue;
      if (entry.claims && !entry.claims(exec, registration, now)) continue;
      await entry.act(exec, registration);
    }
  }

  /**
   * Whether the queue has not reached this row yet, rather than lost it.
   *
   * No broker says which messages it still holds, so this reads what comes
   * out of it: a queue serves its messages in order, so while it still serves
   * ones dispatched before this row's last dispatch, the row is behind them.
   * Once it has delivered a later one, it has passed the row.
   *
   * Always `false` in direct mode, where nothing sits between the dispatcher
   * and the claim, and on a queue that served nothing since the row's last
   * dispatch: a stopped consumer looks the same as an empty queue from here.
   */
  protected async isQueueBehind(
    host: JobSweeperHost,
    exec: JobExecutionEntity,
    readProgress: () => Promise<QueueProgress>,
  ): Promise<boolean> {
    if (host.dispatchKind() !== "queue") {
      return false;
    }
    const lastDispatch = Date.parse(exec.updatedAt);
    if (this.newestDispatchDelivered > lastDispatch) {
      return false;
    }
    if (this.lastDelivery && this.lastDelivery.claimedAt >= lastDispatch) {
      return true;
    }
    const progress = await readProgress();
    if (progress.newestDispatch > lastDispatch) {
      return false;
    }
    return (
      progress.claimedAt >= lastDispatch ||
      progress.oldestRunning <= lastDispatch
    );
  }

  /**
   * What the queue serves, read from the rows: the sweep may run in a process
   * that consumes nothing (a cron isolate, a replica with no worker), whose
   * own deliveries say nothing.
   */
  protected async queueProgress(host: JobSweeperHost): Promise<QueueProgress> {
    const jobNames = [...host.getJobs().entries()]
      .filter(([, registration]) => registration.kind === "queue")
      .map(([name]) => name);
    const limit = Math.max(1, this.config.sweepBatchSize);
    const columns = [
      "id",
      "jobName",
      "createdAt",
      "updatedAt",
      "scheduledAt",
      "startedAt",
    ] as const;
    const [claimed, running] = (await Promise.all([
      // Rows past their claim only: a retry waits as `scheduled` or `pending`
      // with the `startedAt` of the attempt before.
      host.getExecutions().findMany({
        where: {
          jobName: { inArray: jobNames },
          status: { inArray: ["running", "ok", "error", "cancelled"] },
          startedAt: { isNotNull: true },
        },
        orderBy: { column: "startedAt", direction: "desc" },
        limit,
        columns: [...columns],
      }),
      host.getExecutions().findMany({
        where: {
          jobName: { inArray: jobNames },
          status: { eq: "running" },
        },
        orderBy: { column: "createdAt", direction: "asc" },
        limit,
        columns: [...columns],
      }),
    ])) as [JobExecutionEntity[], JobExecutionEntity[]];

    const progress: QueueProgress = {
      claimedAt: 0,
      newestDispatch: 0,
      oldestRunning: Number.POSITIVE_INFINITY,
    };
    for (const row of claimed) {
      progress.claimedAt = Math.max(
        progress.claimedAt,
        Date.parse(row.startedAt!),
      );
      progress.newestDispatch = Math.max(
        progress.newestDispatch,
        this.dispatchedAt(row),
      );
    }
    const now = this.dt.nowMillis();
    for (const row of running) {
      const registration = host.getJobs().get(row.jobName);
      const idleMs = now - Date.parse(row.updatedAt);
      // A lapsed lease is a crash, which serves nothing.
      if (!registration || idleMs > host.crashThresholdMs(registration)) {
        continue;
      }
      progress.oldestRunning = Math.min(
        progress.oldestRunning,
        this.dispatchedAt(row),
      );
    }
    return progress;
  }

  /**
   * Sweep action for `redispatch-stale`: a `pending` row nobody claimed, so
   * the dispatch was lost. Re-dispatch it, but count the attempts.
   *
   * `waiting` says the queue is still busy with earlier messages: the row is
   * dispatched again all the same, since its message may be lost too, but the
   * attempt is not counted, or a long backlog would end rows it had yet to
   * reach. A second message for a row costs one failed claim.
   */
  public async redispatchStale(
    host: JobSweeperHost,
    exec: JobExecutionEntity,
    options: { waiting?: boolean } = {},
  ): Promise<void> {
    const count = exec.redispatchCount ?? 0;
    if (options.waiting && this.config.maxRedispatch === 0) {
      return;
    }
    if (!options.waiting && count >= this.config.maxRedispatch) {
      this.log.warn(
        `Job '${exec.jobName}' (${exec.id}) was never claimed after ${count} re-dispatch(es), marking it errored`,
      );
      const registration = host.getJobs().get(exec.jobName);
      if (
        !registration ||
        this.retention.records(registration.retention, "error")
      ) {
        await host.guardedUpdate(
          exec.id,
          ["pending"],
          {
            status: "error",
            error: `Never claimed after ${count} sweep re-dispatch(es) (jobConfig.maxRedispatch)`,
            completedAt: this.dt.nowISOString(),
            key: null,
          },
          "redispatch-exhausted",
          { attempt: exec.attempt, startedAt: exec.startedAt },
        );
      } else {
        await host.dropOrKeep(
          exec.id,
          ["pending"],
          { attempt: exec.attempt, startedAt: exec.startedAt },
          {
            status: "error",
            error: `Never claimed after ${count} sweep re-dispatch(es) (jobConfig.maxRedispatch)`,
            completedAt: this.dt.nowISOString(),
            key: null,
          },
          "redispatch-exhausted",
        );
      }
      await this.alepha.events.emit(
        "job:error",
        {
          name: exec.jobName,
          error: new AlephaError(
            `Never claimed after ${count} sweep re-dispatch(es)`,
          ),
          executionId: exec.id,
        },
        { catch: true },
      );
      return;
    }

    // Count first: a re-dispatch we cannot record is one we must not make,
    // or the cap above is unreachable. A row that left `pending` in the
    // meantime was claimed by someone, and needs no help from us.
    const bumped = await host
      .getExecutions()
      .updateMany(
        { id: { eq: exec.id }, status: { eq: "pending" } },
        { redispatchCount: options.waiting ? count : count + 1 },
      );
    if (bumped.length === 0) {
      this.log.trace(
        `Sweep: skipping ${exec.jobName} (${exec.id}), no longer pending`,
      );
      return;
    }

    await this.dispatchSafe(host, exec.jobName, exec.id);
  }

  /**
   * Sweep action for `recover-crashed`: the instance that claimed this row is
   * gone, so fail it here and let the retry policy decide what happens next.
   */
  public async recoverCrashed(
    host: JobSweeperHost,
    exec: JobExecutionEntity,
    registration: JobRuntimeRegistration,
  ): Promise<void> {
    this.log.warn(
      `Sweep: marking crashed ${exec.jobName} (${exec.id}) as failed`,
    );
    // The when, in the message itself: a killed isolate reports nothing, so
    // this line is the whole record of a run that died, and "assumed crashed"
    // alone could not say whether it died at start or an hour in (#Q2344).
    // Still a plain `Error` with a fixed prefix: a sigil fingerprints on the
    // error's name and throw site, never its message, so the timestamps do
    // not split one recurring crash into many groups, while a new name would.
    // alepha-allow no-bare-error: plain Error preserves Sigil crash-group fingerprinting on error name
    const error = new Error(
      `Execution assumed crashed (recovered by sweep): started ${exec.startedAt ?? "never"}, lease last renewed ${exec.updatedAt}, no renewal within ${Math.round(host.crashThresholdMs(registration) / 1000)}s`,
    );
    // Per-row containment: one unrecoverable row must not strand the
    // remaining crashed executions until the next tick.
    try {
      // Fenced on the values just read: a worker that re-claimed the row
      // between the sweep's read and this write is left alone.
      await host.handleFailure(
        exec.id,
        registration,
        exec.attempt,
        error,
        undefined,
        { attempt: exec.attempt, startedAt: exec.startedAt },
      );
    } catch (e) {
      this.log.error(`Sweep failed to recover crashed execution ${exec.id}`, {
        error: e,
      });
    }
  }

  protected async sweepPhase(
    label: string,
    phase: () => Promise<void>,
  ): Promise<void> {
    try {
      await phase();
    } catch (error) {
      this.log.error(`Sweep phase '${label}' failed`, { error });
    }
  }

  /**
   * Sweep action for `promote-due`: promote a due `scheduled` row to
   * `pending` and dispatch. Guarded like `dispatchScheduled`, on the status
   * and on `scheduledAt <= now`: a concurrent `cancel()` between the sweep's
   * read and this write must win, not be resurrected, and a row that ran and
   * parked itself again in between (a retry backoff, `reschedule()`, a
   * sleep) is no longer due. A failure on one row must not abort the rest of
   * the sweep tick.
   */
  public async promoteDue(
    host: JobSweeperHost,
    exec: {
      id: string;
      jobName: string;
    },
  ): Promise<void> {
    try {
      await host.getExecutions().updateOne(
        {
          id: { eq: exec.id },
          status: { eq: "scheduled" },
          scheduledAt: { lte: this.dt.nowISOString() },
        },
        { status: "pending" },
      );
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) {
        this.log.trace(
          `Sweep: skipping ${exec.jobName} (${exec.id}), no longer scheduled and due`,
        );
        return;
      }
      this.log.warn(`Sweep failed to promote ${exec.jobName} (${exec.id})`, {
        error,
      });
      return;
    }
    await this.dispatchSafe(host, exec.jobName, exec.id);
  }

  public async dispatchSafe(
    host: JobSweeperHost,
    jobName: string,
    executionId: string,
    options?: JobDispatchOptions,
  ): Promise<void> {
    try {
      await host.dispatch(jobName, executionId, options);
    } catch (e) {
      // Containment, not silence: the row keeps its own `scheduledAt` and
      // the sweep is still the backstop, so a dispatch that could not be
      // arranged costs latency, never an execution.
      this.log.warn(`Failed to dispatch ${jobName} (${executionId})`, e);
    }
  }

  /**
   * Move a row from `scheduled` -> `pending` and dispatch it.
   * Used by the optimistic retry/delay timer. If the sweep has already moved
   * the row, or another worker has claimed it, the UPDATE guard fails silently.
   * The `scheduledAt <= now` condition keeps a stray early timer (clock skew,
   * timer overflow) from promoting a row ahead of schedule.
   */
  public async dispatchScheduled(
    host: JobSweeperHost,
    jobName: string,
    executionId: string,
  ): Promise<void> {
    if (host.isStopping()) return;
    const executions = host.getExecutions();
    try {
      await executions.updateOne(
        {
          id: { eq: executionId },
          status: { eq: "scheduled" },
          scheduledAt: { lte: this.dt.nowISOString() },
        },
        { status: "pending" },
      );
    } catch {
      // Either the row already transitioned (sweep ran, another worker
      // claimed it), or the timer fired a millisecond EARLY: timers run on
      // the monotonic loop clock while `scheduledAt` is compared with the
      // wall clock, and the two disagree by a millisecond often enough that
      // a 10 ms retry backoff used to strand its row until the next sweep.
      // Re-arm for the remainder when the row is still waiting for us.
      const row = await executions.findById(executionId).catch(() => undefined);
      if (row?.status === "scheduled" && row.scheduledAt) {
        const remaining =
          new Date(row.scheduledAt).getTime() - this.dt.nowMillis();
        if (remaining <= host.getMaxOptimisticDelayMs()) {
          this.dt.createTimeout(
            () => {
              void this.dispatchScheduled(host, jobName, executionId);
            },
            Math.max(1, remaining),
          );
        }
      }
      return;
    }
    await this.dispatchSafe(host, jobName, executionId);
  }
}
