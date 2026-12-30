import {
  JobCiRunRegistry,
  type JobCiRunQuery,
  type JobCiStepLogQuery,
} from "@lore/core/api";
import {
  type JobCiJob,
  type JobCiRun,
  JobCiRuns,
  type JobCiState,
  type JobCiStep,
  type JobCiTask,
  machines,
} from "@lore/core/schemas";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { NotFoundError } from "alepha/server";

import { type CodeCiJobRow, codeCiJobs } from "../entities/codeCiJobs.ts";
import { type CodeCiRunRow, codeCiRuns } from "../entities/codeCiRuns.ts";
import { CI_JOB_TERMINAL, type CiJobStatus } from "../schemas/ciRunValues.ts";
import type { CiLogEntry, CiLogStep } from "./CiLogFold.ts";
import { CiLogFollower } from "./CiLogFollower.ts";

/**
 * Lore CI's side of the runs agent jobs start (#E266).
 *
 * The steps come from the run's snapshot, how each ended from what the
 * machine answered, and what a running job is at from its log. What a step
 * usually takes, and the tasks still to come, are the last passed run's.
 */
export class LoreJobCiRuns {
  /**
   * How many runs one read answers.
   */
  public static readonly MAX_RUNS = 30;

  /**
   * How many of a live step's last lines, and of a failed one's, come with
   * the run.
   */
  public static readonly LIVE_LINES = 3;
  public static readonly FAILED_LINES = 60;

