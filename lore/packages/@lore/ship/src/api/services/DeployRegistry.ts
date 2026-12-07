import { $inject } from "alepha";
import { DateTimeProvider, type Timeout } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { type Deployment, deployments } from "../entities/deployments.ts";
import { DeployEventSources } from "./DeployEventSources.ts";

/**
 * One line of a deploy's log.
 */
export interface DeployLogLine {
  at: string;
  text: string;
}

/**
 * A run's log while this process writes it: the lines, when the run
 * started, the timer of the next write, and the write in flight.
 */
interface OpenDeployLog {
  log: DeployLogLine[];
  startedAt?: string;
  timer?: Timeout;
  writing: Promise<void>;
}

/**
 * Where a deploy's status and log go: straight onto the `deployments` row.
 *
 * ## ⚠️ Nothing here throws
 *
 * By the time most lines are written a Worker has been uploaded and a database
 * migrated. A deploy that failed because its own LOG could not be written would
 * report failure for work that succeeded, and the operator would retry a run
 * that already landed. Every method swallows and logs instead, so a lost line
 * costs a gap in the log and nothing else.
 *
 * ## ⚠️ The log is bounded, and that is not tidiness
 *
 * A deploy that loops, or an adapter that logs per asset, writes a row that
 * grows without limit into a database with a 10 GB ceiling and no sweep job for
 * this table. {@link MAX_LOG_LINES} trims the oldest and leaves a line saying
 * so, because a truncated log that does not say it is truncated reads as a
 * complete one - and the missing lines are exactly the ones somebody is
 * debugging.
 *
 * ## `deploymentId` is optional throughout
 *
 * A deploy driven from a test, or from the CLI against an instance with no row
 * yet, has nothing to write against and must still run. The Worker's own log
 * still gets every line.
 */
export class DeployRegistry {
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly rows = $repository(deployments);
  protected readonly eventSources = $inject(DeployEventSources);

  /**
   * How many lines one deploy's log keeps.
   *
   * A real deploy writes about a dozen: one per orchestrator step, plus the
   * fetch, the unpack and the outcome. 200 leaves room for an adapter that
   * says more without leaving room for one that never stops.
   */
  public static readonly MAX_LOG_LINES = 200;

  /**
   * How long a line may wait in memory before the log is written (#Q4766).
   * A run killed mid-deploy loses at most this much of its log.
   */
  public static readonly FLUSH_MS = 2_000;

  protected forget(deploymentId: string | undefined): void {
    if (deploymentId) {
      const open = this.open.get(deploymentId);
      if (open?.timer) {
        this.dateTime.clearTimeout(open.timer);
        open.timer = undefined;
      }
      this.open.delete(deploymentId);
      this.startedHere.delete(deploymentId);
    }
  }

  /**
   * The run's log as it stands, once any write in flight has landed, and the
   * run forgotten: what a terminal patch writes together with its status, in
   * the same statement (#Q4766). `undefined` when this process holds no log
   * for the run, so the patch leaves the column alone.
   */
  protected async settle(
    deploymentId: string | undefined,
  ): Promise<DeployLogLine[] | undefined> {
    if (!deploymentId) return undefined;
    const open = this.open.get(deploymentId);
    this.forget(deploymentId);
    if (!open) return undefined;
    await open.writing;
    return open.log;
  }

  /**
   * The runs this process has started, so a second `started` for one is a
   * no-op. Kept apart from the open logs: a line written while a run is still
   * queued (waiting for a slot) opens its log without starting it.
   */
  protected readonly startedHere = new Set<string>();

  /**
   * The run is picked up: status `running`, and a first line saying how long
   * it waited in the queue.
   *
   * ⚠️ The wait is the one cost no step line can show, because every line
   * after this one is timed from `startedAt`. A first deploy of one copy
   * spent 5.6 s there before its first line, which is time a user waits
   * through all the same.
   */
  public async started(deploymentId?: string): Promise<void> {
    // Already started by this process (`DeployService.run` starts the row the
    // moment it takes a slot, then the runner asks again): once is the line.
    if (deploymentId && this.startedHere.has(deploymentId)) {
      return;
    }
    if (deploymentId) {
      this.startedHere.add(deploymentId);
      if (this.startedHere.size > DeployRegistry.MAX_OPEN_LOGS) {
        const oldest = this.startedHere.values().next().value;
        if (oldest !== undefined) this.startedHere.delete(oldest);
      }
    }
    const now = this.dateTime.nowMillis();
    await this.patch(deploymentId, {
      status: "running",
      startedAt: new Date(now).toISOString(),
    });
    if (!deploymentId) {
      return;
    }
    try {
      const row = await this.rows.findById(deploymentId);
      if (row) {
        // Seeds the run's log, so no later line reads the row again.
        this.remember(deploymentId, row.log ?? [], row.startedAt);
      }
      const queuedAt = row?.createdAt ? Date.parse(row.createdAt) : Number.NaN;
      if (Number.isFinite(queuedAt)) {
        await this.line(
          deploymentId,
          `Started after ${this.seconds(now - queuedAt)} queued`,
        );
      }
    } catch (error) {
      this.log.warn("Could not record the queue wait", { error });
    }
  }

