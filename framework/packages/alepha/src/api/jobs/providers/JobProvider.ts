import {
  $hook,
  $inject,
  $store,
  AbortedError,
  Alepha,
  AlephaError,
  type Infer,
  RuntimeRulesProvider,
  type ZType,
} from "alepha";
import { CryptoProvider } from "alepha/crypto";
import {
  type DateTime,
  DateTimeProvider,
  type DurationLike,
} from "alepha/datetime";
import { LockProvider } from "alepha/lock";
import { $logger, LogBufferProvider, type LogEntry } from "alepha/logger";
import {
  $repository,
  DbConflictError,
  DbEntityNotFoundError,
} from "alepha/orm";
import { CronExpression, CronProvider } from "alepha/scheduler";
import { type Span, Tracer } from "alepha/tracing";

import { jobRulesOptions } from "../atoms/jobRulesOptions.ts";
import { jobCronClaimEntity } from "../entities/jobCronClaimEntity.ts";
import {
  type JobExecutionEntity,
  type JobStatus,
  jobExecutionEntity,
} from "../entities/jobExecutionEntity.ts";
import { JobInputExpiredError } from "../errors/JobInputExpiredError.ts";
import type {
  JobPrimitiveOptions,
  JobRescheduleOptions,
  JobRetryBackoff,
  JobSteps,
} from "../primitives/$job.ts";
import { jobConfig } from "../schemas/jobConfigAtom.ts";
import type { JobRetention } from "../schemas/jobRetentionSchema.ts";
import type { JobStep } from "../schemas/jobStepSchema.ts";
import {
  JobStepEngine,
  type JobStepEngineHost,
} from "../services/JobStepEngine.ts";
import { JobSweeper, type JobSweeperHost } from "../services/JobSweeper.ts";
import { DirectJobDispatcher } from "./DirectJobDispatcher.ts";
import type { JobDispatcher, JobDispatchOptions } from "./JobDispatcher.ts";
import { JobQueueProvider } from "./JobQueueProvider.ts";
import {
  type EffectiveRetention,
  JobRetentionProvider,
} from "./JobRetentionProvider.ts";

// -----------------------------------------------------------------------------------------------------------------

export interface PushOptions {
  delay?: DurationLike;
  key?: string;
  scheduledAt?: Date;
  triggeredBy?: string;
  triggeredByName?: string;
  /**
   * Run this execution inline and wait for it, overriding the job's own
   * `inline` default. See {@link JobPrimitiveOptions.inline} for the contract.
   *
   * **Per-push is the form that matters**, not the job-level default. One
   * shared job usually sits behind many call sites - `sendNotification` is
   * the single job behind every notification - so a job-only flag would make
   * all of them block. Whether you can afford to wait is a property of the
   * call site, not of the job or of the template.
   *
   * On a job that declares `retry`, passing this means **this execution does
   * not retry**: it runs once, goes terminal on failure, and throws. That is
   * what lets `sendNotification` keep `retry: 3` for the asynchronous
   * majority while an auth call site opts one send out of the retry
   * machinery.
   *
   * **Inside a transaction it still runs before the commit.** Every other
   * push waits for the outermost commit to dispatch; an inline push runs the
   * handler in the caller, on purpose, so call it after the commit.
   */
  inline?: boolean;
  /**
   * A retention floor for this execution: its row, once the run ended `ok`,
   * `error` or `cancelled`, is not deleted before this instant, whatever the
   * job's retention. For a result a caller polls for, such as an MCP task's.
   */
  expiresAt?: Date;
}

export interface PushManyItem<T extends ZType = ZType> {
  payload: Infer<T>;
  key?: string;
  delay?: DurationLike;
  scheduledAt?: Date;
}

/**
 * A row `pushMany` is about to write.
 */
interface PushManyRow {
  jobName: string;
  key?: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  maxAttempts: number;
  scheduledAt?: string;
}

interface DispatchItem {
  jobName: string;
  executionId: string;
}

export interface JobTriggerContext<T extends ZType = ZType> {
  payload?: Infer<T>;
  triggeredBy?: string;
  triggeredByName?: string;
}

export interface CancelContext {
  cancelledBy?: string;
  cancelledByName?: string;
}

/**
 * The declared shape of the job (set at registration time).
 *
 * **Important**, this `kind` is the *declared* form. The *effective*
 * runtime mode (cron / queue / direct) is exposed by
 * `JobProvider.effectiveMode(name)` and the `JobRegistration.type` field on
 * the admin schema. Don't conflate the two: a `queue` kind can run as
 * `direct` at runtime when no queue dispatcher is loaded.
 */
export interface JobRuntimeRegistration {
  name: string;
  options: JobPrimitiveOptions;
  kind: "cron" | "queue";
  /**
   * The rule each status follows, defaults filled in at registration. Every
   * write and the trim read it from here, never from `options.retention`.
   */
  retention: EffectiveRetention;
}

export type JobEffectiveMode = "cron" | "queue" | "direct";

/**
 * What a handler's `reschedule()` resolved to: the row's next stage.
 */
export interface RescheduleIntent {
  scheduledAt: string;
  payload: Record<string, unknown> | undefined;
}

// -----------------------------------------------------------------------------------------------------------------

/**
 * One row of the sweep's recovery table, see `JobProvider.sweepTable()`.
 */
export interface SweepEntry {
  /** Phase name, used for log lines and failure containment. */
  label: string;

  /**
   * The single status this entry owns. No two entries share one: that is
   * what makes "at most one phase claims a row per tick" structural rather
   * than something each phase has to remember.
   */
  status: JobStatus;

  /** Narrow further, in SQL. Mutates the where object in place. */
  where: (where: Record<string, any>, now: DateTime) => void;

  /**
   * Optional ordering: which rows a phase serves first when its batch fills.
   */
  orderBy?: {
    column: keyof JobExecutionEntity;
    direction: "asc" | "desc";
  };

  /** Anything SQL cannot express, evaluated per row. Defaults to "yes". */
  claims?: (
    exec: JobExecutionEntity,
    registration: JobRuntimeRegistration,
    now: DateTime,
  ) => boolean;

  /** What to do with a claimed row. */
  act: (
    exec: JobExecutionEntity,
    registration: JobRuntimeRegistration,
  ) => Promise<void>;
}

/**
 * Coordinates cron and push jobs with a durable outbox table and a single
 * reconciliation sweep. The actual delivery channel (queue / direct) is
 * abstracted behind {@link JobDispatcher}, substituted by DI:
 *
 * - **DirectJobDispatcher** (default, registered by `AlephaApiJobs`) -
 *   runs the handler in-process right after `push()` returns.
 * - **QueueJobDispatcher** (registered by `AlephaApiJobsQueue`): sends
 *   the executionId through `AlephaQueue` so a pool of workers can pick
 *   it up.
 *
 * Push flow:
 *   push()  → INSERT row (pending) → dispatcher.dispatch(jobName, id), once
 *             the caller's outermost transaction has committed when the push
 *             ran inside one
 *   worker  → claim → UPDATE running → handler → UPDATE ok (or DELETE when
 *             successes are not recorded)
 *           → UPDATE error (or DELETE) / scheduled (retry) on failure
 *
 * Cron flow:
 *   scheduler tick → claim the instant → stand down if a run of this job is
 *                    already in progress in this process (`runningCrons`)
 *                  → acquire lock → executeInline (no retry)
 *                                 → enqueue + dispatch (retry declared)
 *
 * Sweep responsibilities (every `sweepCron`), one per status, declared in
 * `sweepTable()`:
 *   - `scheduled` with `scheduledAt <= now` → pending + dispatch
 *   - `pending` untouched for `staleThreshold` → re-dispatch
 *   - `running` past its lease → failed, then the retry policy
 *
 * Trim runs on its own cron (`trimCron`, default hourly):
 *   - rows of a job name nothing registers are purged first, every status
 *     (a renamed job loses its rows, see `purgeUnregistered`)
 *   - then each job's retention: per status, rows past the newest `last` or
 *     completed more than `days` ago (see `JobRetentionProvider`)
 *   - decoupled from sweep because trim cost scales with job count, not
 *     retry latency - running it every sweep is wasted work for most apps.
 */
