import { $hook, $inject, AbortedError, Alepha, AlephaError } from "alepha";
import { type DateTime, DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { Tracer } from "alepha/tracing";
import { parseCronExpression } from "cron-schedule";

/**
 * The single registry of cron expressions in the container.
 *
 * `$job({ cron })` registers here; the Cloudflare build reads the registry to
 * emit native platform triggers. `createCronJob(name, expression, handler)`
 * registers a raw tick directly - no distributed lock, no run history, no
 * retries: on multiple replicas every replica fires. Use `$job({ cron })`
 * unless a database is genuinely unavailable.
 */
export class CronProvider {
  public static readonly id: string = "alepha.scheduler.CronProvider";
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly alepha = $inject(Alepha);
  protected readonly tracer = $inject(Tracer);
  protected readonly log = $logger();
  protected readonly cronJobs: Array<CronJob> = [];

  /**
   * Every registered cron job, in registration order. The Cloudflare build
   * reads the expressions from here.
   */
  public getCronJobs(): Array<CronJob> {
    return this.cronJobs;
  }

  protected readonly start = $hook({
    on: "start",
    priority: "last",
    handler: () => {
      if (this.alepha.isServerless()) {
        this.log.info("Ignoring cron jobs in serverless environment");
        return;
      }

      for (const cron of this.cronJobs) {
        if (!cron.running) {
          cron.running = true;
          this.log.debug(
            `Starting cron task '${cron.name}' with '${cron.expression}'`,
          );
          this.run(cron);
        }
      }
    },
  });

  protected readonly stop = $hook({
    on: "stop",
    priority: "first",
    handler: () => {
      for (const cron of this.cronJobs) {
        this.abort(cron);
      }
    },
  });

  /**
   * Generic serverless cron trigger: runs the job named by a
   * `serverless:cron:triggered` event, in process. Nothing in the framework
   * emits that event. It is there for an app whose platform calls it on a
   * schedule and whose entry point emits it; Cloudflare Workers go through
   * `cloudflare:scheduled` instead.
   */
  protected readonly onServerlessCron = $hook({
    on: "serverless:cron:triggered",
    handler: async ({ name }) => {
      await this.trigger(name);
    },
  });

  protected boot(name: string | CronJob) {
    const cron =
      typeof name === "string"
        ? this.cronJobs.find((c) => c.name === name)
        : name;

    if (!cron) {
      return;
    }

    // Same guard as the `start` hook: a job registered after start (e.g.
    // `createCronJob(..., start: true)`) must not spin up a timer loop in an
    // environment where the start hook refuses to.
    if (this.alepha.isServerless()) {
      this.log.debug(
        `Ignoring cron job '${cron.name}' in serverless environment`,
      );
      return;
    }

    cron.running = true;

    this.log.debug(
      `Starting cron task '${cron.name}' with '${cron.expression}'`,
    );

    this.run(cron);
  }

  public abort(name: string | CronJob): void {
    const cron =
      typeof name === "string"
        ? this.cronJobs.find((c) => c.name === name)
        : name;

    if (!cron?.running) {
      return;
    }

    cron.running = false;
    const reason = new AbortedError(`Cron task '${cron.name}' stopped`);
    cron.abort?.abort(reason);
    cron.tick?.abort(reason);
    this.log.debug(`Cron task '${cron.name}' stopped`);
  }

  /**
   * Registers a cron job.
   *
   * `$job({ cron })` registers through here automatically. Call this
   * directly when you need a bare periodic tick with no database: you get
   * no run history, no retry and no admin view in exchange.
   *
   * A job registered before the app starts begins ticking at start. One
   * registered later ticks only when `start` is true. In a serverless
   * environment no job ever ticks on a timer, whatever `start` says: the
   * platform's own trigger runs it.
   */
  public createCronJob(
    name: string,
    expression: string,
    handler: (context: { now: DateTime }) => Promise<void>,
    start?: boolean,
  ): void {
    const cron: CronJob = {
      name,
      cron: this.parseCronJob(name, expression),
      expression,
      handler,
    };

    this.cronJobs.push(cron);

    if (start && this.alepha.isStarted()) {
      this.boot(cron);
    }
  }

  /**
   * Validates that the name is unused and the expression parses.
   */
  protected parseCronJob(name: string, expression: string): CronSchedule {
    if (this.cronJobs.some((job) => job.name === name)) {
      throw new AlephaError(`Cron job '${name}' is already registered`);
    }

    try {
      return parseCronExpression(expression);
    } catch (error) {
      throw new AlephaError(
        `Invalid cron expression '${expression}' for cron job '${name}'`,
        { cause: error },
      );
    }
  }

  protected run(task: CronJob, now = this.dt.now()): void {
    if (!task.running) {
      return;
    }

    const [nextRun] = task.cron.getNextDates(1, now.toDate());
    if (!nextRun) {
      return;
    }

    const duration = nextRun.getTime() - now.toDate().getTime();
    const abort = new AbortController();
    task.abort = abort;

    this.dt
      .wait(duration, {
        now: now.valueOf(),
        signal: abort.signal,
      })
      .then(() => {
        if (!task.running) {
          this.log.trace("Cron task stopped before execution");
          return;
        }

        this.log.trace("Running cron task");

        if (task.executing) {
          this.log.warn(
            `Cron task '${task.name}' is still running, skipping this invocation`,
          );
          void this.alepha.events.emit(
            "scheduler:cron:overlapped",
            { name: task.name, expression: task.expression },
            { catch: true },
          );
          this.run(task, this.dt.of(nextRun));
          return;
        }

        task.executing = true;
        // The tick's own signal, aborted when the task stops (#E85), so
        // what the handler calls stops with it.
        const tick = new AbortController();
        task.tick = tick;
        this.alepha.context
          .run(() => this.tick(task, this.dt.of(nextRun)), {
            signal: tick.signal,
          })
          .catch((err) => {
            this.log.error("Error in cron task:", err);
          })
          .finally(() => {
            task.executing = false;
            if (task.tick === tick) {
              task.tick = undefined;
            }
          });

        this.run(task, this.dt.of(nextRun));
      })
      .catch((err) => {
        this.log.warn("Issue during cron waiting timer", err as Error);
      });
  }

  /**
   * Run one tick of `task` under its root span, `cron <name>`.
   */
  protected tick(task: CronJob, now: DateTime): Promise<void> {
    if (!this.tracer.recording) {
      return task.handler({ now });
    }
    return this.tracer.startRoot(
      `cron ${task.name}`,
      { attributes: { "alepha.cron.name": task.name } },
      () => task.handler({ now }),
    );
  }

  /**
   * Trigger a specific cron job by name.
   */
  public async trigger(name: string): Promise<void> {
    const job = this.cronJobs.find((j) => j.name === name);
    if (!job) {
      this.log.warn(`Cron job '${name}' not found`);
      return;
    }
    await this.runJobs([job], this.dt.now());
  }

  /**
   * Run multiple cron jobs in parallel.
   *
   * Shares the overlap guard with the timer loop: a job whose previous
   * invocation is still in flight, scheduled or triggered, is skipped, so
   * a manual `trigger()` (or a burst of serverless cron events) can never
   * run the same job concurrently with itself.
   */
  protected async runJobs(jobs: CronJob[], now: DateTime): Promise<void> {
    const results = await Promise.allSettled(
      jobs.map(async (job) => {
        if (job.executing) {
          this.log.warn(
            `Cron job '${job.name}' is still running, skipping this invocation`,
          );
          await this.alepha.events.emit(
            "scheduler:cron:overlapped",
            { name: job.name, expression: job.expression },
            { catch: true },
          );
          return;
        }

        job.executing = true;
        this.log.debug(`Running cron job '${job.name}'`);
        try {
          await this.tick(job, now);
          this.log.debug(`Cron job '${job.name}' completed`);
        } catch (error) {
          this.log.error(`Cron job '${job.name}' failed`, error);
          throw error;
        } finally {
          job.executing = false;
        }
      }),
    );

    const failures = results.filter((r) => r.status === "rejected");
    if (failures.length > 0) {
      // A summary: each failure was already logged at error level above.
      this.log.warn(`${failures.length}/${jobs.length} cron jobs failed`);
    }
  }
}

export interface CronJob {
  name: string;
  expression: string;
  handler: (context: { now: DateTime }) => Promise<void>;
  cron: CronSchedule;
  running?: boolean;
  executing?: boolean;
  /**
   * Cancels the wait before the next tick. Set while the timer loop waits,
   * so never in a serverless environment, where no loop runs.
   */
  abort?: AbortController;
  /**
   * The running tick's signal, aborted when the task stops.
   */
  tick?: AbortController;
}

/**
 * The part of a parsed cron expression the providers call.
 *
 * `cron-schedule` ships inside `alepha`, so a published declaration cannot
 * name its `Cron`, which satisfies this.
 */
export interface CronSchedule {
  getNextDates(amount: number, startDate?: Date): Date[];
  matchDate(date: Date): boolean;
}
