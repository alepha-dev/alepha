import { $inject, $store, AbortedError, Alepha, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { DbEntityNotFoundError, type Repository } from "alepha/orm";

import type {
  JobStatus,
  jobExecutionEntity,
} from "../entities/jobExecutionEntity.ts";
import { JobInputExpiredError } from "../errors/JobInputExpiredError.ts";
import { JobInputNotAwaitedError } from "../errors/JobInputNotAwaitedError.ts";
import type { JobRescheduleOptions, JobSteps } from "../primitives/$job.ts";
import type {
  JobClaimFence,
  JobRuntimeRegistration,
  JobStepRun,
  RescheduleIntent,
} from "../providers/JobProvider.ts";
import { jobConfig } from "../schemas/jobConfigAtom.ts";
import type { JobStep } from "../schemas/jobStepSchema.ts";

// -----------------------------------------------------------------------------------------------------------------

export type JobExecutionRepository = Repository<
  typeof jobExecutionEntity.schema
>;

export interface JobStepEngineHost {
  getExecutions: () => JobExecutionRepository;
  guardedUpdate: (
    executionId: string,
    fromStatuses: JobStatus[],
    patch: Parameters<JobExecutionRepository["updateById"]>[1],
    label: string,
    fence?: JobClaimFence,
  ) => Promise<boolean>;
  dispatchDelayed: (
    jobName: string,
    executionId: string,
    scheduledAt: string,
  ) => Promise<void>;
}

// -----------------------------------------------------------------------------------------------------------------

/**
 * Durable step execution and reschedule parking engine for {@link JobProvider}.
 *
 * Kept decoupled from `JobProvider` via {@link JobStepEngineHost} callbacks so
 * there is no circular DI and subclasses that wrap `executions` or override
 * `guardedUpdate` / `dispatchDelayed` keep working transparently.
 */
export class JobStepEngine {
  protected readonly alepha = $inject(Alepha);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly config = $store(jobConfig);
  protected readonly log = $logger();

  /**
   * The shape a step name must have: lower-case kebab segments joined by
   * dots (`capture`, `first-reminder`, `charge.3`), at most
   * {@link maxStepNameLength} characters.
   */
  public readonly stepNamePattern =
    /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)*$/;

  public readonly maxStepNameLength = 64;

  // --- Reschedule ------------------------------------------------------------------------------------------------

  /**
   * Resolve a handler's `reschedule()` call into the row it asks for. Runs at
   * call time, inside the handler, so a bad request fails the run there
   * rather than parking garbage: the error takes the retry path like any
   * other throw.
   */
  public rescheduleIntent(
    registration: JobRuntimeRegistration,
    currentPayload: Record<string, unknown> | undefined,
    options: JobRescheduleOptions,
  ): RescheduleIntent {
    let scheduledAt: string;
    if (options.scheduledAt) {
      scheduledAt = options.scheduledAt.toISOString();
    } else if (options.delay) {
      scheduledAt = this.dt
        .now()
        .add(this.dt.duration(options.delay))
        .toISOString();
    } else {
      throw new AlephaError(
        `Job '${registration.name}' called reschedule() without a 'delay' or a 'scheduledAt'. A reschedule is a wait; say how long.`,
      );
    }
    const payload =
      options.payload === undefined
        ? currentPayload
        : (this.alepha.codec.validate(
            registration.options.schema!,
            options.payload,
          ) as Record<string, unknown>);
    return { scheduledAt, payload };
  }

  /**
   * Put a running execution back to `scheduled` for its next stage.
   *
   * Guarded on `running`, like every other write that ends a run: a cancel
   * that landed while the handler was finishing wins, and the reschedule is
   * dropped without a dispatch. The row keeps its id, its key and its
   * `maxAttempts`; `attempt` and `redispatchCount` start over, so each stage
   * has the job's full retry budget. No success is recorded and no
   * `job:success` is emitted: the execution is not over. Returns whether the
   * row was parked.
   */
  public async park(
    host: JobStepEngineHost,
    jobName: string,
    executionId: string,
    next: RescheduleIntent,
    fence?: JobClaimFence,
    steps?: Record<string, JobStep> | null,
  ): Promise<boolean> {
    const parked = await host.guardedUpdate(
      executionId,
      ["running"],
      {
        status: "scheduled",
        scheduledAt: next.scheduledAt,
        payload: next.payload,
        attempt: 0,
        redispatchCount: 0,
        ...(steps === undefined ? {} : { steps }),
      },
      steps ? "sleep" : "reschedule",
      fence,
    );
    if (!parked) return false;
    this.log.debug(`Job '${jobName}' rescheduled`, {
      executionId,
      scheduledAt: next.scheduledAt,
    });
    await host.dispatchDelayed(jobName, executionId, next.scheduledAt);
    return true;
  }

  // --- Steps -----------------------------------------------------------------------------------------------------

  /**
   * The `step` a run receives when it may not use steps at all: every
   * method throws, naming why.
   */
  public refusedSteps(jobName: string, reason: string): JobSteps {
    const refuse = (): never => {
      throw new AlephaError(`Job '${jobName}' called step.*: ${reason}.`);
    };
    return {
      run: async () => refuse(),
      sleep: async () => refuse(),
      sleepUntil: async () => refuse(),
      input: async () => refuse(),
    };
  }

  /**
   * The `step` of a pushed execution.
   */
  public createSteps(
    host: JobStepEngineHost,
    registration: JobRuntimeRegistration,
    executionId: string,
    run: JobStepRun,
    abortController: AbortController,
  ): JobSteps {
    return {
      run: (name, fn) =>
        this.runStep(
          host,
          registration,
          executionId,
          run,
          abortController,
          name,
          fn,
        ),
      sleep: async (name, duration) =>
        this.sleepStep(
          host,
          registration,
          run,
          name,
          this.dt.now().add(this.dt.duration(duration)).toISOString(),
        ),
      sleepUntil: async (name, date) =>
        this.sleepStep(host, registration, run, name, date.toISOString()),
      input: async (name, requests, until) =>
        this.inputStep(
          host,
          registration,
          run,
          name,
          requests,
          until.toISOString(),
        ),
    };
  }

  /**
   * The checks every `step.*` call makes before anything else, at call time:
   * no transaction is open, the name is well formed and not yet used in this
   * activation. Records the name as used.
   */
  public assertStepCall(
    host: JobStepEngineHost,
    registration: JobRuntimeRegistration,
    run: JobStepRun,
    name: string,
  ): void {
    const jobName = registration.name;
    if (run.suspend) {
      throw this.continuedAfterSleep(jobName, run);
    }
    if (host.getExecutions().provider.inTransaction) {
      throw new AlephaError(
        `Job '${jobName}' called step '${name}' inside a transaction. The step's record would join it and roll back with a later throw, while the step's work stays done. Open the transaction inside the step's function instead, where it commits before the result is recorded.`,
      );
    }
    if (run.inStep) {
      throw new AlephaError(
        `Job '${jobName}' called step '${name}' inside step '${run.inStep}'. Steps do not nest: call them one after another from the handler.`,
      );
    }
    if (
      typeof name !== "string" ||
      name.length === 0 ||
      name.length > this.maxStepNameLength ||
      !this.stepNamePattern.test(name)
    ) {
      throw new AlephaError(
        `Job '${jobName}' named a step '${name}'. A step name is 1 to ${this.maxStepNameLength} characters of lower-case kebab segments joined by dots (${this.stepNamePattern.source}), such as 'capture' or 'charge.3'.`,
      );
    }
    if (run.used.has(name)) {
      throw new AlephaError(
        `Job '${jobName}' used the step name '${name}' twice in one run. A name identifies a step: name each iteration of a loop, as in step.run(\`charge.\${i}\`, ...).`,
      );
    }
    run.used.add(name);
  }

  /**
   * `step.run(name, fn)`: the stored result when the run already has one,
   * otherwise run `fn`, record its result with one fenced write, and return
   * it. A throwing `fn` records nothing.
   */
  public async runStep<R>(
    host: JobStepEngineHost,
    registration: JobRuntimeRegistration,
    executionId: string,
    run: JobStepRun,
    abortController: AbortController,
    name: string,
    fn: () => R | Promise<R>,
  ): Promise<R> {
    this.assertStepCall(host, registration, run, name);
    const existing = run.steps[name];
    if (existing) {
      if (existing.until !== undefined) {
        throw new AlephaError(
          `Job '${registration.name}' called step.run('${name}'), but this run recorded '${name}' as a sleep. One name, one kind of step.`,
        );
      }
      return existing.result as R;
    }

    const startedMs = this.dt.nowMillis();
    let result: R;
    run.inStep = name;
    try {
      result = await fn();
    } finally {
      run.inStep = undefined;
    }
    const ms = Math.max(0, Math.round(this.dt.nowMillis() - startedMs));

    const entry: JobStep = { at: this.dt.nowISOString(), ms };
    if (result !== undefined) {
      this.assertStepResult(registration.name, name, result);
      entry.result = result;
    }
    const steps = { ...run.steps, [name]: entry };
    this.assertStepSizes(registration.name, name, entry, steps);
    await this.writeStep(
      host,
      registration,
      executionId,
      run,
      abortController,
      name,
      steps,
    );
    this.log.debug(`step ${name} ok in ${ms}ms`, {
      job: registration.name,
      executionId,
    });
    return result;
  }

  /**
   * Refuse a step result that would not come back the same from the row:
   * only what JSON keeps structurally is accepted (strings, finite numbers,
   * booleans, `null`, arrays and plain objects, recursively; a property whose
   * value is `undefined` is dropped, as JSON drops it). A `Date`, a `Map`, a
   * class instance, a `bigint` or a non-finite number would hand the first
   * pass one value and every replay another. Throws inside the handler, so
   * the run takes its retry path with the reason on the row.
   */
  public assertStepResult(
    jobName: string,
    stepName: string,
    value: unknown,
    path = "result",
    seen: Set<object> = new Set(),
  ): void {
    const refuse = (what: string): never => {
      throw new AlephaError(
        `Job '${jobName}', step '${stepName}': ${path} is ${what}, which a step cannot store. Step results are JSON: return plain objects, arrays, strings, finite numbers, booleans and null (a date as date.toISOString()).`,
      );
    };
    if (value === null) return;
    switch (typeof value) {
      case "string":
      case "boolean":
        return;
      case "number":
        if (!Number.isFinite(value)) refuse(String(value));
        return;
      case "bigint":
        return refuse("a bigint");
      case "function":
        return refuse("a function");
      case "symbol":
        return refuse("a symbol");
      case "undefined":
        return refuse("undefined");
    }
    const object = value as object;
    if (seen.has(object)) refuse("a circular reference");
    seen.add(object);
    if (Array.isArray(object)) {
      object.forEach((item, i) =>
        this.assertStepResult(jobName, stepName, item, `${path}[${i}]`, seen),
      );
    } else {
      const proto = Object.getPrototypeOf(object);
      if (proto !== Object.prototype && proto !== null) {
        refuse(`a ${object.constructor?.name ?? "class instance"}`);
      }
      for (const [key, item] of Object.entries(object)) {
        if (item === undefined) continue;
        this.assertStepResult(jobName, stepName, item, `${path}.${key}`, seen);
      }
    }
    seen.delete(object);
  }

  /**
   * Hold a step's result and the run's whole `steps` record to
   * `jobConfig.stepResultMaxBytes` and `jobConfig.stepsMaxBytes`.
   */
  public assertStepSizes(
    jobName: string,
    stepName: string,
    entry: JobStep,
    steps: Record<string, JobStep>,
  ): void {
    const bytes = (value: unknown) =>
      new TextEncoder().encode(JSON.stringify(value)).byteLength;
    if (entry.result !== undefined) {
      const size = bytes(entry.result);
      if (size > this.config.stepResultMaxBytes) {
        throw new AlephaError(
          `Job '${jobName}', step '${stepName}': its result is ${size} bytes of JSON, over jobConfig.stepResultMaxBytes (${this.config.stepResultMaxBytes}). Store large data elsewhere and return its id.`,
        );
      }
    }
    const total = bytes(steps);
    if (total > this.config.stepsMaxBytes) {
      throw new AlephaError(
        `Job '${jobName}', step '${stepName}': the run's steps would be ${total} bytes of JSON, over jobConfig.stepsMaxBytes (${this.config.stepsMaxBytes}). Store large data elsewhere and return its id.`,
      );
    }
  }

  /**
   * `step.sleep` and `step.sleepUntil`: return at once when the run's record
   * says the wait is over, otherwise record the wait on the activation and
   * unwind the handler with the run's suspend signal. Nothing is written
   * here: the row is parked once the handler has unwound, with the sleep's
   * entry in its `steps`.
   *
   * A stored wait whose `until` is still ahead (the row ran early, through
   * clock skew between replicas) parks again for the remainder, keeping the
   * stored `until`.
   */
  public async sleepStep(
    host: JobStepEngineHost,
    registration: JobRuntimeRegistration,
    run: JobStepRun,
    name: string,
    until: string,
  ): Promise<void> {
    this.assertStepCall(host, registration, run, name);
    if (run.rescheduled) {
      throw new AlephaError(
        `Job '${registration.name}' called step.sleep('${name}') after reschedule() in the same run. One of them parks the row, not both: a reschedule starts the steps over, a sleep keeps them.`,
      );
    }
    const existing = run.steps[name];
    if (existing && existing.until === undefined) {
      throw new AlephaError(
        `Job '${registration.name}' called a sleep '${name}', but this run recorded '${name}' as a step.run. One name, one kind of step.`,
      );
    }
    if (existing?.requests) {
      throw new AlephaError(
        `Job '${registration.name}' called a sleep '${name}', but this run recorded '${name}' as a step.input. One name, one kind of step.`,
      );
    }
    const entry: JobStep = existing ?? {
      at: this.dt.nowISOString(),
      ms: 0,
      until,
    };
    if (new Date(entry.until!).getTime() <= this.dt.nowMillis()) {
      return;
    }
    const signal = new AlephaError(
      `Job '${registration.name}' is sleeping in step '${name}' until ${entry.until}. This is the signal that unwinds the handler: do not catch it.`,
    );
    run.suspend = { name, entry, signal, intercepted: false };
    throw signal;
  }

  /**
   * `step.input`: the answers when the run's record holds them; otherwise
   * park the run on an input entry until `until`, the way a sleep parks it,
   * and unwind the handler. Reached past `until` unanswered (the sweep woke
   * the run at expiry), the call throws {@link JobInputExpiredError}, which
   * fails the run without a retry.
   */
  public async inputStep(
    host: JobStepEngineHost,
    registration: JobRuntimeRegistration,
    run: JobStepRun,
    name: string,
    requests: Record<string, unknown>,
    until: string,
  ): Promise<Record<string, unknown>> {
    this.assertStepCall(host, registration, run, name);
    if (run.rescheduled) {
      throw new AlephaError(
        `Job '${registration.name}' called step.input('${name}') after reschedule() in the same run. One of them parks the row, not both.`,
      );
    }
    const existing = run.steps[name];
    if (existing && !existing.requests) {
      throw new AlephaError(
        `Job '${registration.name}' called step.input('${name}'), but this run recorded '${name}' as another kind of step. One name, one kind of step.`,
      );
    }
    if (existing?.answers) {
      return existing.answers;
    }
    const entry: JobStep = existing ?? {
      at: this.dt.nowISOString(),
      ms: 0,
      until,
      requests,
    };
    this.assertStepResult(registration.name, name, entry.requests, "requests");
    if (new Date(entry.until!).getTime() <= this.dt.nowMillis()) {
      throw new JobInputExpiredError({
        job: registration.name,
        step: name,
        until: entry.until!,
      });
    }
    const signal = new AlephaError(
      `Job '${registration.name}' is waiting for input '${name}' until ${entry.until}. This is the signal that unwinds the handler: do not catch it.`,
    );
    run.suspend = { name, entry, signal, intercepted: false };
    throw signal;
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
   * {@link JobInputNotAwaitedError}.
   */
  public async answerInput(
    host: JobStepEngineHost,
    executionId: string,
    name: string,
    answers: Record<string, unknown>,
  ): Promise<void> {
    const executions = host.getExecutions();
    const refuse = () =>
      new JobInputNotAwaitedError({ executionId, step: name });
    const row = await executions.findById(executionId).catch(() => undefined);
    const entry = row?.steps?.[name];
    if (
      !row ||
      row.status !== "scheduled" ||
      !entry?.requests ||
      entry.answers !== undefined ||
      (entry.until !== undefined &&
        new Date(entry.until).getTime() <= this.dt.nowMillis())
    ) {
      throw refuse();
    }
    const now = this.dt.nowISOString();
    const steps = { ...row.steps, [name]: { ...entry, answers } };
    try {
      await executions.updateOne(
        {
          id: { eq: executionId },
          status: { eq: "scheduled" },
          updatedAt: { eq: row.updatedAt },
        },
        { steps, scheduledAt: now },
      );
    } catch (e) {
      if (e instanceof DbEntityNotFoundError) {
        throw refuse();
      }
      throw e;
    }
    await host.dispatchDelayed(row.jobName, executionId, now);
  }

  /**
   * The error of a handler that went on after `step.sleep` threw: it caught
   * the signal. Thrown by every later `step.*` or `reschedule()` call, and
   * recorded as the run's failure when the handler resolves or throws
   * anything else.
   */
  public continuedAfterSleep(jobName: string, run: JobStepRun): AlephaError {
    return new AlephaError(
      `Job '${jobName}': the handler continued after step.sleep('${run.suspend?.name}'). A sleep unwinds the handler by throwing; do not catch around it.`,
    );
  }

  /**
   * Record a completed step: ONE fenced, status-guarded `UPDATE` of the
   * whole `steps` object (never a JSON-path update, so the dialects agree),
   * and `attempt: 1` when the row's attempt is not 1 already, which makes the
   * retry budget per step. The run's fence and attempt follow the write.
   *
   * Serialised with the lease heartbeat: it waits for a renewal in flight,
   * and no renewal starts while it is in flight, since a renewal fenced on
   * the old `attempt` landing after it would stop the heartbeat for good.
   *
   * A missed guard ends the activation: the row is no longer this run's.
   * When it was cancelled, the run's signal aborts so the handler takes the
   * cancel path; otherwise (a newer claim holds it) the throw lands in a
   * failure path whose fenced writes all miss, as they should.
   */
  public async writeStep(
    host: JobStepEngineHost,
    registration: JobRuntimeRegistration,
    executionId: string,
    run: JobStepRun,
    abortController: AbortController,
    name: string,
    steps: Record<string, JobStep>,
  ): Promise<void> {
    const executions = host.getExecutions();
    run.lease.stepWriting = true;
    try {
      await run.lease.renewing?.catch(() => undefined);
      const resetAttempt = run.attempt !== 1;
      const written = await host.guardedUpdate(
        executionId,
        ["running"],
        resetAttempt ? { steps, attempt: 1 } : { steps },
        "step",
        run.fence,
      );
      if (!written) {
        const current = await executions
          .findById(executionId)
          .catch(() => undefined);
        if (current?.status === "cancelled") {
          if (!abortController.signal.aborted) {
            abortController.abort(
              new AbortedError(`Job execution ${executionId} cancelled`),
            );
          }
          throw abortController.signal.reason;
        }
        throw new AlephaError(
          `Job '${registration.name}' could not record step '${name}': execution ${executionId} is no longer held by this run (its lease went to a newer attempt, or it left 'running').`,
        );
      }
      run.steps = steps;
      if (resetAttempt) {
        run.attempt = 1;
        run.fence.attempt = 1;
      }
    } finally {
      run.lease.stepWriting = false;
    }
  }
}