  public async succeeded(
    deploymentId: string | undefined,
    outcome: {
      url?: string;
      versionId?: string;
      migrationsApplied?: number;
      database?: string;
    } = {},
  ): Promise<boolean> {
    if (outcome.url) {
      await this.line(deploymentId, `Deployed to ${outcome.url}`);
    }
    const log = await this.settle(deploymentId);
    return this.patch(deploymentId, {
      ...(log ? { log } : {}),
      status: "succeeded",
      url: outcome.url,
      versionId: outcome.versionId,
      migrationsApplied: outcome.migrationsApplied,
      database: outcome.database,
      finishedAt: new Date(this.dateTime.nowMillis()).toISOString(),
    });
  }

  public async failed(
    deploymentId: string | undefined,
    reason?: string,
  ): Promise<boolean> {
    if (reason) {
      await this.line(deploymentId, `Failed: ${reason}`);
    }
    const log = await this.settle(deploymentId);
    return this.patch(deploymentId, {
      ...(log ? { log } : {}),
      status: "failed",
      error: reason?.slice(0, 2_000),
      finishedAt: new Date(this.dateTime.nowMillis()).toISOString(),
    });
  }

  public async cancelled(deploymentId?: string): Promise<void> {
    await this.line(deploymentId, "Cancelled");
    const log = await this.settle(deploymentId);
    await this.patch(deploymentId, {
      ...(log ? { log } : {}),
      status: "cancelled",
      finishedAt: new Date(this.dateTime.nowMillis()).toISOString(),
    });
  }

  /**
   * One line, appended in memory, and the log written at most every
   * {@link FLUSH_MS} (#Q4766), and always with the run's terminal status.
   *
   * ⚠️ **The log is kept in memory for the run, and written whole.** It used
   * to read the row before every line (#Q3384), then to write the whole
   * column on every line: an alepha.dev deploy wrote it a dozen times in a
   * few seconds, and one of those writes hit `D1 query timed out`. The first
   * line of a run reads the row once (or {@link started} seeds it); every
   * line appends in memory, and one timer per run writes the bounded log
   * back. A run killed mid-deploy shows how far it got, less the last two
   * seconds at most.
   *
   * ⚠️ It needs no lock: a deploy is one job execution writing its own row,
   * and two runs against one instance are two rows. The writes of one run
   * are chained, so an older log never lands over a newer one, and a line
   * is appended synchronously, so two lines written at once both stay. A
   * line some other process appended meanwhile would be overwritten, which
   * is a gap in a log, the failure this method is already allowed to have.
   */
  public async line(
    deploymentId: string | undefined,
    text: string,
  ): Promise<void> {
    this.log.info(text, { deploymentId });
    if (!deploymentId) {
      return;
    }
    try {
      let open = this.open.get(deploymentId);
      if (!open) {
        // Only what the append needs, by primary key (#Q2682).
        const [row] = await this.rows.findMany({
          columns: ["log", "startedAt"],
          where: { id: { eq: deploymentId } },
          limit: 1,
        });
        if (!row) {
          return;
        }
        open = this.remember(deploymentId, row.log ?? [], row.startedAt);
      }
      open.log = this.appended(open.log, this.timed(open.startedAt, text));
      this.schedule(deploymentId, open);
    } catch (error) {
      this.log.warn("Could not record a deploy log line", { error });
    }
  }

  /**
   * The logs of the runs this process is writing, by deployment id. Dropped
   * at the run's terminal state; bounded, so a run that never reaches one
   * (its isolate killed) cannot make it grow.
   */
  protected readonly open = new Map<string, OpenDeployLog>();

  protected static readonly MAX_OPEN_LOGS = 64;