export class JobProvider {
  public static readonly id: string = "alepha.jobs.JobProvider";
  protected readonly alepha = $inject(Alepha);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly tracer = $inject(Tracer);
  protected readonly runtimeRules = $inject(RuntimeRulesProvider);
  protected readonly cronProvider = $inject(CronProvider);
  protected readonly lockProvider = $inject(LockProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly config = $store(jobConfig);
  protected readonly jobRules = $store(jobRulesOptions);
  protected readonly retryTimestamps = new Map<string, number[]>();

  /**
   * Resolved at first use (after the container is fully wired), picks
   * the queue dispatcher when `AlephaApiJobsQueue` was loaded, otherwise
   * the direct dispatcher. Lazy because both dispatchers inject
   * `JobProvider` themselves; resolving them at field-init time would
   * create a circular construction.
   */
  protected dispatcherRef?: JobDispatcher;
  public get dispatcher(): JobDispatcher {
    if (!this.dispatcherRef) {
      this.dispatcherRef = this.alepha.has(JobQueueProvider)
        ? this.alepha.inject(JobQueueProvider)
        : this.alepha.inject(DirectJobDispatcher);
    }
    return this.dispatcherRef;
  }
  protected readonly log = $logger();
  protected readonly executions = $repository(jobExecutionEntity);
  protected readonly cronClaims = $repository(jobCronClaimEntity);

  protected readonly jobs = new Map<string, JobRuntimeRegistration>();
  protected readonly inFlight = new Set<Promise<void>>();

  /**
   * Names of the cron jobs with a run inside `runCronLocked` in this process.
   *
   * The in-process half of "one run at a time". The run lock is the other
   * half, and it cannot do this one: its value is a per-process holder id, so
   * a second caller here reads the stored value back as its own.
   */
  protected readonly runningCrons = new Set<string>();
  protected readonly abortControllers = new Map<string, AbortController>();
  protected readonly logBuffer = $inject(LogBufferProvider);
  protected readonly retention = $inject(JobRetentionProvider);
  protected readonly stepEngine = $inject(JobStepEngine);
  protected readonly sweeper = $inject(JobSweeper);
  protected stopping = false;

  /**
   * What the runs the drain left are aborted with, from that moment until the
   * next start. Its identity tells such a run from one a person cancelled.
   */
  protected drainAbort?: AbortedError;

  /**
   * Fires when the runs aborted by the drain have had their grace: the ones
   * whose handler ignores its signal end there (see `underRunSignal`).
   */
  protected drainCut = new AbortController();

  protected readonly onCronOverlap = $hook({
    on: "scheduler:cron:overlapped",
    handler: ({ name, expression }) => {
      this.judgeCronOverlap(name, expression);
    },
  });

  protected readonly stepEngineHost: JobStepEngineHost = {
    getExecutions: () => this.executions,
    guardedUpdate: (executionId, fromStatuses, patch, label, fence) =>
      this.guardedUpdate(executionId, fromStatuses, patch, label, fence),
    dispatchDelayed: (jobName, executionId, scheduledAt) =>
      this.dispatchDelayed(jobName, executionId, scheduledAt),
  };

  protected readonly sweeperHost: JobSweeperHost = {
    getExecutions: () => this.executions,
    getJobs: () => this.jobs,
    getAbortControllers: () => this.abortControllers,
    isStopping: () => this.stopping,
    getMaxOptimisticDelayMs: () => this.maxOptimisticDelayMs,
    getSweepTable: () => this.sweepTable(),
    crashThresholdMs: (registration) => this.crashThresholdMs(registration),
    guardedUpdate: (executionId, fromStatuses, patch, label, fence) =>
      this.guardedUpdate(executionId, fromStatuses, patch, label, fence),
    dropOrKeep: (executionId, statuses, fence, patch, label) =>
      this.dropOrKeep(executionId, statuses, fence, patch, label),
    handleFailure: (executionId, registration, attempt, error, logs, fence) =>
      this.handleFailure(
        executionId,
        registration,
        attempt,
        error,
        logs,
        fence,
      ),
    dispatch: (jobName, executionId, options) =>
      this.dispatch(jobName, executionId, options),
    dispatchKind: () => this.dispatcher.kind,
    holds: (executionId) => this.dispatcher.holds(executionId),
  };

  constructor() {
    // Register the sweep + trim crons eagerly so the wrangler build
    // step (which reads `CronProvider.getCronJobs()` without running
    // any lifecycle hooks) sees them and emits the matching cron
    // triggers into wrangler.jsonc. CronProvider's `start` hook will
    // boot whatever is in `cronJobs` at runtime, registering here
    // (constructor, runs at inject time) is equivalent to registering
    // in `onStart` from CronProvider's POV but visible to build-time
    // introspection.
    this.cronProvider.createCronJob(
      "system.jobs.sweep",
      this.config.sweepCron,
      async () => {
        await this.sweep();
      },
      true,
    );
    this.cronProvider.createCronJob(
      "system.jobs.trim",
      this.config.trimCron,
      async () => {
        if (this.stopping) return;
        try {
          await this.trimRingBuffers();
        } catch (e) {
          this.log.error("Trim failed", { error: e });
        }
        try {
          await this.trimCronClaims();
        } catch (e) {
          this.log.warn("Cron claim trim failed", { error: e });
        }
      },
      true,
    );
  }

  // --- Registration -----------------------------------------------------------------------------------------------

  /**
   * The shape every job name must have: `<domain>.<action>`, or
   * `system.<domain>.<action>` for a job shipped from `packages/`. Lowercase
   * kebab-case segments, and no `/`, since the admin routes carry the name in
   * the path.
   */
  public readonly namePattern =
    /^(system\.)?[a-z0-9]+(-[a-z0-9]+)*\.[a-z0-9]+(-[a-z0-9]+)*$/;

  /**
   * The longest description a job may declare. The registration payload's
   * `description` is a `z.text()`, which caps there: a longer one would not
   * fail the boot, it would blank the admin's job list.
   */
  public readonly maxDescriptionLength = 255;

  public registerJob(name: string, options: JobPrimitiveOptions): void {
    if (typeof name !== "string" || !this.namePattern.test(name)) {
      throw new AlephaError(
        `Job name '${name}' does not follow the convention: <domain>.<action>, or system.<domain>.<action> for a job shipped from packages/, in lowercase kebab-case (${this.namePattern.source}). For example 'hosts.sweep-commands'.`,
      );
    }
    const description =
      typeof options.description === "string" ? options.description.trim() : "";
    if (description.length === 0) {
      throw new AlephaError(
        `Job '${name}' declares no description. Say in one sentence what it does, for the operators who read the admin.`,
      );
    }
    if (options.description.length > this.maxDescriptionLength) {
      throw new AlephaError(
        `Job '${name}' declares a description of ${options.description.length} characters; at most ${this.maxDescriptionLength} are allowed.`,
      );
    }
    if (this.jobs.has(name)) {
      throw new AlephaError(`Job already registered: ${name}`);
    }
    if (options.cron && options.schema) {
      throw new AlephaError(
        `Job '${name}' declares both 'cron' and 'schema'. A job must be either cron-only (recurring) or queue-only (push-based). Split into two jobs.`,
      );
    }
    if (!options.cron && !options.schema) {
      throw new AlephaError(
        `Job '${name}' must declare either 'cron' (for recurring tasks) or 'schema' (for queue-mode tasks).`,
      );
    }
    if (options.inline && options.cron) {
      throw new AlephaError(
        `Job '${name}' declares both 'inline' and 'cron'. A cron tick has no caller to block, so there is nobody for 'inline' to hand the failure to. Drop 'inline'.`,
      );
    }
    if (options.inline && options.retry) {
      throw new AlephaError(
        `Job '${name}' declares both 'inline' and 'retry'. "Retry ${options.retry.retries} time(s)" and "tell the caller now" cannot both be the default. Keep 'retry' on the job and pass 'inline' per push at the call sites that cannot wait.`,
      );
    }
    const factor = options.retry?.backoff?.factor ?? 2;
    if (!(factor >= 1)) {
      throw new AlephaError(
        `Job '${name}' declares a retry backoff factor of ${factor}. Below 1 every retry comes sooner than the last; use 1 for a flat curve.`,
      );
    }

    this.runtimeRules.assertOverrides(`job ${name}`, options.rules);

    const kind: "cron" | "queue" = options.cron ? "cron" : "queue";
    const retention = this.retention.resolve(name, options);

    this.jobs.set(name, { name, options, kind, retention });
    this.log.debug(`Registered ${kind} job '${name}'`, {
      cron: options.cron,
      retries: options.retry?.retries ?? 0,
    });

    if (options.cron) {
      this.cronProvider.createCronJob(name, options.cron, async ({ now }) => {
        try {
          // `now` is the SCHEDULED instant, not the wall clock: every replica
          // derives the same value from the same expression, which is what
          // lets them agree on a single lease per tick.
          await this.runCron(name, now);
        } catch (error) {
          this.log.error(`Cron tick failed for job '${name}'`, error);
        }
      });
    }
  }

  public getRegisteredJobs(): Map<string, JobRuntimeRegistration> {
    return this.jobs;
  }

  /**
   * A registered job's effective retention, as the admin prints it: a rule
   * per status, where each came from, and a cron's cadence bucket.
   */
  public describeRetention(name: string): JobRetention {
    return this.retention.describe(this.getRegistration(name).retention);
  }

  /**
   * Resolves what *actually* runs at dispatch time. Cron jobs are always
   * "cron"; non-cron jobs delegate to the active `JobDispatcher` (queue
   * vs. direct), which is determined by which modules the app loaded.
   */
  public effectiveMode(name: string): JobEffectiveMode {
    const reg = this.getRegistration(name);
    if (reg.kind === "cron") return "cron";
    return this.dispatcher.kind;
  }

  // --- Cron execution (inline, no queue) --------------------------------------------------------------------------

  protected async runCron(name: string, instant?: DateTime): Promise<void> {
    const registration = this.getRegistration(name);
    if (registration.kind !== "cron") {
      throw new AlephaError(`Job '${name}' is not cron-mode`);
    }
    await this.runCronLocked(
      registration,
      {
        triggeredBy: "system",
        triggeredByName: "system (cron)",
      },
      instant,
    );
  }

  /**
   * Cron-mode runner that respects the per-job distributed lock.
   * Used by both the scheduled tick and manual `trigger()` calls so that an
   * admin-triggered run on one instance can't race a scheduled run on another.
   *
   * **Two paths depending on `retry`:**
   *
   * - **No `retry`**: runs the handler inline, then writes one terminal row
   *   for the outcome, when the job's retention records that status. The
   *   "next tick" is the implicit retry.
   * - **`retry` declared**, enqueues a synthetic execution row and hands
   *   it to the dispatcher. The handler then runs through the same path
   *   as a queue/direct push (claim, retry-on-fail, sweep recovery). Use
   *   this when a single failed tick must not block work for the whole
   *   `cron` interval (e.g. once-daily jobs).
   *
   * **Two locks, doing different jobs.** `instant` (present only on a
   * scheduled tick) claims the schedule instant once for the whole cluster
   * and is never released, see `claimCronInstant`. The per-job lock below
   * is the older one and stays: it keeps a manual `trigger()` on one
   * instance from overlapping a scheduled run on another, which a
   * per-instant key cannot express because a trigger has no instant.
   *
   * **Within one process, `runningCrons` goes first.** The per-job lock
   * cannot tell two callers in the same process apart (see
   * `acquireCronLock`), so a trigger that lands on a tick in progress here,
   * or a tick that lands on a trigger, stands down on the set before it
   * reaches the lock. A tick checks it after claiming its instant, so it
   * stands down exactly as it would had another replica held the lock. A
   * skipped call returns without running, the same as lock contention.
   */
  protected async runCronLocked(
    registration: JobRuntimeRegistration,
    ctx: { triggeredBy?: string; triggeredByName?: string },
    instant?: DateTime,
  ): Promise<void> {
    if (this.stopping) return;

    // Detach from CronProvider's tick signal (#Q5527): CronProvider.stop runs
    // at priority "first" alongside JobProvider.onStop and aborts `cron.tick`
    // immediately. `$job({ cron })` manages its own drain, `abortController`,
    // and `underRunSignal`, so lock acquisition/release, terminal row writes,
    // and `job:*` lifecycle hooks must run under `appSignal` while draining
    // rather than failing with CronProvider's AbortedError.
    const run = this.alepha.context.detachSignal(() =>
      this.executeCronLocked(registration, ctx, instant),
    );
    this.inFlight.add(run);
    try {
      await run;
    } finally {
      this.inFlight.delete(run);
    }
  }

  protected async executeCronLocked(
    registration: JobRuntimeRegistration,
    ctx: { triggeredBy?: string; triggeredByName?: string },
    instant?: DateTime,
  ): Promise<void> {
    if (this.stopping) return;

    const useLock = registration.options.lock !== false;

    if (useLock && instant) {
      const claimed = await this.claimCronInstant(registration, instant);
      if (!claimed) {
        this.log.debug(
          `Cron '${registration.name}' skipped: instant ${instant.toISOString()} is already claimed`,
        );
        return;
      }
      if (this.stopping) return;
    }

    // Checked and taken with no `await` in between, so two callers in this
    // process cannot both get past it. It has to come before the run lock,
    // which cannot tell them apart (see `acquireCronLock`), and it holds
    // whatever `lock` says: that option opts out of the replicas, not of
    // overlapping itself.
    if (this.runningCrons.has(registration.name)) {
      this.log.debug(
        `Cron '${registration.name}' skipped: a run is already in progress in this process`,
      );
      this.judgeCronOverlap(registration.name, registration.options.cron);
      return;
    }
    this.runningCrons.add(registration.name);

    try {
      if (useLock) {
        const acquired = await this.acquireCronLock(registration);
        if (!acquired) {
          this.log.debug(
            `Cron '${registration.name}' skipped: another instance holds the lock`,
          );
          return;
        }
      }

      try {
        if (this.stopping) return;

        if (registration.options.retry) {
          await this.enqueueCronExecution(registration, ctx);
          return;
        }

        const executionId = this.crypto.randomUUID();
        await this.executeInline(registration, executionId, {
          payload: undefined,
          attempt: 1,
          triggeredBy: ctx.triggeredBy,
          triggeredByName: ctx.triggeredByName,
        });
      } finally {
        if (useLock) {
          await this.releaseCronLock(registration);
        }
      }
    } finally {
      // Only once the release has landed. Freed any sooner, the next run in
      // this process would "acquire" the lock this one still holds, and the
      // release would then delete it out from under that run: its owner
      // check sees the same per-process holder id for both.
      this.runningCrons.delete(registration.name);
    }
  }

  /**
   * Materialize a cron tick into the outbox so it goes through the normal
   * retry/sweep path. Used when the user opts into `retry` on a cron job,
   * a transient failure no longer means "wait for the next cron tick", it
   * means "the sweep will retry within `sweepCron`".
   */
  protected async enqueueCronExecution(
    registration: JobRuntimeRegistration,
    ctx: { triggeredBy?: string; triggeredByName?: string },
  ): Promise<void> {
    const opts = registration.options;
    const maxAttempts = (opts.retry?.retries ?? 0) + 1;
    const execution = await this.executions.create({
      jobName: registration.name,
      payload: undefined,
      status: "pending",
      maxAttempts,
      triggeredBy: ctx.triggeredBy,
      triggeredByName: ctx.triggeredByName,
    });
    await this.dispatch(registration.name, execution.id);
  }

  /**
   * Acquire a per-job NX lock keyed by `alepha.api.jobs.cron:<name>` (see
   * `cronLockKey`) so that a single tick across all replicas runs exactly one
   * execution. Auto-expires after `2 * timeout` (or 5 minutes if no per-job
   * timeout) so a crashed worker cannot permanently block the cron from
   * firing.
   *
   * The key carries the job's name, so renaming a job changes it: during a
   * rolling deploy, a replica on the old name and one on the new name hold
   * different locks, and one tick can run twice. That is accepted.
   *
   * **It only tells replicas apart.** The lock value is a per-process holder
   * id, so a second NX set from this same process reads the stored value
   * back as its own and "acquires" a lock that is already held. Nothing gets
   * that far: `runCronLocked` stands a second caller in this process down on
   * `runningCrons` first.
   *
   * **Not a `LeaseProvider` lease, on purpose.** A lease is renewed while its
   * function runs, and this lock must expire under one that never ends: a
   * handler that hangs, or ignores its abort signal, would keep the cron from
   * running on every replica for as long as its process lives. The tick also
   * runs when the lock backend fails, where a lease refuses.
   */
  protected async acquireCronLock(
    registration: JobRuntimeRegistration,
  ): Promise<boolean> {
    const lockKey = this.cronLockKey(registration.name);
    const ttlMs = this.cronLockTtlMs(registration);
    const value = `${this.lockHolderId},${this.dt.nowISOString()}`;
    try {
      const stored = await this.lockProvider.set(lockKey, value, true, ttlMs);
      const [holderId] = stored.split(",");
      return holderId === this.lockHolderId;
    } catch (e) {
      this.log.warn(`Cron lock acquire failed for '${registration.name}'`, e);
      return true; // Fail-open: better to risk a duplicate than to silently miss a tick.
    }
  }

  /**
   * Update only when the row is still in one of the expected statuses.
   * Logs and returns `false` when the guard rejects, this happens when a
   * concurrent operation (most often `cancel()`) has already moved the row
   * into a terminal state. We must not overwrite that. Returns `true` when
   * the write happened, for the callers that must not dispatch otherwise.
   *
   * A refused write that carried the run's `logs` still leaves them on the
   * row when it was a `cancel()` that won. See {@link keepCancelledLogs}.
   */
  protected async guardedUpdate(
    executionId: string,
    expectedStatuses: JobStatus[],
    patch: Parameters<typeof this.executions.updateById>[1],
    label: string,
    /**
     * The claim this write belongs to. Every write made on behalf of a run
     * passes it, so a run that lost its lease can no longer finalize the
     * attempt the sweep re-dispatched in its place. See {@link fenceWhere}.
     */
    fence?: JobClaimFence,
  ): Promise<boolean> {
    try {
      await this.executions.updateOne(
        {
          id: { eq: executionId },
          status: { inArray: expectedStatuses },
          ...this.fenceWhere(fence),
        },
        patch,
      );
      return true;
    } catch (e) {
      if (e instanceof DbEntityNotFoundError) {
        this.log.debug(
          `${label}: row ${executionId} not in expected status: skipping write`,
        );
        if (fence && patch.logs) {
          await this.keepCancelledLogs(
            executionId,
            patch.logs as LogEntry[],
            fence,
          );
        }
        return false;
      }
      throw e;
    }
  }

  /**
   * Write a run's captured logs onto the row `cancel()` ended while the run
   * was still going: `cancel()` has no buffer to read, so only the run can.
   *
   * Guarded on `cancelled` and fenced on the claim, so a row another attempt
   * holds is never touched. Best effort: the run is over whether or not its
   * logs could be stored.
   */
  protected async keepCancelledLogs(
    executionId: string,
    logs: LogEntry[] | undefined,
    fence: JobClaimFence | undefined,
  ): Promise<void> {
    if (!logs) return;
    try {
      await this.executions.updateMany(
        {
          id: { eq: executionId },
          status: { eq: "cancelled" },
          ...this.fenceWhere(fence),
        },
        { logs },
      );
    } catch (error) {
      this.log.warn(`Failed to keep the logs of cancelled ${executionId}`, {
        error,
      });
    }
  }

  /**
   * The where-clause of a fenced write: the row must still hold the claim
   * `fence` names, `attempt` AND `startedAt` together.
   *
   * Status alone let a stale run write over a newer one. Attempt N loses its
   * lease (a frozen process, a GC pause, a partition), the sweep re-dispatches
   * and attempt N+1 runs; N finishing late then wrote `ok` or `error` over
   * N+1, or deleted its row, and N's heartbeat kept N+1's lease fresh.
   *
   * Both columns, because neither is enough alone. `attempt` is not
   * monotonic: `reschedule()` resets it to 0, so attempt 1 before a
   * reschedule and attempt 1 after it look identical. `startedAt` is written
   * by `claim()` only, never by the heartbeat, and two claims of one row
   * cannot share a millisecond (the second needs the first lease expired),
   * so the pair names exactly one claim. No claim-token column: that is a
   * schema change every downstream app would have to migrate.
   */
  protected fenceWhere(fence: JobClaimFence | undefined) {
    if (!fence) {
      return {};
    }
    return {
      attempt: { eq: fence.attempt },
      startedAt: fence.startedAt
        ? { eq: fence.startedAt }
        : { isNull: true as const },
    };
  }

  /**
   * Release the run lock, but only while it is still ours.
   *
   * A run can outlive its lock: the lock expires after `cronLockTtlMs()`, and
   * a handler that ignores its abort signal, or a cron with no `timeout`
   * running past the 5-minute default, carries on regardless. By the time it
   * finishes, another replica may have taken the lock, and an unconditional
   * delete would free it for a third to take while the second is still
   * running. `delIfOwner` compares the holder id `acquireCronLock` wrote
   * before the comma, which is per process, so it tells replicas apart.
   */
  protected async releaseCronLock(
    registration: JobRuntimeRegistration,
  ): Promise<void> {
    try {
      await this.lockProvider.delIfOwner(
        this.cronLockKey(registration.name),
        this.lockHolderId,
      );
    } catch (e) {
      this.log.debug(
        `Cron lock release failed for '${registration.name}' (will expire by TTL)`,
        e,
      );
    }
  }

  /**
   * Claim one schedule instant for the whole cluster, exactly once.
   *
   * The run lock above is released the moment the tick is done with it, and
   * in the `retry` path that is right after the outbox row is written - a few
   * milliseconds. A second replica whose clock reaches the same instant just
   * after that finds the lock free and enqueues the same tick again, so "one
   * run per schedule" only ever held for the inline path.
   *
   * **The claim is a database row** (`job_cron_claims`), keyed by the job's
   * name and the instant: every replica inserts the same primary key, the
   * first insert wins, and the others insert nothing and stand down. The
   * insert is `ON CONFLICT DO NOTHING`, so a tick another replica holds, the
   * ordinary case, is no error in Postgres' log (#Q6388). `$job`
   * already requires the database, so replicas agree with no Redis (#Q3185):
   * the `LockProvider` is per process without `REDIS_URL`, and a claim made
   * through it let every replica run every tick.
   *
   * The row is never deleted by the tick: any later tick for the SAME
   * instant stands down. The next instant has a different key, so nothing is
   * blocked by leaving it behind, and the hourly trim deletes old claims.
   * A same-process double tick cannot slip through either: the second insert
   * is skipped like any other.
   *
   * Not fenced on `attempt`/`startedAt` like the queue path (`fenceWhere`):
   * the claim row is keyed on a unique value, so a claim already names
   * exactly one run.
   */
  protected async claimCronInstant(
    registration: JobRuntimeRegistration,
    instant: DateTime,
  ): Promise<boolean> {
    const iso = instant.toISOString();
    try {
      const claimed = await this.cronClaims.createMany(
        [
          {
            id: `${registration.name}@${iso}`,
            jobName: registration.name,
            instant: iso,
          },
        ],
        { onConflictDoNothing: true },
      );
      return claimed.length > 0;
    } catch (e) {
      this.log.warn(
        `Cron instant claim failed for '${registration.name}'`,
        e as Error,
      );
      // Fail-open, like the run lock: a duplicate run beats a missed tick.
      return true;
    }
  }

  /**
   * Delete the cron claims of instants more than a day old. No replica can
   * still be racing for a tick that old, so its row protects nothing.
   */
  protected async trimCronClaims(): Promise<void> {
    const cutoff = this.dt.now().subtract(1, "day").toISOString();
    await this.cronClaims.deleteMany({ instant: { lt: cutoff } });
  }

  /**
   * How long a cron lock or instant lease survives without being released.
   * Twice the job's own timeout so a run cannot outlive its lock, or five
   * minutes when the job declares none.
   */
  protected cronLockTtlMs(registration: JobRuntimeRegistration): number {
    return registration.options.timeout
      ? this.dt.duration(registration.options.timeout).as("milliseconds") * 2
      : 5 * 60 * 1000;
  }

  protected cronLockKey(jobName: string): string {
    return `alepha.api.jobs.cron:${jobName}`;
  }

  /**
   * Stable per-process id used as the lock value, survives multiple ticks.
   * Lazy so that Cloudflare Workers (which forbid random in global scope)
   * stay happy.
   */
  protected lockHolderIdValue?: string;
  protected get lockHolderId(): string {
    if (!this.lockHolderIdValue) {
      this.lockHolderIdValue = this.crypto.randomUUID();
    }
    return this.lockHolderIdValue;
  }

  /**
   * Run a job handler under its span: `job <name>`, with the job
   * name, execution id and attempt. A child of the span already active (the
   * cron tick, the queue message, the request of an inline push), or the
   * root of a new trace when there is none.
   */
  protected traceRun<R>(
    name: string,
    executionId: string,
    attempt: number,
    handler: () => Promise<R>,
  ): Promise<R> {
    const registration = this.jobs.get(name);
    // A run is a unit of work the runtime rules judge on its own: a query
    // in a loop inside a job is an N+1 like one inside a request.
    const fn = () =>
      this.runtimeRules.runUnit(
        {
          kind: "job",
          route: name,
          overrides: registration?.options.rules,
        },
        async () => {
          const trackOverrun =
            registration?.kind === "cron" &&
            typeof registration.options.cron === "string" &&
            !this.alepha.isServerless() &&
            !this.alepha.isTest();
          const started = trackOverrun ? this.runtimeRules.now() : 0;
          try {
            return await handler();
          } finally {
            if (trackOverrun && registration) {
              this.judgeJobOverrun(
                registration,
                this.runtimeRules.now() - started,
              );
            }
          }
        },
      );
    if (!this.tracer.recording) {
      return fn();
    }
    const run = (span: Span) => {
      span.setAttribute("alepha.job.name", name);
      span.setAttribute("alepha.job.execution_id", executionId);
      span.setAttribute("alepha.job.attempt", attempt);
      return fn();
    };
    return this.tracer.current()
      ? this.tracer.startSpan(`job ${name}`, {}, run)
      : this.tracer.startRoot(`job ${name}`, {}, run);
  }

  /**
   * Execute a cron handler inline. Nothing is written while it runs; at the
   * end, one terminal row for the outcome, when the job's retention records
   * that status.
   */
  protected async executeInline(
    registration: JobRuntimeRegistration,
    executionId: string,
    ctx: {
      payload: unknown;
      attempt: number;
      triggeredBy?: string;
      triggeredByName?: string;
    },
  ): Promise<void> {
    const opts = registration.options;
    const name = registration.name;
    const contextId = this.alepha.context.createContextId();

    const abortController = new AbortController();
    this.abortControllers.set(executionId, abortController);

    const startedAt = this.dt.now();

    await this.alepha.context.run(
      async () => {
        try {
          // Inside the `try`: a listener that throws fails the tick like a
          // handler that throws, and the controller is released below.
          await this.alepha.events.emit("job:begin", {
            name,
            now: startedAt,
            executionId,
          });

          await this.traceRun(name, executionId, ctx.attempt, () =>
            this.underRunSignal(abortController.signal, () =>
              this.withTimeout(opts.timeout, (signal) =>
                opts.handler({
                  payload: ctx.payload,
                  attempt: ctx.attempt,
                  now: startedAt,
                  signal,
                  executionId,
                  step: this.refusedSteps(
                    name,
                    "a cron job has no steps, with or without 'retry'. Push a queue job from the cron for work that needs them",
                  ),
                  reschedule: () => {
                    throw new AlephaError(
                      `Job '${name}' called reschedule() from a cron tick. A tick has no execution row to park; push a queue-mode job for work that waits.`,
                    );
                  },
                }),
              ),
            ),
          );

          if (this.retention.records(registration.retention, "ok")) {
            await this.writeTerminalRow(executionId, name, "ok", {
              payload: ctx.payload,
              attempt: ctx.attempt,
              startedAt,
              error: undefined,
              triggeredBy: ctx.triggeredBy,
              triggeredByName: ctx.triggeredByName,
            });
          }

          await this.alepha.events.emit(
            "job:success",
            { name, executionId },
            { catch: true },
          );
        } catch (error) {
          const err =
            error instanceof Error ? error : new AlephaError(String(error));
          if (this.isCancelled(abortController.signal, error)) {
            // Cancelled follows the job's failure rule.
            if (this.retention.records(registration.retention, "error")) {
              await this.writeTerminalRow(executionId, name, "cancelled", {
                payload: ctx.payload,
                attempt: ctx.attempt,
                startedAt,
                error: err,
                triggeredBy: ctx.triggeredBy,
                triggeredByName: ctx.triggeredByName,
              });
            }
            await this.alepha.events.emit(
              "job:cancel",
              { name, executionId },
              { catch: true },
            );
            return;
          }
          if (this.retention.records(registration.retention, "error")) {
            await this.writeTerminalRow(executionId, name, "error", {
              payload: ctx.payload,
              attempt: ctx.attempt,
              startedAt,
              error: err,
              triggeredBy: ctx.triggeredBy,
              triggeredByName: ctx.triggeredByName,
            });
          }
          await this.alepha.events.emit(
            "job:error",
            { name, error: err, executionId },
            { catch: true },
          );
        } finally {
          this.abortControllers.delete(executionId);
          await this.alepha.events.emit(
            "job:end",
            { name, executionId },
            { catch: true },
          );
        }
      },
      { context: contextId, ...this.logBuffer.seed(this.config.logMaxEntries) },
    );
  }

  protected async writeTerminalRow(
    executionId: string,
    jobName: string,
    status: "ok" | "error" | "cancelled",
    fields: {
      payload: unknown;
      attempt: number;
      startedAt: ReturnType<DateTimeProvider["now"]>;
      error?: Error;
      triggeredBy?: string;
      triggeredByName?: string;
    },
  ): Promise<void> {
    try {
      // Called from inside the execution's context, so the buffer of the run
      // that just finished is the ambient one. Kept whatever the outcome: the
      // log of a successful tick ("purged 12 sessions") is most of what an
      // operator reads.
      await this.executions.create({
        id: executionId,
        jobName,
        status,
        payload: fields.payload as Record<string, unknown> | undefined,
        attempt: fields.attempt,
        maxAttempts: fields.attempt,
        startedAt: fields.startedAt.toISOString(),
        completedAt: this.dt.nowISOString(),
        error: fields.error ? this.rowError(fields.error.message) : undefined,
        logs: this.logBuffer.snapshot(),
        triggeredBy: fields.triggeredBy,
        triggeredByName: fields.triggeredByName,
      });
    } catch (e) {
      this.log.warn(`Failed to write terminal row for ${executionId}`, e);
    }
  }

  // --- Queue push -------------------------------------------------------------------------------------------------

  public async push(
    name: string,
    payload: unknown,
    options?: PushOptions,
  ): Promise<string> {
    return this.pushExecution(name, payload, options);
  }

  /**
   * Push a new execution that starts with `steps` already recorded: what the
   * admin's Retry does with a run that has steps, so the new row skips the
   * steps the old one completed and carries on at the one that failed.
   *
   * Internal to the jobs module (`JobService.retryExecution` is its caller),
   * and deliberately not a field of {@link PushOptions}: application code
   * pushing a run with results it made up would defeat the record. The row
   * otherwise goes through `push` exactly: validated payload, dedup when
   * keyed, the same dispatch.
   *
   * @internal
   */
  public async pushRetry(
    name: string,
    payload: unknown,
    options: PushOptions | undefined,
    steps: Record<string, JobStep>,
  ): Promise<string> {
    return this.pushExecution(name, payload, options, { steps });
  }

  protected async pushExecution(
    name: string,
    payload: unknown,
    options?: PushOptions,
    seed?: { steps?: Record<string, JobStep> },
  ): Promise<string> {
    const registration = this.getRegistration(name);
    if (registration.kind !== "queue") {
      throw new AlephaError(
        `Job '${name}' is not queue-mode (no schema declared). Use trigger() instead.`,
      );
    }
    const opts = registration.options;
    const validated = this.alepha.codec.validate(opts.schema!, payload);

    // The call site wins, the job's own declaration is the default. See
    // `PushOptions.inline` for why per-push is the form that carries the
    // weight.
    const inline = options?.inline ?? opts.inline ?? false;

    // A per-push `inline` on a job that declares `retry` means "not this
    // execution": one attempt, terminal on failure, and the caller is told.
    const maxAttempts = inline ? 1 : (opts.retry?.retries ?? 0) + 1;

    const isDelayed = options?.delay || options?.scheduledAt;
    if (inline && isDelayed) {
      throw new AlephaError(
        `Job '${name}' was pushed with both 'inline' and a delay. 'inline' means run now and hand the caller the outcome; a delayed row has no caller left to hand it to. Pick one.`,
      );
    }
    const status: JobStatus = isDelayed ? "scheduled" : "pending";

    let scheduledAt: string | undefined;
    if (options?.scheduledAt) {
      scheduledAt = options.scheduledAt.toISOString();
    } else if (options?.delay) {
      scheduledAt = this.dt
        .now()
        .add(this.dt.duration(options.delay))
        .toISOString();
    }

    const key = this.keyOf(options?.key);
    if (key) {
      // Key-based dedup: check for existing row first, then insert.
      // Two queries in the no-conflict path, but deterministic across dialects.
      const existing = await this.executions.findMany({
        where: { jobName: { eq: name }, key: { eq: key } },
        limit: 1,
      });
      if (existing.length > 0) {
        return existing[0].id;
      }
      const { id: executionId, created } = await this.createKeyedExecution({
        jobName: name,
        key,
        payload: validated as Record<string, unknown>,
        status,
        maxAttempts,
        scheduledAt,
        triggeredBy: options?.triggeredBy,
        triggeredByName: options?.triggeredByName,
        ...(seed?.steps ? { steps: seed.steps } : {}),
        ...(options?.expiresAt
          ? { expiresAt: options.expiresAt.toISOString() }
          : {}),
      });
      if (!created) {
        // Lost the race to a concurrent same-key push, the winner dispatches.
        return executionId;
      }
      if (inline) {
        await this.runInline(registration, executionId);
      } else if (status === "pending") {
        await this.dispatchAfterCommit(name, () =>
          this.dispatch(name, executionId),
        );
      } else if (status === "scheduled" && scheduledAt) {
        await this.dispatchAfterCommit(name, () =>
          this.dispatchDelayed(name, executionId, scheduledAt),
        );
      }
      return executionId;
    }

    const execution = await this.executions.create({
      jobName: name,
      payload: validated as Record<string, unknown>,
      status,
      maxAttempts,
      scheduledAt,
      triggeredBy: options?.triggeredBy,
      triggeredByName: options?.triggeredByName,
      ...(seed?.steps ? { steps: seed.steps } : {}),
      ...(options?.expiresAt
        ? { expiresAt: options.expiresAt.toISOString() }
        : {}),
    });

    if (inline) {
      // Deliberately NOT through `JobDispatcher`: the whole point is that
      // behaviour is identical with and without `AlephaApiJobsQueue`, and a
      // queue send is exactly the hand-off `inline` exists to skip.
      await this.runInline(registration, execution.id);
    } else if (status === "pending") {
      await this.dispatchAfterCommit(name, () =>
        this.dispatch(name, execution.id),
      );
    } else if (status === "scheduled" && scheduledAt) {
      await this.dispatchAfterCommit(name, () =>
        this.dispatchDelayed(name, execution.id, scheduledAt),
      );
    }
    return execution.id;
  }

  /**
   * Run one execution here and now, and let its failure reach the caller.
   *
   * `processExecution` cannot be used for this: `processQueueExecution`
   * catches the handler error, routes it to `handleFailure` and returns
   * normally, so `await processExecution(...)` resolves happily on a failed
   * send. The `inline` flag threaded through it swaps that for a terminal
   * write plus a rethrow.
   *
   * Still tracked in `inFlight`, so shutdown drains it like any other run.
   */
  protected async runInline(
    registration: JobRuntimeRegistration,
    executionId: string,
  ): Promise<void> {
    const promise = this.processQueueExecution(registration, executionId, {
      inline: true,
    });
    this.inFlight.add(promise);
    try {
      await promise;
    } finally {
      this.inFlight.delete(promise);
    }
  }

  /**
   * How long a `running` row may go without a lease renewal before the
   * sweep assumes the instance running it crashed. Shared by the sweep's
   * crash detection and the heartbeat cadence so the two can't drift.
   */
  protected crashThresholdMs(registration: JobRuntimeRegistration): number {
    return registration.options.timeout
      ? this.dt.duration(registration.options.timeout).as("milliseconds") * 2
      : this.config.runTimeout;
  }

  /**
   * While a handler runs, keep the row's `updatedAt` fresh so another
   * instance's sweep can tell a long-running job from a crashed one, the
   * sweep treats `max(startedAt, updatedAt)` as the lease. Self-stops when
   * the row leaves `running` (finished, cancelled, swept elsewhere).
   */
  protected startLeaseHeartbeat(
    executionId: string,
    registration: JobRuntimeRegistration,
    fence?: JobClaimFence,
    /**
     * The run's lease state, shared with its step writes: a renewal does
     * not start while a step write is in flight, and a step write awaits the
     * renewal in flight. See {@link writeStep}.
     */
    lease?: JobLeaseState,
  ): ReturnType<typeof setInterval> {
    const intervalMs = Math.max(
      250,
      Math.floor(this.crashThresholdMs(registration) / 3),
    );
    const timer = setInterval(() => {
      // A step write refreshes `updatedAt` itself, and may be moving the
      // fence's `attempt`: a renewal built now could miss and stop the
      // heartbeat for good.
      if (lease?.stepWriting) return;
      void (async () => {
        const renewal = this.renewLease(executionId, fence);
        if (lease) lease.renewing = renewal;
        try {
          await renewal;
        } catch (error) {
          if (this.shouldStopHeartbeat(error)) {
            clearInterval(timer);
            return;
          }
          this.log.warn(
            `Lease heartbeat failed for ${executionId}, will retry next tick`,
            { error },
          );
        } finally {
          if (lease?.renewing === renewal) lease.renewing = undefined;
        }
      })();
    }, intervalMs);
    return timer;
  }

  /**
   * One lease renewal: bump `updatedAt` on a row still `running` under this
   * claim. Fenced, so a stale run's heartbeat cannot keep the lease of the
   * attempt that replaced it fresh: its renewal finds no row, and the
   * heartbeat stops (see {@link shouldStopHeartbeat}).
   */
  protected async renewLease(
    executionId: string,
    fence?: JobClaimFence,
  ): Promise<void> {
    await this.executions.updateOne(
      {
        id: { eq: executionId },
        status: { eq: "running" },
        ...this.fenceWhere(fence),
      },
      { status: "running" },
    );
  }

  /**
   * How many rows one {@link renewPending} statement touches: an update
   * returns the rows it wrote, payloads included.
   */
  protected readonly renewBatchSize = 200;

  /**
   * Bump `updatedAt` on rows still `pending`, for a dispatcher that holds
   * them: the sweep measures a lost delivery by that column.
   */
  public async renewPending(executionIds: string[]): Promise<void> {
    for (let i = 0; i < executionIds.length; i += this.renewBatchSize) {
      await this.executions.updateMany(
        {
          id: { inArray: executionIds.slice(i, i + this.renewBatchSize) },
          status: { eq: "pending" },
        },
        { status: "pending" },
      );
    }
  }

  /**
   * Whether a failed lease renewal means the heartbeat should stop.
   *
   * Only when the row is gone or no longer `running` (cancelled, completed
   * elsewhere), there is nothing left to renew. A transient DB error must
   * NOT stop it: the handler keeps running, so once `crashThresholdMs`
   * elapses another instance's sweep marks the lease crashed and schedules a
   * retry, a duplicate, concurrent execution of the same job.
   */
  protected shouldStopHeartbeat(error: unknown): boolean {
    return error instanceof DbEntityNotFoundError;
  }

  /**
   * A key as its column stores it: trimmed, as every `z.text()` is. Looked up
   * as it was given, a key with a space around it was never found again.
   */
  protected keyOf(key: string | undefined): string | undefined {
    return key?.trim() || undefined;
  }

  /**
   * Insert a keyed execution row, resolving the dedup pre-check/insert
   * race: a concurrent same-key push can land between the read and this
   * insert, so a unique violation on (jobName, key) is settled by
   * returning the winner's row instead of throwing.
   */
  protected async createKeyedExecution(fields: {
    jobName: string;
    key: string;
    payload?: Record<string, unknown>;
    status: JobStatus;
    maxAttempts: number;
    scheduledAt?: string;
    triggeredBy?: string;
    triggeredByName?: string;
    steps?: Record<string, JobStep>;
    expiresAt?: string;
  }): Promise<{ id: string; created: boolean }> {
    try {
      const execution = await this.executions.create(fields);
      return { id: execution.id, created: true };
    } catch (e) {
      if (e instanceof DbConflictError) {
        const winner = await this.executions.findMany({
          where: { jobName: { eq: fields.jobName }, key: { eq: fields.key } },
          limit: 1,
        });
        if (winner.length > 0) {
          return { id: winner[0].id, created: false };
        }
      }
      throw e;
    }
  }

  /**
   * Ceiling for the local promoting timer. Past one day the sweep is the
   * delivery mechanism anyway, and a 32-bit `setTimeout` overflows at
   * ~24.85 days, an unclamped timer would fire immediately and run the
   * job weeks early.
   */
  protected readonly maxOptimisticDelayMs = 24 * 60 * 60 * 1000;

  /**
   * Arrange for a `scheduled` row to be promoted and dispatched locally in
   * `delayMs`, instead of waiting for the next sweep tick.
   *
   * **It promotes, it does not deliver**, and that distinction is what makes
   * it safe on more than one replica: the timer fires, `dispatchScheduled`
   * runs a guarded `status = scheduled AND scheduledAt <= now -> pending`
   * update, and only then calls the dispatcher. Exactly one replica wins the
   * update, and a replica that dies holding a timer leaves the row untouched
   * for the sweep, degrading to sweep granularity rather than losing an
   * execution.
   *
   * Being dispatcher-agnostic is why it is the fallback for a queue backend
   * that declines a delay as well as the implementation of `delaySeconds` in
   * direct mode. It is public for exactly that: the dispatchers call it.
   *
   * ⚠️ **On Cloudflare Workers this does nothing useful.** The isolate
   * freezes once `waitUntil` settles, so a timer armed after the response
   * never fires for any delay worth having. Delayed work there needs a
   * transport that can hold the message (`AlephaApiJobsQueue`), and without
   * one it keeps sweep granularity. Nothing is lost either way.
   *
   * Skipped beyond {@link maxOptimisticDelayMs}, where the sweep is the
   * delivery mechanism regardless.
   */
  public scheduleLocalPromotion(
    jobName: string,
    executionId: string,
    delayMs: number,
  ): void {
    const wait = Math.max(0, delayMs);
    if (wait > this.maxOptimisticDelayMs) {
      return;
    }
    this.dt.createTimeout(() => {
      void this.dispatchScheduled(jobName, executionId);
    }, wait);
  }

  public async pushMany(
    name: string,
    items: Array<PushManyItem>,
  ): Promise<string[]> {
    if (items.length === 0) return [];

    const registration = this.getRegistration(name);
    if (registration.kind !== "queue") {
      throw new AlephaError(
        `Job '${name}' is not queue-mode (no schema declared).`,
      );
    }
    const opts = registration.options;
    if (opts.inline) {
      throw new AlephaError(
        `Job '${name}' declares 'inline', which pushMany cannot honour: a fan-out over a roster would block the caller on every send, one after another. Push the items individually if each really has to be waited on.`,
      );
    }
    const maxAttempts = (opts.retry?.retries ?? 0) + 1;

    // One clock for the batch: items sharing a `delay` share an instant, so
    // their dispatches go out together.
    const now = this.dt.now();
    const rows: PushManyRow[] = items.map((item) => {
      const key = this.keyOf(item.key);
      const scheduledAt = item.scheduledAt
        ? item.scheduledAt.toISOString()
        : item.delay
          ? now.add(this.dt.duration(item.delay)).toISOString()
          : undefined;
      return {
        jobName: name,
        // Left out rather than undefined: each column named binds a value.
        ...(key ? { key } : {}),
        payload: this.alepha.codec.validate(
          opts.schema!,
          item.payload,
        ) as Record<string, unknown>,
        status: scheduledAt ? "scheduled" : "pending",
        maxAttempts,
        scheduledAt,
      };
    });

    const unkeyed = rows.filter((row) => !row.key);
    // The first item of a key is the one that runs, as when pushed in turn.
    const keyed = new Map<string, PushManyRow>();
    for (const row of rows) {
      if (row.key && !keyed.has(row.key)) keyed.set(row.key, row);
    }

    const written = await this.insertMany(name, unkeyed, keyed);
    const ids = rows.map(
      (row) => written.created.get(row) ?? written.byKey.get(row.key ?? "")!,
    );

    if (written.created.size > 0) {
      await this.dispatchAfterCommit(name, () =>
        this.dispatchCreated(
          name,
          rows.flatMap((row) => {
            const executionId = written.created.get(row);
            return executionId
              ? [{ executionId, scheduledAt: row.scheduledAt }]
              : [];
          }),
        ),
      );
    }

    this.log.debug(`pushMany '${name}': ${written.created.size} jobs created`, {
      items: items.length,
      keyed: keyed.size,
    });

    return ids;
  }

  /**
   * How many times a `pushMany` reads its keys before it gives up. A second
   * read happens only when another push took a key in between, a third only
   * when that run also ended, and so released the key, before the second.
   */
  protected readonly maxKeyReads = 5;

  /**
   * Write the rows of a {@link pushMany}: read the keys already held, insert
   * every other row in one `createMany`, and leave the database to refuse a
   * key another push took in between. Such a key is read again.
   *
   * @returns the id of each row written here, and for every key the id of the
   * execution that holds it, written here or not.
   */
  protected async insertMany(
    name: string,
    unkeyed: PushManyRow[],
    keyed: Map<string, PushManyRow>,
  ): Promise<{
    created: Map<PushManyRow, string>;
    byKey: Map<string, string>;
  }> {
    const created = new Map<PushManyRow, string>();
    const byKey = new Map<string, string>();
    // Sorted: two batches that insert the same keys in opposite orders wait
    // for each other, which Postgres ends as a deadlock.
    let missing = [...keyed.keys()].sort();
    let plain = unkeyed;

    for (let read = 0; missing.length > 0 || plain.length > 0; read++) {
      if (read === this.maxKeyReads) {
        throw new AlephaError(
          `Job '${name}': ${missing.length} keys of a pushMany were taken and released by other pushes each time they were read.`,
        );
      }
      for (const [key, id] of await this.findKeyHolders(name, missing)) {
        byKey.set(key, id);
      }
      missing = missing.filter((key) => !byKey.has(key));

      const entities = await this.executions.createMany(
        [...plain, ...missing.map((key) => keyed.get(key)!)],
        { onConflictDoNothing: missing.length > 0 },
      );
      let position = 0;
      for (const entity of entities) {
        // A row without a key collides with nothing: all of them are here, in
        // the order they were given.
        const row = entity.key ? keyed.get(entity.key)! : plain[position++];
        created.set(row, entity.id);
        if (entity.key) byKey.set(entity.key, entity.id);
      }
      plain = [];
      missing = missing.filter((key) => !byKey.has(key));
    }

    return { created, byKey };
  }

  /**
   * The executions holding these keys, by key. In as many statements as the
   * driver's bound parameters ask for.
   */
  protected async findKeyHolders(
    name: string,
    keys: string[],
  ): Promise<Map<string, string>> {
    const size = Math.min(
      1000,
      this.executions.provider.maxBoundParameters - 10,
    );
    const holders = new Map<string, string>();
    for (let i = 0; i < keys.length; i += size) {
      const found = await this.executions.findMany({
        where: {
          jobName: { eq: name },
          key: { inArray: keys.slice(i, i + size) },
        },
        columns: ["id", "key"],
      });
      for (const { id, key } of found) {
        holders.set(key!, id);
      }
    }
    return holders;
  }

  /**
   * Dispatch the rows of a {@link pushMany}: those to run now in one batch,
   * then the delayed ones, one batch per instant.
   */
  protected async dispatchCreated(
    name: string,
    created: Array<{ executionId: string; scheduledAt?: string }>,
  ): Promise<void> {
    const delayed = new Map<string, DispatchItem[]>();
    const pending: DispatchItem[] = [];
    for (const { executionId, scheduledAt } of created) {
      const item = { jobName: name, executionId };
      if (!scheduledAt) {
        pending.push(item);
        continue;
      }
      const batch = delayed.get(scheduledAt);
      if (batch) batch.push(item);
      else delayed.set(scheduledAt, [item]);
    }

    for (const [scheduledAt, batch] of delayed) {
      const delayMs = Math.max(
        0,
        new Date(scheduledAt).getTime() - this.dt.nowMillis(),
      );
      try {
        await this.dispatchMany(batch, { delaySeconds: delayMs / 1000 });
      } catch (e) {
        // The rows are `scheduled`: late, never lost.
        this.log.warn(
          `Failed to dispatch ${batch.length} delayed '${name}'; the sweep will run them when due`,
          e,
        );
      }
    }
    await this.dispatchMany(pending);
  }

  /**
   * Run a push's dispatch once the caller's transaction has committed.
   *
   * A push inside `transactional()` writes its row in that transaction, so
   * the dispatch has to wait for the OUTERMOST commit
   * (`DatabaseProvider.afterCommit`): dispatched at once, a direct worker ran
   * the handler on the caller's still-open transaction (its side effect
   * survived a rollback), and a queue worker claimed on another connection,
   * missed the uncommitted row and left it to the sweep. A rollback discards
   * the callback with the row.
   *
   * Outside a transaction, and on a driver without one (D1, or
   * `DATABASE_TRANSACTIONS=false`), the dispatch runs in place and awaited,
   * exactly as before, its failure reaching the caller as it always did.
   *
   * Inside one, the failure is contained like {@link dispatchSafe}: by the
   * time the callback runs the caller's transaction has committed, and an
   * `afterCommit` callback that throws would reach the caller anyway, after
   * the fact. The row is committed and `pending`, so a dispatch that could
   * not be arranged costs latency (the sweep re-dispatches it), never an
   * error. The transaction's store keys are cleared by then, so the worker
   * does not inherit `alepha.orm.tx`.
   */
  protected async dispatchAfterCommit(
    jobName: string,
    dispatch: () => Promise<void>,
  ): Promise<void> {
    if (this.alepha.get("alepha.orm.afterCommit") === undefined) {
      await dispatch();
      return;
    }
    await this.executions.provider.afterCommit(async () => {
      try {
        await dispatch();
      } catch (e) {
        this.log.warn(
          `Failed to dispatch ${jobName} after the commit; the sweep will re-dispatch it`,
          e,
        );
      }
    });
  }

  /**
   * Hand a single execution to the active `JobDispatcher`. Whether that
   * results in a queue send or in-process execution depends on which
   * dispatcher is wired (see {@link JobDispatcher}).
   */
  protected async dispatch(
    jobName: string,
    executionId: string,
    options?: JobDispatchOptions,
  ): Promise<void> {
    if (this.stopping) return;
    await this.dispatcher.dispatch(jobName, executionId, options);
  }

  /**
   * Hand a `scheduled` row to the dispatcher with the delay it still has to
   * wait, so a transport that can hold the message does, and a transport
   * that cannot falls back to the local promoting timer.
   *
   * The row's own `scheduledAt` remains the truth throughout: this only
   * decides how soon anyone looks at it, and the sweep looks at it either
   * way. See {@link JobDispatchOptions.delaySeconds}.
   */
  protected async dispatchDelayed(
    jobName: string,
    executionId: string,
    scheduledAt: string,
  ): Promise<void> {
    const delayMs = Math.max(
      0,
      new Date(scheduledAt).getTime() - this.dt.nowMillis(),
    );
    await this.dispatchSafe(jobName, executionId, {
      delaySeconds: delayMs / 1000,
    });
  }

  /**
   * Batched variant. Used by `pushMany` so a backing queue can do a single
   * batch network call (e.g. Cloudflare Queues `sendBatch`).
   */
  protected async dispatchMany(
    items: DispatchItem[],
    options?: JobDispatchOptions,
  ): Promise<void> {
    if (this.stopping || items.length === 0) return;
    await this.dispatcher.dispatchMany(items, options);
  }

  // --- Manual trigger (admin / CLI) ------------------------------------------------------------------------------

  public async trigger(
    name: string,
    context?: JobTriggerContext,
  ): Promise<void> {
    const registration = this.getRegistration(name);

    if (registration.kind === "cron") {
      await this.runCronLocked(registration, {
        triggeredBy: context?.triggeredBy,
        triggeredByName: context?.triggeredByName,
      });
      return;
    }

    // queue-mode: treat as a normal push with the given payload
    if (!context?.payload) {
      throw new AlephaError(
        `Queue-mode job '${name}' requires a payload for manual trigger.`,
      );
    }
    await this.push(name, context.payload, {
      triggeredBy: context.triggeredBy,
      triggeredByName: context.triggeredByName,
    });
  }

  // --- Reschedule ------------------------------------------------------------------------------------------------

  protected rescheduleIntent(
    registration: JobRuntimeRegistration,
    currentPayload: Record<string, unknown> | undefined,
    options: JobRescheduleOptions,
  ): RescheduleIntent {
    return this.stepEngine.rescheduleIntent(
      registration,
      currentPayload,
      options,
    );
  }

  protected async park(
    jobName: string,
    executionId: string,
    next: RescheduleIntent,
    fence?: JobClaimFence,
    steps?: Record<string, JobStep> | null,
  ): Promise<void> {
    const parked = await this.stepEngine.park(
      this.stepEngineHost,
      jobName,
      executionId,
      next,
      fence,
      steps,
    );
    if (!parked) {
      await this.keepCancelledLogs(
        executionId,
        this.logBuffer.snapshot(),
        fence,
      );
    }
  }

  // --- Steps -----------------------------------------------------------------------------------------------------

  /**
   * The shape a step name must have: lower-case kebab segments joined by
   * dots (`capture`, `first-reminder`, `charge.3`), at most
   * {@link maxStepNameLength} characters.
   */
  public readonly stepNamePattern =
    /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$/;

  public readonly maxStepNameLength = 64;

  protected refusedSteps(jobName: string, reason: string): JobSteps {
    return this.stepEngine.refusedSteps(jobName, reason);
  }

  protected createSteps(
    registration: JobRuntimeRegistration,
    executionId: string,
    run: JobStepRun,
    abortController: AbortController,
  ): JobSteps {
    return this.stepEngine.createSteps(
      this.stepEngineHost,
      registration,
      executionId,
      run,
      abortController,
    );
  }

  /**
   * Answer the input a run is parked on, and wake it.
   *
   * One guarded write: the row must still be `scheduled` and unchanged
   * since it was read (its `updatedAt`), with the entry `name` an input
   * entry holding no answers. It writes the answers into the entry and
   * `scheduledAt = now`, then dispatches the row with no delay, so the run
   * resumes without waiting for the sweep. Anything else (an unknown
   * execution, a running, finished or cancelled one, an input answered
   * already or past its `until`, a concurrent answer) is a
   * `JobInputNotAwaitedError`.
   */
  public async answerInput(
    executionId: string,
    name: string,
    answers: Record<string, unknown>,
  ): Promise<void> {
    return this.stepEngine.answerInput(
      this.stepEngineHost,
      executionId,
      name,
      answers,
    );
  }

  /**
   * The where-clause that spares a row its retention floor: no
   * `expiresAt`, or one already past.
   */
  protected floorWhere(): Record<string, any> {
    return this.retention.floorWhere();
  }

  /**
   * End a finished run whose status the job does not record: delete its row
   * (guarded on `statuses` and the claim's fence), unless the row's
   * `expiresAt` floor keeps it, in which case `patch` (its terminal status)
   * is written instead. Returns whether either write happened.
   */
  protected async dropOrKeep(
    executionId: string,
    statuses: JobStatus[],
    fence: JobClaimFence | undefined,
    patch: Parameters<typeof this.executions.updateById>[1],
    label: string,
  ): Promise<boolean> {
    const deleted = await this.executions.deleteMany({
      id: { eq: executionId },
      status: { inArray: statuses },
      ...this.fenceWhere(fence),
      ...this.floorWhere(),
    });
    if (deleted.length > 0) {
      return true;
    }
    return this.guardedUpdate(executionId, statuses, patch, label, fence);
  }

  protected continuedAfterSleep(jobName: string, run: JobStepRun): AlephaError {
    return this.stepEngine.continuedAfterSleep(jobName, run);
  }

  protected async writeStep(
    registration: JobRuntimeRegistration,
    executionId: string,
    run: JobStepRun,
    abortController: AbortController,
    name: string,
    steps: Record<string, JobStep>,
  ): Promise<void> {
    return this.stepEngine.writeStep(
      this.stepEngineHost,
      registration,
      executionId,
      run,
      abortController,
      name,
      steps,
    );
  }

  // --- Cancel ----------------------------------------------------------------------------------------------------

  /**
   * Cancel the execution parked under `(jobName, key)`, if any.
   *
   * One status-guarded update on `pending | scheduled`, not a read followed
   * by `cancel()`: a claim racing this call simply wins the update, and the
   * handler it started is left alone. A `running` row is never touched here,
   * by contract (see {@link JobPrimitive.cancelByKey}); the row's own next
   * stage re-checks whatever the event meant. Returns the cancelled id, or
   * `null` when nothing was parked under that key.
   */
  public async cancelByKey(
    jobName: string,
    key: string,
    context?: CancelContext,
  ): Promise<string | null> {
    this.getRegistration(jobName);
    try {
      const row = await this.executions.updateOne(
        {
          jobName: { eq: jobName },
          key: { eq: key.trim() },
          status: { inArray: ["pending", "scheduled"] },
        },
        {
          status: "cancelled",
          key: null,
          cancelledBy: context?.cancelledBy,
          cancelledByName: context?.cancelledByName,
          completedAt: this.dt.nowISOString(),
        },
      );
      this.log.info(`Cancelled execution ${row.id} by key`, {
        jobName,
        key,
        cancelledBy: context?.cancelledByName ?? context?.cancelledBy,
      });
      await this.dropUnrecordedCancel(jobName, row.id);
      return row.id;
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) return null;
      throw error;
    }
  }