  protected readonly log = $logger();
  protected readonly registry = $inject(JobCiRunRegistry);
  protected readonly follower = $inject(CiLogFollower);
  protected readonly runs = $repository(codeCiRuns);
  protected readonly ciJobs = $repository(codeCiJobs);
  protected readonly machines = $repository(machines);

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.registry.register({
        ci: "lore",
        requires: "code:read",
        list: (projectId, query) => this.list(projectId, query),
        stepLog: (projectId, query) => this.stepLog(projectId, query),
      });
    },
  });

  public async list(
    projectId: number,
    query: JobCiRunQuery,
  ): Promise<JobCiRun[]> {
    const rows = await this.runs.findMany({
      where: query.jobIds
        ? {
            projectId: { eq: projectId },
            or: [
              { startedByJobId: { inArray: query.jobIds } },
              { parentJobId: { inArray: query.jobIds } },
            ],
          }
        : {
            projectId: { eq: projectId },
            status: { inArray: ["queued", "running"] },
            or: [
              { startedByJobId: { isNotNull: true } },
              { parentJobId: { isNotNull: true } },
            ],
          },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: LoreJobCiRuns.MAX_RUNS,
    });
    if (rows.length === 0) return [];
    const jobs = await this.ciJobs.findMany({
      where: { runId: { inArray: rows.map((it) => it.id) } },
      orderBy: [{ column: "createdAt", direction: "asc" }],
    });
    const machineIds = [
      ...new Set(jobs.flatMap((it) => (it.machineId ? [it.machineId] : []))),
    ];
    const slugs = new Map(
      machineIds.length
        ? (
            await this.machines.findMany({
              where: { id: { inArray: machineIds } },
              columns: ["id", "slug"],
            })
          ).map((it) => [it.id, it.slug])
        : [],
    );
    const usual = await this.usual(rows);
    return Promise.all(
      rows.map((row) =>
        this.toRun(
          row,
          this.inOrder(
            row,
            jobs.filter((it) => it.runId === row.id),
          ),
          usual.get(LoreJobCiRuns.pipelineKey(row)),
          slugs,
        ),
      ),
    );
  }

  public async stepLog(
    projectId: number,
    query: JobCiStepLogQuery,
  ): Promise<string[]> {
    const job = await this.ciJobs.findById(query.ciJobId);
    const run =
      job &&
      (await this.runs.findOne({
        where: { id: { eq: job.runId }, projectId: { eq: projectId } },
      }));
    if (!job?.hostJobId || !run) throw new NotFoundError("No such CI job");
    const steps = await this.follower.steps(
      job.hostJobId,
      CI_JOB_TERMINAL.includes(job.status),
    );
    const step = steps.find((it) => it.index === query.step);
    const entry = query.task === undefined ? step : step?.tasks[query.task];
    return entry?.lines ?? [];
  }

  // ---- internals ---------------------------------------------------------

  protected static pipelineKey(run: CodeCiRunRow): string {
    return `${run.repositoryId}:${run.pipelineSlug}`;
  }

  /**
   * The jobs as the pipeline declares them: they were created at once, so
   * their dates say nothing of their order.
   */
  protected inOrder(run: CodeCiRunRow, jobs: CodeCiJobRow[]): CodeCiJobRow[] {
    const keys = Object.keys(run.snapshot);
    return jobs.toSorted(
      (a, b) => keys.indexOf(a.jobKey) - keys.indexOf(b.jobKey),
    );
  }

  /**
   * The last run that passed of each pipeline read, with its jobs.
   */
  protected async usual(rows: CodeCiRunRow[]): Promise<Map<string, UsualRun>> {
    const found = new Map<string, UsualRun>();
    const pipelines = new Map(
      rows.map((row) => [LoreJobCiRuns.pipelineKey(row), row]),
    );
    await Promise.all(
      [...pipelines].map(async ([key, row]) => {
        const [run] = await this.runs.findMany({
          where: {
            repositoryId: { eq: row.repositoryId },
            pipelineSlug: { eq: row.pipelineSlug },
            status: { eq: "succeeded" },
          },
          orderBy: [{ column: "createdAt", direction: "desc" }],
          limit: 1,
        });
        if (!run) return;
        const jobs = await this.ciJobs.findMany({
          where: { runId: { eq: run.id } },
        });
        found.set(key, { run, jobs });
      }),
    );
    return found;
  }

  protected async toRun(
    row: CodeCiRunRow,
    jobs: CodeCiJobRow[],
    usual: UsualRun | undefined,
    slugs: Map<string, string>,
  ): Promise<JobCiRun> {
    const waitsFor = jobs
      .filter((it) => it.machineId)
      .map((it) => slugs.get(it.machineId!))
      .find(Boolean);
    const inputs = JobCiRuns.inputs(row.inputs);
    const usualMs = LoreJobCiRuns.between(
      usual?.run.startedAt,
      usual?.run.endedAt,
    );
    const timedOut = jobs.some((it) => it.status === "timed_out");
    return {
      ci: "lore",
      id: row.id,
      jobId: (row.startedByJobId ?? row.parentJobId)!,
      name: row.pipelineName,
      ref: row.ref,
      ...(inputs.length ? { inputs } : {}),
      status:
        row.status === "succeeded"
          ? "passed"
          : row.status === "failed" && timedOut
            ? "timed_out"
            : row.status,
      ...(row.status === "queued" && waitsFor ? { waitsFor } : {}),
      number: row.runNumber,
      requestedAt: row.createdAt,
      ...(row.startedAt ? { startedAt: row.startedAt } : {}),
      ...(row.endedAt ? { endedAt: row.endedAt } : {}),
      ...(usualMs ? { usualMs } : {}),
      jobs: await Promise.all(
        jobs.map((job) =>
          this.toJob(
            row,
            job,
            usual?.jobs.find((it) => it.jobKey === job.jobKey),
          ),
        ),
      ),
    };
  }

  protected async toJob(
    run: CodeCiRunRow,
    job: CodeCiJobRow,
    usual: CodeCiJobRow | undefined,
  ): Promise<JobCiJob> {
    const [logged, before] = await Promise.all([
      job.status === "queued" ? [] : this.logOf(job),
      usual && usual.id !== job.id ? this.logOf(usual) : [],
    ]);
    const usualMs = LoreJobCiRuns.between(usual?.startedAt, usual?.endedAt);
    return {
      id: job.id,
      name: job.name,
      state: LoreJobCiRuns.JOB_STATES[job.status],
      ...(job.startedAt ? { startedAt: job.startedAt } : {}),
      ...(job.endedAt ? { endedAt: job.endedAt } : {}),
      ...(usualMs ? { usualMs } : {}),
      steps: this.steps(run, job, usual, logged, before),
    };
  }

  /**
   * A log that cannot be read (one past its days in the bucket) leaves the
   * steps without their tasks and lines.
   */
  protected async logOf(job: CodeCiJobRow): Promise<CiLogStep[]> {
    if (!job.hostJobId) return [];
    try {
      return await this.follower.steps(
        job.hostJobId,
        CI_JOB_TERMINAL.includes(job.status),
      );
    } catch (error) {
      this.log.debug("A CI job's log could not be read", {
        ciJobId: job.id,
        error,
      });
      return [];
    }
  }

  protected static readonly JOB_STATES: Record<CiJobStatus, JobCiState> = {
    queued: "pending",
    running: "running",
    succeeded: "passed",
    failed: "failed",
    timed_out: "failed",
    cancelled: "skipped",
    skipped: "skipped",
  };

  protected steps(
    run: CodeCiRunRow,
    job: CodeCiJobRow,
    usual: CodeCiJobRow | undefined,
    logged: CiLogStep[],
    before: CiLogStep[],
  ): JobCiStep[] {
    const ended = CI_JOB_TERMINAL.includes(job.status);
    // The log says when a step ended and not when it began: each begins
    // where the one before ended.
    let clock = job.startedAt ? Date.parse(job.startedAt) : Number.NaN;
    return (run.snapshot[job.jobKey]?.steps ?? []).map((declared, index) => {
      const said = job.stepsSummary?.find((it) => it.index === index);
      const log = logged.find((it) => it.index === index);
      const past = usual?.stepsSummary?.find((it) => it.name === declared.name);
      const pastLog = before.find((it) => it.name === declared.name);
      const startedAt =
        said?.startedAt ?? (log ? LoreJobCiRuns.iso(clock) : undefined);
      const ms = said?.durationMs ?? log?.ms;
      if (startedAt) clock = Date.parse(startedAt);
      const begun = clock;
      if (ms !== undefined) clock += ms;

      const state: JobCiState = said
        ? LoreJobCiRuns.stepState(said.status, ended, job.status)
        : log
          ? LoreJobCiRuns.logState(log, ended, job.status)
          : ended
            ? "skipped"
            : "pending";
      const usualMs = past?.durationMs ?? pastLog?.ms;
      const tasks = this.tasks(
        log,
        pastLog,
        begun,
        state,
        ended && job.status !== "cancelled",
      );
      return {
        name: declared.name,
        state,
        ...(startedAt ? { startedAt } : {}),
        ...(ms !== undefined ? { ms } : {}),
        ...(usualMs !== undefined ? { usualMs } : {}),
        ...(tasks.length ? { tasks } : LoreJobCiRuns.lines(log, state)),
      };
    });
  }

  /**
   * The tasks a step said it ran, then those the last passed run says are to
   * come.
   */
  protected tasks(
    log: CiLogStep | undefined,
    before: CiLogStep | undefined,
    begun: number,
    step: JobCiState,
    diedHere: boolean,
  ): JobCiTask[] {
    const past = before?.tasks ?? [];
    const usualOf = (name: string) => past.find((it) => it.name === name)?.ms;
    let clock = begun;
    const ran = (log?.tasks ?? []).map((task): JobCiTask => {
      const startedAt = LoreJobCiRuns.iso(clock);
      if (task.ms !== undefined) clock += task.ms;
      const usualMs = usualOf(task.name);
      const state: JobCiState =
        task.exitCode === undefined
          ? step === "running"
            ? "running"
            : diedHere
              ? "failed"
              : "skipped"
          : task.exitCode === 0
            ? "passed"
            : "failed";
      return {
        name: task.name,
        state,
        ...(startedAt ? { startedAt } : {}),
        ...(task.ms !== undefined ? { ms: task.ms } : {}),
        ...(usualMs !== undefined ? { usualMs } : {}),
        ...LoreJobCiRuns.lines(task, state),
      };
    });
    if (step === "passed") return ran;
    // A step that ran without saying a task is not one that has them.
    if (step !== "pending" && step !== "running" && ran.length === 0) return [];
    if (step === "running" && ran.length === 0 && (log?.lines.length ?? 0) > 20)
      return [];
    const seen = new Set(ran.map((it) => it.name));
    const next = past
      .filter((it) => !seen.has(it.name))
      .map((it): JobCiTask => ({
        name: it.name,
        state: step === "running" || step === "pending" ? "pending" : "skipped",
        ...(it.ms !== undefined ? { usualMs: it.ms } : {}),
      }));
    return [...ran, ...next];
  }

  protected static lines(
    entry: CiLogEntry | undefined,
    state: JobCiState,
  ): { lines?: string[]; log?: boolean } {
    if (!entry?.lines.length) return {};
    const count =
      state === "running"
        ? LoreJobCiRuns.LIVE_LINES
        : state === "failed"
          ? LoreJobCiRuns.FAILED_LINES
          : 0;
    return {
      log: true,
      ...(count ? { lines: entry.lines.slice(-count) } : {}),
    };
  }

  protected static stepState(
    status: string,
    ended: boolean,
    job: CiJobStatus,
  ): JobCiState {
    if (status === "succeeded") return "passed";
    if (status === "failed" || status === "timed_out") return "failed";
    if (status === "cancelled" || status === "skipped") return "skipped";
    if (!ended) return status === "running" ? "running" : "pending";
    return status === "running" && job !== "cancelled" ? "failed" : "skipped";
  }

  protected static logState(
    log: CiLogStep,
    ended: boolean,
    job: CiJobStatus,
  ): JobCiState {
    if (log.exitCode !== undefined) {
      return log.exitCode === 0 ? "passed" : "failed";
    }
    if (!ended) return "running";
    return job === "cancelled" ? "skipped" : "failed";
  }

  protected static between(from?: string, to?: string): number | undefined {
    if (!from || !to) return undefined;
    const ms = Date.parse(to) - Date.parse(from);
    return ms > 0 ? ms : undefined;
  }

  protected static iso(ms: number): string | undefined {
    return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
  }
}

interface UsualRun {
  run: CodeCiRunRow;
  jobs: CodeCiJobRow[];
}