  protected remember(
    deploymentId: string,
    log: DeployLogLine[],
    startedAt?: string,
  ): OpenDeployLog {
    if (this.open.size >= DeployRegistry.MAX_OPEN_LOGS) {
      const oldest = this.open.keys().next().value;
      if (oldest !== undefined) {
        // Written before it is dropped, so no line it holds is lost.
        const evicted = this.open.get(oldest);
        if (evicted?.timer) void this.write(oldest, evicted);
        this.open.delete(oldest);
      }
    }
    const entry: OpenDeployLog = {
      log,
      startedAt,
      writing: Promise.resolve(),
    };
    this.open.set(deploymentId, entry);
    return entry;
  }

  /**
   * Writes the run's pending lines now, rather than at its timer: for a
   * caller whose invocation ends before the timer would fire (a job that
   * reschedules itself), where a timer left armed never runs. Never throws.
   */
  public async flush(deploymentId: string | undefined): Promise<void> {
    if (!deploymentId) return;
    const open = this.open.get(deploymentId);
    if (open?.timer) await this.write(deploymentId, open);
  }

  /**
   * Arms the run's one timer, unless it is armed: the lines that arrive
   * before it fires go out in its one write.
   */
  protected schedule(deploymentId: string, open: OpenDeployLog): void {
    if (open.timer) return;
    open.timer = this.dateTime.createTimeout(() => {
      open.timer = undefined;
      void this.write(deploymentId, open);
    }, DeployRegistry.FLUSH_MS);
  }

  /**
   * Writes the log as it stands, after any write of this run still in
   * flight. Never throws: a lost write is a gap in a log.
   */
  protected write(deploymentId: string, open: OpenDeployLog): Promise<void> {
    if (open.timer) {
      this.dateTime.clearTimeout(open.timer);
      open.timer = undefined;
    }
    const log = open.log;
    const previous = open.writing;
    open.writing = (async () => {
      await previous;
      try {
        await this.rows.updateById(deploymentId, { log });
      } catch (error) {
        this.log.warn("Could not record a deploy log line", { error });
      }
    })();
    return open.writing;
  }

  /**
   * The line as the reader sees it: `+12.3s ` in front, the time since the run
   * started.
   *
   * ## ⚠️ In the TEXT, although every line already carries `at`
   *
   * Nothing a person reads shows `at`: the Deploy tab joins the texts, and the
   * MCP `deploy_status` tool answers texts only. A step is logged when it
   * STARTS, so the gap between two prefixes is what the first one cost, and
   * the costs are readable straight off the log a user already has open.
   *
   * Left bare for a row that never started, which is only ever a line written
   * outside a run.
   */
  protected timed(startedAt: string | undefined, text: string): string {
    const started = startedAt ? Date.parse(startedAt) : Number.NaN;
    if (!Number.isFinite(started)) {
      return text;
    }
    return `+${this.seconds(this.dateTime.nowMillis() - started)} ${text}`;
  }

  /**
   * Milliseconds as seconds with one decimal, never negative: two clocks that
   * disagree by a few milliseconds must not print `+-0.0s`.
   */
  protected seconds(millis: number): string {
    return `${(Math.max(0, millis) / 1000).toFixed(1)}s`;
  }

  /**
   * The log with one line added, trimmed if that took it over the bound.
   */
  protected appended(existing: DeployLogLine[], text: string): DeployLogLine[] {
    const at = new Date(this.dateTime.nowMillis()).toISOString();
    const next = [...existing, { at, text: text.slice(0, 500) }];
    if (next.length <= DeployRegistry.MAX_LOG_LINES) {
      return next;
    }
    // The oldest go, and the reader is told. A log that silently lost its
    // first half looks like a deploy that started in the middle.
    const dropped = next.length - DeployRegistry.MAX_LOG_LINES;
    return [
      { at, text: `... ${dropped} earlier line(s) dropped` },
      ...next.slice(dropped + 1),
    ];
  }

  protected async patch(
    deploymentId: string | undefined,
    values: Partial<Deployment>,
  ): Promise<boolean> {
    if (!deploymentId) return false;
    try {
      if (values.status === "succeeded" || values.status === "failed")
        return await this.eventSources.terminal(deploymentId, values);
      await this.rows.updateById(deploymentId, values);
      return true;
    } catch (error) {
      this.log.warn("Could not record a deploy status and its event", {
        deploymentId,
        requestedStatus: values.status,
        error,
      });
      return false;
    }
  }
}