  public async cancel(
    executionId: string,
    context?: CancelContext,
  ): Promise<void> {
    const execution = await this.executions.findById(executionId);
    if (!execution) {
      throw new AlephaError(`Execution not found: ${executionId}`);
    }
    if (
      execution.status === "ok" ||
      execution.status === "error" ||
      execution.status === "cancelled"
    ) {
      throw new AlephaError(
        `Cannot cancel execution in '${execution.status}' status`,
      );
    }

    // Status-guarded: the execution may complete between our read above and
    // this write, never stamp `cancelled` over a terminal row. Claim the
    // status BEFORE aborting: the abort makes the running handler throw, and
    // its failure path would otherwise write `error` first, making this
    // legitimate cancellation lose the race (flaky on slow machines).
    try {
      await this.executions.updateOne(
        {
          id: { eq: executionId },
          status: { inArray: ["pending", "running", "scheduled"] },
        },
        {
          status: "cancelled",
          key: null,
          cancelledBy: context?.cancelledBy,
          cancelledByName: context?.cancelledByName,
          completedAt: this.dt.nowISOString(),
        },
      );
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) {
        const current = await this.executions.findById(executionId);
        throw new AlephaError(
          `Cannot cancel execution in '${current?.status ?? "deleted"}' status`,
        );
      }
      throw error;
    }

    const controller = this.abortControllers.get(executionId);
    if (controller) {
      controller.abort(
        new AbortedError(
          `Job execution ${executionId} cancelled${
            context?.cancelledByName ? ` by ${context.cancelledByName}` : ""
          }`,
        ),
      );
    }

    this.log.info(`Cancelled execution ${executionId}`, {
      jobName: execution.jobName,
      cancelledBy: context?.cancelledByName ?? context?.cancelledBy,
    });

    // A running row stays `cancelled` for its handler's abort path to read,
    // which deletes it once it has emitted `job:cancel`; when that handler
    // runs in another process, the next trim tick does.
    if (execution.status !== "running") {
      await this.dropUnrecordedCancel(execution.jobName, executionId);
    }
  }

  /**
   * Cancelled follows a job's failure rule: a job that records no failures
   * records no cancellations either, so the row goes as soon as nothing is
   * left to read it.
   */
  protected async dropUnrecordedCancel(
    jobName: string,
    executionId: string,
  ): Promise<void> {
    const registration = this.jobs.get(jobName);
    if (
      !registration ||
      this.retention.records(registration.retention, "error")
    ) {
      return;
    }
    await this.executions.deleteMany({
      id: { eq: executionId },
      status: { eq: "cancelled" },
      ...this.floorWhere(),
    });
  }

  // --- Queue consumer (called by JobQueueProvider) --------------------------------------------------------------

  public async processExecution(
    jobName: string,
    executionId: string,
  ): Promise<void> {
    const registration = this.jobs.get(jobName);
    if (!registration) {
      this.log.warn(`Unknown job '${jobName}': skipping execution`, {
        executionId,
      });
      return;
    }
    // A message a worker had popped before stop began can still arrive. Past
    // the drain, a run claimed now would be closed on with its row `running`:
    // left `pending`, the sweep re-dispatches it.
    if (this.drainAbort) return;
    // Both `queue` and cron-with-retry execute through the outbox path,
    // the DB-level `claim()` is the actual concurrency guard.
    if (registration.kind !== "queue" && !registration.options.retry) {
      this.log.warn(
        `Job '${jobName}' has no outbox path (no schema and no retry): skipping`,
        { executionId },
      );
      return;
    }

    const promise = this.processQueueExecution(registration, executionId);
    this.inFlight.add(promise);
    try {
      await promise;
    } finally {
      this.inFlight.delete(promise);
    }
  }

  protected async processQueueExecution(
    registration: JobRuntimeRegistration,
    executionId: string,
    /**
     * `inline: true` changes exactly two things about a run, and both are
     * about who learns that it failed. See {@link runInline}.
     */
    mode?: { inline?: boolean },
  ): Promise<void> {
    const jobName = registration.name;
    const opts = registration.options;
    const inline = mode?.inline === true;

    const execution = await this.claim(executionId);
    if (!execution) {
      this.log.debug(`Execution ${executionId} already claimed, skipping`);
      return;
    }

    // An inline run came from its caller, so it says nothing of how far
    // the queue is.
    if (!inline) {
      this.sweeper.delivered(execution);
    }

    const contextId = this.alepha.context.createContextId();

    // The claim this run holds. Every write it makes after this point is
    // fenced on it (see `fenceWhere`).
    const fence: JobClaimFence = {
      attempt: execution.attempt,
      startedAt: execution.startedAt,
    };
    // The drain ended while the claim was being written: the abort went to the
    // runs registered then, so this one would start in an app that is closing.
    if (this.drainAbort && !inline) {
      await this.releaseUnstarted(jobName, executionId, fence);
      return;
    }
    const abortController = new AbortController();
    this.abortControllers.set(executionId, abortController);
    // An inline run has a caller to tell: it goes through the abort.
    if (this.drainAbort) abortController.abort(this.drainAbort);
    // What this activation knows about its steps. `attempt` and the fence
    // move when a step completes (the retry budget is per step).
    const run: JobStepRun = {
      attempt: execution.attempt,
      fence,
      steps: { ...execution.steps },
      used: new Set(),
      lease: { stepWriting: false },
    };
    const leaseTimer = this.startLeaseHeartbeat(
      executionId,
      registration,
      fence,
      run.lease,
    );
    const step =
      registration.kind === "cron"
        ? this.refusedSteps(
            jobName,
            "a cron job has no steps, with or without 'retry'. Push a queue job from the cron for work that needs them",
          )
        : inline
          ? this.refusedSteps(
              jobName,
              "an inline push runs once for a waiting caller. Push without 'inline' for work that needs steps",
            )
          : this.createSteps(registration, executionId, run, abortController);

    const now = this.dt.now();

    try {
      await this.alepha.context.run(
        async () => {
          // Set by the handler's `reschedule()`; read once it resolves. A
          // throw discards it, which is what makes "throw wins" true.
          let parkAgain: RescheduleIntent | undefined;
          // What the handler returned, kept for `keepResult`.
          let returned: unknown;
          try {
            // Inside the `try`: the row is already `running`, so a listener
            // that throws has to take the failure path like a handler that
            // throws, or the row keeps a claim nothing will ever release.
            await this.alepha.events.emit("job:begin", {
              name: jobName,
              now,
              executionId,
            });

            await this.traceRun(jobName, executionId, execution.attempt, () =>
              this.underRunSignal(abortController.signal, () =>
                this.withTimeout(opts.timeout, async (signal) => {
                  try {
                    returned = await opts.handler({
                      payload: execution.payload,
                      attempt: execution.attempt,
                      now,
                      signal,
                      executionId,
                      step,
                      reschedule: (options) => {
                        if (inline) {
                          throw new AlephaError(
                            `Job '${jobName}' called reschedule() during an inline push. The caller is waiting for an outcome, and a parked row has none to give it. Push without 'inline' for work that waits.`,
                          );
                        }
                        if (run.suspend) {
                          throw this.continuedAfterSleep(jobName, run);
                        }
                        parkAgain = this.rescheduleIntent(
                          registration,
                          execution.payload,
                          options,
                        );
                        run.rescheduled = true;
                      },
                    });
                  } catch (error) {
                    // A `step.sleep` unwinding the handler. Caught here,
                    // inside the span and the timeout, so neither sees a
                    // failure: a sleeping run is not a failed one.
                    if (run.suspend && error === run.suspend.signal) {
                      run.suspend.intercepted = true;
                      return;
                    }
                    throw error;
                  }
                }),
              ),
            );

            if (run.suspend) {
              // The handler resolved on its own after a sleep threw: it
              // caught the signal and carried on. Its remaining code ran
              // without waiting, so this is a failure, never a success.
              if (!run.suspend.intercepted) {
                throw this.continuedAfterSleep(jobName, run);
              }
              // Only now, once the handler, its middleware and its
              // `finally` blocks have unwound, is the row parked: the order
              // `reschedule` has, and a row that is claimable again only
              // when this activation is done with it.
              const sleep = run.suspend;
              await this.park(
                jobName,
                executionId,
                {
                  scheduledAt: sleep.entry.until!,
                  payload: execution.payload,
                },
                fence,
                { ...run.steps, [sleep.name]: sleep.entry },
              );
              return;
            }

            if (parkAgain) {
              // A reschedule is a new iteration: the steps start over, or
              // every `step.run` of the next pass would return the old
              // results and do nothing. A wait that keeps them is a sleep.
              await this.park(jobName, executionId, parkAgain, fence, null);
              return;
            }

            // Success: UPDATE to 'ok' with the run's logs, or DELETE when the
            // job does not record successes. Guarded on 'running' either
            // way: a cancellation that landed while the handler was finishing
            // must not be stomped to 'ok' or erased.
            const success = {
              status: "ok" as const,
              completedAt: this.dt.nowISOString(),
              key: null,
              logs: this.logBuffer.snapshot(),
              ...(opts.keepResult && returned !== undefined
                ? { result: returned }
                : {}),
            };
            let recorded: boolean;
            if (this.retention.records(registration.retention, "ok")) {
              recorded = await this.guardedUpdate(
                executionId,
                ["running"],
                success,
                "success",
                fence,
              );
            } else {
              // Deleted, unless the row's `expiresAt` floor keeps it.
              recorded = await this.dropOrKeep(
                executionId,
                ["running"],
                fence,
                success,
                "success",
              );
            }

            // Only for the claim that owned the row to the end: a run whose
            // write missed was cancelled elsewhere or replaced by a newer
            // attempt, and that outcome is not a success.
            if (recorded) {
              this.judgeRetryStormOnSuccess(registration, run.attempt);
              await this.alepha.events.emit(
                "job:success",
                { name: jobName, executionId },
                { catch: true },
              );
            }
          } catch (error) {
            let err =
              error instanceof Error ? error : new AlephaError(String(error));

            if (abortController.signal.aborted) {
              let current = await this.executions.findById(executionId);
              // Aborted by the framework without a cancel(): the drain
              // deadline at stop. Nobody asked for this work to end, so it
              // goes back to be retried while the job has attempts left, and
              // is recorded cancelled otherwise. Fenced like every write of
              // this claim.
              const aborted =
                current?.status === "running" &&
                this.isCancelled(abortController.signal, error);
              if (
                aborted &&
                !inline &&
                abortController.signal.reason === this.drainAbort &&
                run.attempt <= (opts.retry?.retries ?? 0)
              ) {
                await this.releaseForRetry(jobName, executionId, err, fence);
                return;
              }
              if (aborted) {
                await this.guardedUpdate(
                  executionId,
                  ["running"],
                  {
                    status: "cancelled",
                    error: this.rowError(err.message),
                    completedAt: this.dt.nowISOString(),
                    key: null,
                    logs: this.logBuffer.snapshot(),
                  },
                  "aborted",
                  fence,
                );
                current = await this.executions.findById(executionId);
              } else if (current?.status === "cancelled") {
                // Ended by `cancel()`, which wrote the row without its logs.
                await this.keepCancelledLogs(
                  executionId,
                  this.logBuffer.snapshot(),
                  fence,
                );
              }
              if (current?.status === "cancelled") {
                await this.alepha.events.emit(
                  "job:cancel",
                  { name: jobName, executionId },
                  { catch: true },
                );
                // Cancelled follows the job's failure rule. `cancel()` left
                // the row for this path to read; it goes now.
                if (!this.retention.records(registration.retention, "error")) {
                  await this.executions.deleteMany({
                    id: { eq: executionId },
                    status: { eq: "cancelled" },
                    ...this.floorWhere(),
                  });
                }
                // A resolved `push({ inline: true })` claims the handler ran
                // to completion. A cancelled run did not, so the caller has
                // to hear about it rather than read success into silence.
                if (inline) throw err;
                return;
              }
            }

            // Anything but the sleep's own signal reaching here after a sleep
            // was signalled means the handler caught the signal and went on:
            // the failure is that, whatever it then threw.
            if (run.suspend && !run.suspend.intercepted) {
              err = this.continuedAfterSleep(jobName, run);
            }

            if (inline) {
              // **The rule that decides whether this flag achieves
              // anything**: an inline failure writes a TERMINAL row, never
              // `scheduled`. Left scheduled, the sweep would deliver the
              // expired payload a quarter of an hour later and `inline`
              // would have bought nothing but a synchronous error stapled
              // onto the identical broken behaviour.
              //
              // Written here rather than through `handleFailure`, which
              // derives its budget from `registration.options.retry` and so
              // cannot see that THIS execution opted out of retrying. A job
              // that records no failures loses the row instead; the caller
              // still gets the error.
              if (this.retention.records(registration.retention, "error")) {
                await this.guardedUpdate(
                  executionId,
                  ["running"],
                  {
                    status: "error",
                    error: this.rowError(err.message),
                    completedAt: this.dt.nowISOString(),
                    key: null,
                    logs: this.logBuffer.snapshot(),
                  },
                  "inline-failure",
                  fence,
                );
              } else {
                await this.dropOrKeep(
                  executionId,
                  ["running"],
                  fence,
                  {
                    status: "error",
                    error: this.rowError(err.message),
                    completedAt: this.dt.nowISOString(),
                    key: null,
                    logs: this.logBuffer.snapshot(),
                  },
                  "inline-failure",
                );
              }
              await this.alepha.events.emit(
                "job:error",
                { name: jobName, error: err, executionId },
                { catch: true },
              );
              throw err;
            }

            await this.handleFailure(
              executionId,
              registration,
              // The run's current attempt: a completed step moved it to 1.
              run.attempt,
              err,
              this.logBuffer.snapshot(),
              fence,
            );
          } finally {
            this.abortControllers.delete(executionId);
            await this.alepha.events.emit(
              "job:end",
              { name: jobName, executionId },
              { catch: true },
            );
          }
        },
        {
          context: contextId,
          ...this.logBuffer.seed(this.config.logMaxEntries),
        },
      );
    } finally {
      clearInterval(leaseTimer);
    }
  }

  /**
   * Transition pending → running and return the post-update row.
   * Two round-trips: read current attempt, then guarded UPDATE … RETURNING.
   * Returns null when the row is gone or already claimed by another worker.
   * The returned row replaces a separate post-claim findById, so the dispatch
   * path is 2 queries instead of 3.
   *
   * A **due `scheduled`** row is claimed too, in the same guarded update.
   * That is not a loosening: it is the only way a transport-held delay can
   * work at all. When the dispatcher honours `delaySeconds` itself, the
   * delivery necessarily arrives while the row still says `scheduled`,
   * the delay was requested at the moment the row was written, and nothing
   * promotes it in between. The `scheduledAt <= now` condition is what keeps
   * an early delivery (a clamped Cloudflare delay, clock skew) from running
   * the job ahead of its time: it simply fails to claim, and the sweep
   * delivers it when it is genuinely due.
   */
  protected async claim(executionId: string) {
    const current = await this.executions.findById(executionId);
    if (!current) {
      // Not the "already claimed" case, which the guarded update below
      // answers: the row is not there at all. A delivery for a deleted row,
      // or a read that did not see the write (a D1 replica behind the
      // primary). The message is acked either way and only the sweep can
      // recover the row, so this must be visible (#Q2478).
      this.log.warn(
        `Execution ${executionId} not found when claiming; the sweep will re-dispatch it if it exists`,
      );
      return null;
    }
    const where =
      current.status === "scheduled"
        ? {
            id: { eq: executionId },
            status: { eq: "scheduled" as const },
            scheduledAt: { lte: this.dt.nowISOString() },
          }
        : { id: { eq: executionId }, status: { eq: "pending" as const } };
    try {
      return await this.executions.updateOne(where, {
        status: "running",
        attempt: current.attempt + 1,
        startedAt: this.dt.nowISOString(),
      });
    } catch (e) {
      if (e instanceof DbEntityNotFoundError) return null;
      throw e;
    }
  }

  /**
   * How long to wait before attempt `currentAttempt + 1`.
   *
   * Exponential (`base * factor^(n-1)`), capped, then **full jitter**:
   * uniform in `[0, computed]`. The jitter matters more than the curve.
   * Before this, every retrying row in the system shared one `scheduledAt`
   * and the sweep promoted them as a single herd against a downstream that
   * had just told them all it was struggling; spreading them is most of the
   * value.
   *
   * A job's own `retry.backoff` replaces the base, the factor and the cap,
   * and may switch the jitter off for an exact curve; the global
   * `retryBackoffMax` still caps a job that names no `max`.
   */
  protected retryBackoffMs(
    currentAttempt: number,
    backoff?: JobRetryBackoff,
  ): number {
    const base = backoff
      ? Math.max(0, this.dt.duration(backoff.initial).as("milliseconds"))
      : Math.max(0, this.config.retryBackoffBase);
    const cap = Math.max(
      base,
      backoff?.max
        ? this.dt.duration(backoff.max).as("milliseconds")
        : this.config.retryBackoffMax,
    );
    const factor = backoff?.factor ?? 2;
    const exponent = Math.max(0, currentAttempt - 1);
    // 2^30 ms is already ~12 days, so clamp the exponent before it can
    // overflow into Infinity on a job with an absurd retry count.
    const ceiling = Math.min(cap, base * factor ** Math.min(exponent, 30));
    const jitter = backoff?.jitter ?? true;
    return Math.round(jitter ? this.randomFraction() * ceiling : ceiling);
  }

  /**
   * A uniform value in `[0, 1)`. Its own method so a test can make the
   * jitter deterministic by subclassing, the way everything else here stays
   * substitutable.
   */
  protected randomFraction(): number {
    return Math.random();
  }

  protected async handleFailure(
    executionId: string,
    registration: JobRuntimeRegistration,
    currentAttempt: number,
    error: Error,
    /**
     * Breadcrumbs of the run that failed. Passed in rather than read from the
     * ambient context: the sweep recovers crashed executions from *outside*
     * any run, and must not staple whatever context it happens to sit in
     * (a request, another job) onto the row it is repairing.
     */
    logs?: LogEntry[],
    /**
     * The claim that failed: every write below is fenced on it, so a stale
     * run (or a sweep that read the row before a re-claim) cannot fail the
     * attempt that replaced it.
     */
    fence?: JobClaimFence,
  ): Promise<void> {
    const jobName = registration.name;
    const opts = registration.options;
    const retry = opts.retry;
    const maxAttempts = (retry?.retries ?? 0) + 1;

    // `retries: 2` means "1 initial + 2 retries = 3 total attempts". Retry
    // while we have not yet *executed* the maxAttempts'th attempt, i.e.
    // currentAttempt (the one that just failed) is strictly less than
    // maxAttempts. The off-by-one fix: previously this was
    // `currentAttempt + 1 < maxAttempts`, which only ran 2 attempts for
    // `retries: 2`.
    // An input nobody answered in time: nobody will answer a retry either.
    const canRetry =
      retry &&
      !(error instanceof JobInputExpiredError) &&
      currentAttempt < maxAttempts &&
      (retry.when ? retry.when(error) : true);

    if (canRetry) {
      // Exponential backoff with full jitter, written onto the row and then
      // handed to the dispatcher as a delay.
      //
      // It used to be `scheduledAt = now`, on the reasoning that backoff was
      // platform-dependent: precise on Node via setTimeout, degraded to
      // "next sweep" on Cloudflare, so it was dropped everywhere for
      // consistency. The price of that consistency was a 15-minute retry
      // grid, which is what makes a retried verification email land after
      // its 300-second code has expired.
      //
      // The delay is an optimisation; `scheduledAt` is the truth and the
      // sweep is the backstop, so a runtime that cannot arrange a wake-up
      // still retries, just no sooner than the next tick. That is the
      // property the old comment wanted, and it did not need a flat grid.
      const delayMs = this.retryBackoffMs(currentAttempt, retry.backoff);
      const nextScheduledAt = this.dt
        .now()
        .add(delayMs, "millisecond")
        .toISOString();
      this.log.info(
        `Job '${jobName}' failed, retry ${currentAttempt + 1}/${maxAttempts} in ~${Math.round(delayMs / 1000)}s`,
        { executionId, error: error.message },
      );
      // Guard with `status: running` so a concurrent cancel that has already
      // flipped the row to 'cancelled' is not overwritten by the retry write.
      const retried = await this.guardedUpdate(
        executionId,
        ["running"],
        {
          status: "scheduled",
          error: this.rowError(error.message),
          scheduledAt: nextScheduledAt,
          logs,
        },
        "retry-after-failure",
        fence,
      );
      // Not when the write was refused: the row is not this claim's to
      // schedule any more (a cancel won, or a newer attempt holds it).
      if (retried) {
        this.judgeRetryStormOnRetry(registration, currentAttempt);
        await this.dispatchDelayed(jobName, executionId, nextScheduledAt);
      }
    } else {
      this.log.info(
        `Job '${jobName}' dead after ${currentAttempt} attempt(s)`,
        { executionId, error: error.message },
      );
      if (this.retention.records(registration.retention, "error")) {
        await this.guardedUpdate(
          executionId,
          ["running"],
          {
            status: "error",
            error: this.rowError(error.message),
            completedAt: this.dt.nowISOString(),
            key: null,
            logs,
          },
          "terminal-failure",
          fence,
        );
      } else {
        // The job records no failures, so its outbox row ends here, unless
        // its `expiresAt` floor keeps it. Guarded like the write it
        // replaces: a cancel that won keeps its row.
        await this.dropOrKeep(
          executionId,
          ["running"],
          fence,
          {
            status: "error",
            error: this.rowError(error.message),
            completedAt: this.dt.nowISOString(),
            key: null,
            logs,
          },
          "terminal-failure",
        );
      }
    }

    await this.alepha.events.emit(
      "job:error",
      { name: jobName, error, executionId },
      { catch: true },
    );
  }

  /**
   * Give back a run the shutdown interrupted: `scheduled`, due now, for the
   * first sweep that sees it (another replica's, or the one the next start
   * runs). The interrupted attempt counts, as a crashed one does. `retry.when`
   * is not asked, since the handler did not fail, and there is no backoff, for
   * the same reason. Not dispatched from here: this process is stopping.
   */
  protected async releaseForRetry(
    jobName: string,
    executionId: string,
    error: Error,
    fence: JobClaimFence,
  ): Promise<void> {
    this.log.info(`Job '${jobName}' interrupted by the shutdown, will retry`, {
      executionId,
    });
    await this.guardedUpdate(
      executionId,
      ["running"],
      {
        status: "scheduled",
        error: this.rowError(error.message),
        scheduledAt: this.dt.nowISOString(),
        logs: this.logBuffer.snapshot(),
      },
      "interrupted",
      fence,
    );
  }

  /**
   * Give back a run claimed as the drain ended, before its handler started:
   * `scheduled`, due now, and the attempt the claim counted is taken back, so
   * a job with no retry runs too.
   */
  protected async releaseUnstarted(
    jobName: string,
    executionId: string,
    fence: JobClaimFence,
  ): Promise<void> {
    this.log.info(`Job '${jobName}' not started: the app is stopping`, {
      executionId,
    });
    await this.guardedUpdate(
      executionId,
      ["running"],
      {
        status: "scheduled",
        scheduledAt: this.dt.nowISOString(),
        attempt: fence.attempt - 1,
      },
      "not started",
      fence,
    );
  }

  /**
   * Judge `job.retry-storm` when a queued execution succeeds only after more
   * than `limit` attempts (identical on VPS and `workerd`).
   */
  protected judgeRetryStormOnSuccess(
    registration: JobRuntimeRegistration,
    attempts: number,
  ): void {
    const opt = this.jobRules["job.retry-storm"];
    if (!opt.enabled) {
      return;
    }
    const unit = this.jobRuleUnit(registration);
    this.runtimeRules.judge({
      rule: "job.retry-storm",
      options: opt,
      measured: attempts,
      unit: "attempts",
      ignoreColdStart: true,
      runtimeUnit: unit,
      context: {
        target: registration.name,
        phase: "recovered",
        attempt: attempts,
      },
    });
  }

  /**
   * Judge `job.retry-storm` when a failed execution is scheduled for retry:
   * both per-execution attempt threshold (`currentAttempt >= limit`, so the
   * scheduled attempt exceeds `limit`) and rolling burst count per job name.
   */
  protected judgeRetryStormOnRetry(
    registration: JobRuntimeRegistration,
    currentAttempt: number,
  ): void {
    const opt = this.jobRules["job.retry-storm"];
    if (!opt.enabled) {
      return;
    }
    const unit = this.jobRuleUnit(registration);
    const nextAttempt = currentAttempt + 1;
    const firedPerExecution = this.runtimeRules.judge({
      rule: "job.retry-storm",
      options: opt,
      measured: nextAttempt,
      unit: "attempts",
      ignoreColdStart: true,
      runtimeUnit: unit,
      context: {
        target: registration.name,
        phase: "retrying",
        attempt: nextAttempt,
      },
    });

    const now = this.runtimeRules.now();
    const cutoff = now - opt.windowMs;
    const list = (this.retryTimestamps.get(registration.name) ?? []).filter(
      (ts) => ts >= cutoff,
    );
    list.push(now);
    this.retryTimestamps.set(registration.name, list);

    if (!firedPerExecution && list.length > opt.windowLimit) {
      const override = unit.overrides?.["job.retry-storm"];
      if (override?.enabled === false) {
        return;
      }
      // Burst check uses windowLimit rather than any per-execution attempt
      // limit override on $job.rules.
      const burstUnit = {
        ...unit,
        overrides: undefined,
      };
      const firedBurst = this.runtimeRules.judge({
        rule: "job.retry-storm",
        options: {
          ...opt,
          limit: opt.windowLimit,
        },
        measured: list.length,
        unit: "retries",
        ignoreColdStart: true,
        runtimeUnit: burstUnit,
        context: {
          target: registration.name,
          phase: "burst",
        },
      });
      if (firedBurst) {
        this.retryTimestamps.set(registration.name, []);
      }
    }
  }

  /**
   * Judge `job.overrun` for a cron job execution (inline or retry-dispatched)
   * on long-lived servers by comparing handler duration to the schedule's
   * interval between consecutive fires.
   */
  protected judgeJobOverrun(
    registration: JobRuntimeRegistration,
    durationMs: number,
  ): void {
    if (
      this.alepha.isServerless() ||
      this.alepha.isTest() ||
      this.alepha.isBrowser()
    ) {
      return;
    }
    const opt = this.jobRules["job.overrun"];
    if (!opt.enabled || !registration.options.cron) {
      return;
    }
    const intervalMs = this.cronIntervalMs(
      registration.options.cron,
      this.dt.now().toDate(),
    );
    if (!intervalMs || intervalMs <= 0) {
      return;
    }
    const pct = (durationMs / intervalMs) * 100;
    const measured = Math.round(pct * 10) / 10;
    const unit = this.jobRuleUnit(registration);
    this.runtimeRules.judge({
      rule: "job.overrun",
      options: opt,
      measured,
      unit: "%",
      ignoreColdStart: true,
      runtimeUnit: unit,
      context: {
        target: registration.name,
        durationMs: Math.round(durationMs),
        intervalMs,
        cron: registration.options.cron,
      },
    });
  }

  /**
   * Judge `job.overrun` immediately when a scheduled tick or trigger overlaps
   * an already-running execution of the same cron job on a long-lived server.
   */
  protected judgeCronOverlap(name: string, expression?: string): void {
    if (
      this.alepha.isServerless() ||
      this.alepha.isTest() ||
      this.alepha.isBrowser()
    ) {
      return;
    }
    const opt = this.jobRules["job.overrun"];
    if (!opt.enabled) {
      return;
    }
    const registration = this.jobs.get(name);
    const unit = registration
      ? this.jobRuleUnit(registration)
      : {
          kind: "job" as const,
          route: name,
          coldStart: false,
          startedAt: this.runtimeRules.now(),
          state: {},
          ended: [],
        };
    const cron = expression ?? registration?.options.cron;
    this.runtimeRules.judge({
      rule: "job.overrun",
      options: opt,
      measured: Math.max(opt.limit + 1, 101),
      unit: "%",
      ignoreColdStart: true,
      runtimeUnit: unit,
      context: {
        target: name,
        overlap: true,
        ...(cron ? { cron } : {}),
      },
    });
  }

  protected cronIntervalMs(expression: string, from: Date): number | undefined {
    try {
      const dates = new CronExpression(expression).getNextDates(2, from);
      if (dates.length < 2) {
        return undefined;
      }
      const interval = dates[1]!.getTime() - dates[0]!.getTime();
      return interval > 0 ? interval : undefined;
    } catch {
      return undefined;
    }
  }

  protected jobRuleUnit(registration: JobRuntimeRegistration) {
    return {
      kind: "job" as const,
      route: registration.name,
      overrides: registration.options.rules,
      coldStart: false,
      startedAt: this.runtimeRules.now(),
      state: {},
      ended: [],
    };
  }

  // --- Sweep & Trim ---------------------------------------------------------------------------------------------

  protected async sweep(): Promise<void> {
    await this.sweeper.sweep(this.sweeperHost);
  }

  protected sweepTable(): SweepEntry[] {
    return this.sweeper.sweepTable(this.sweeperHost);
  }

  protected async promoteDue(exec: {
    id: string;
    jobName: string;
  }): Promise<void> {
    await this.sweeper.promoteDue(this.sweeperHost, exec);
  }

  protected async dispatchSafe(
    jobName: string,
    executionId: string,
    options?: JobDispatchOptions,
  ): Promise<void> {
    await this.sweeper.dispatchSafe(
      this.sweeperHost,
      jobName,
      executionId,
      options,
    );
  }

  protected async dispatchScheduled(
    jobName: string,
    executionId: string,
  ): Promise<void> {
    await this.sweeper.dispatchScheduled(
      this.sweeperHost,
      jobName,
      executionId,
    );
  }

  protected get trimChunkSize(): number {
    return this.retention.trimChunkSize(this.executions);
  }

  protected async trimRingBuffers(): Promise<void> {
    await this.retention.trimRingBuffers(
      this.executions,
      this.jobs,
      this.trimChunkSize,
    );
  }

  // --- Lifecycle -----------------------------------------------------------------------------------------------

  protected readonly onStart = $hook({
    on: "start",
    handler: async () => {
      this.stopping = false;
      this.drainAbort = undefined;
      this.drainCut = new AbortController();
      if (this.config.drainTimeout > this.drainMs()) {
        this.log.warn(
          `jobConfig.drainTimeout is ${this.config.drainTimeout}ms, but the app stops within ${this.alepha.stopTimeout}ms: in-flight jobs are given ${this.drainMs()}ms`,
        );
      }
      // Summarize effective modes once at start so operators can see at a
      // glance what each job will do. No validation is needed here: queue
      // jobs gracefully fall back to direct mode when AlephaApiJobsQueue
      // isn't loaded.
      const modes: Record<JobEffectiveMode, number> = {
        cron: 0,
        queue: 0,
        direct: 0,
      };
      const perJob: Record<string, JobEffectiveMode> = {};
      for (const [name] of this.jobs) {
        const m = this.effectiveMode(name);
        modes[m]++;
        perJob[name] = m;
      }
      this.log.info(`Job system OK`, {
        modes,
        jobs: this.jobs.size,
        perJob,
      });

      if (!this.alepha.isServerless()) {
        await this.sweep();
      }

      // Sweep + trim cron registrations live in the constructor, see
      // the note there. CronProvider's `start` hook (which runs before
      // ours via DI order) has already booted them by the time we get
      // here.
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    // Before the database closes: stop hooks run in registration order, and
    // the ORM registers first, so a drained run (finished or aborted) had no
    // connection left to record its outcome on.
    priority: "first",
    handler: async () => {
      this.stopping = true;
      // The broker's workers stop after this module: without this, they keep
      // popping messages into an app that no longer has the time to run them.
      this.dispatcher.stopReceiving();
      if (this.inFlight.size > 0) {
        this.log.info(`Draining ${this.inFlight.size} in-flight job(s)...`);
        await this.settleWithin(this.drainMs());
      }
      // Set even when nothing is left: a message already popped may still come.
      this.drainAbort = new AbortedError(
        "App stopping: job drain timeout reached",
      );
      if (this.inFlight.size > 0) {
        this.log.warn(
          `Aborting ${this.inFlight.size} remaining job(s) after drain timeout`,
        );
        for (const controller of this.abortControllers.values()) {
          controller.abort(this.drainAbort);
        }
        // A short grace for the aborted handlers to return, then a shorter one
        // for the runs whose handler ignored its signal, ended without it: all
        // record their outcome while the database is still open. Past it, the
        // sweep's lease recovery is the backstop.
        await this.settleWithin(this.abortGraceMs);
        this.drainCut.abort(this.drainAbort);
        await this.settleWithin(this.cutGraceMs);
      }
    },
  });

  /**
   * How long stop waits, after aborting the runs the drain left, for their
   * handlers to return and their outcome to be recorded.
   */
  protected readonly abortGraceMs = 1_000;

  /**
   * How long stop then waits for the outcome of the runs whose handler did not
   * return, once they are ended without it.
   */
  protected readonly cutGraceMs = 500;

  /**
   * What the drain leaves of `stop()`'s time to the hooks that come after it:
   * the HTTP server, the queue workers, the database.
   */
  protected readonly stopReserveMs = 1_000;

  /**
   * The drain's length: `drainTimeout`, shortened to what fits in
   * `alepha.stopTimeout`.
   */
  protected drainMs(): number {
    const room =
      this.alepha.stopTimeout -
      this.abortGraceMs -
      this.cutGraceMs -
      this.stopReserveMs;
    return Math.max(0, Math.min(this.config.drainTimeout, room));
  }

  /**
   * Wait for the runs in flight to settle, those that join meanwhile included,
   * `ms` at most.
   */
  protected async settleWithin(ms: number): Promise<void> {
    if (this.inFlight.size === 0) return;
    let over = false;
    const deadline = this.dt.wait([ms, "millisecond"]).then(() => {
      over = true;
      return over;
    });
    while (!over && this.inFlight.size > 0) {
      await Promise.race([Promise.allSettled(this.inFlight), deadline]);
    }
  }

  // --- Helpers -------------------------------------------------------------------------------------------------

  /**
   * Run a handler with its run's signal as the ambient one (#E85), so
   * everything it calls (`fetch`, a read, a child process) inherits it.
   * It is the same object as the handler's `signal` argument.
   *
   * The signal is held by a layer around the handler only, nested in the
   * execution's context: the bookkeeping around the handler (the terminal
   * row, the `cancelled` check after an abort, the hooks) runs outside it,
   * so an aborted run can still record what happened to it.
   *
   * A handler that ignores its signal does not hold the shutdown: once
   * `drainCut` fires, the run ends with the abort, whatever the handler does.
   */
  protected async underRunSignal<R>(
    signal: AbortSignal,
    fn: () => Promise<R>,
  ): Promise<R> {
    const cut = this.drainCut.signal;
    let onCut: () => void = () => {};
    const ended = new Promise<never>((_, reject) => {
      onCut = () => reject(signal.reason ?? cut.reason);
      if (cut.aborted) onCut();
      else cut.addEventListener("abort", onCut, { once: true });
    });
    try {
      return await Promise.race([
        this.alepha.context.nest(() => {
          this.alepha.context.set("signal", signal);
          return fn();
        }),
        ended,
      ]);
    } finally {
      cut.removeEventListener("abort", onCut);
    }
  }

  /**
   * Run a handler under the job's `timeout` (#E87), through
   * `DateTimeProvider.deadline`: past it, the run's signal aborts with a
   * `TimeoutError`, so the handler's outbound calls and queries stop, and the
   * run fails with that `TimeoutError` at once, even if the handler ignores
   * its signal. The timer is the provider's, so `travel()` fires it.
   *
   * `signal` is the one the handler receives, the same object as
   * `alepha.context.signal` inside it.
   */
  protected withTimeout<R>(
    timeout: DurationLike | undefined,
    run: (signal: AbortSignal) => Promise<R> | R,
  ): Promise<R> {
    return this.dt.deadline(run, timeout);
  }

  /**
   * Whether a run that threw `error` was cancelled rather than failed: its
   * signal was aborted by the framework (an {@link AbortedError}: `cancel()`,
   * the drain deadline at stop) and the error is that abort. A timeout
   * aborts with a `TimeoutError` and stays a failure (#E87).
   */
  protected isCancelled(signal: AbortSignal, error: unknown): boolean {
    return (
      signal.aborted &&
      signal.reason instanceof AbortedError &&
      this.alepha.context.isAbortError(error, signal)
    );
  }

  /**
   * The longest error message the row's `error` column holds: it is a
   * `z.text()`, which caps there.
   */
  protected readonly maxRowErrorLength = 255;

  /**
   * An error message cut to fit the row. A longer one failed the write that
   * records the failure, which left the row `running` until the sweep took
   * it for a crash: the error a reader needed was the one that was lost.
   */
  protected rowError(message: string): string {
    return message.length <= this.maxRowErrorLength
      ? message
      : `${message.slice(0, this.maxRowErrorLength - 3)}...`;
  }

  protected getRegistration(name: string): JobRuntimeRegistration {
    const registration = this.jobs.get(name);
    if (!registration) {
      throw new AlephaError(`Job not registered: ${name}`);
    }
    return registration;
  }
}

/**
 * One claim of an execution row: the `attempt` and `startedAt` that
 * `claim()` wrote. Writes made on its behalf are fenced on it.
 *
 * @see JobProvider.fenceWhere
 */
export interface JobClaimFence {
  attempt: number;
  startedAt?: string | null;
}

/**
 * A run's lease state, shared by its heartbeat and its step writes so the
 * two never race. See `JobProvider.writeStep`.
 */
export interface JobLeaseState {
  stepWriting: boolean;
  renewing?: Promise<void>;
}

/**
 * What one activation of an execution knows about its steps.
 */
export interface JobStepRun {
  /**
   * The row's current attempt: what `claim()` wrote, then 1 once a step
   * completed (the retry budget is per step).
   */
  attempt: number;
  /**
   * The claim's fence, the same object every write of the run passes. Its
   * `attempt` moves with the row.
   */
  fence: JobClaimFence;
  /**
   * The row's steps, as written so far.
   */
  steps: Record<string, JobStep>;
  /**
   * Step names already called in this activation.
   */
  used: Set<string>;
  /**
   * The step whose function is running, while one is.
   */
  inStep?: string;
  /**
   * Set when a `step.sleep` threw its signal: the wait to park once the
   * handler has unwound. `intercepted` is set when the signal itself came
   * out of the handler; a handler that finished any other way caught it.
   */
  suspend?: {
    name: string;
    entry: JobStep;
    signal: AlephaError;
    intercepted: boolean;
  };
  /**
   * Set by `reschedule()`: a sleep after it is refused.
   */
  rescheduled?: boolean;
  lease: JobLeaseState;
}
