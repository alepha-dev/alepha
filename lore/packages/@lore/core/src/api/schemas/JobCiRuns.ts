import type { JobCiJob, JobCiRun } from "./jobCiRunSchema.ts";
import type { JobCiState, JobCiStep, JobCiTask } from "./jobCiStepSchema.ts";

/**
 * How far a run is, in the unit it is counted by: the steps of its only job,
 * or its jobs.
 */
export interface JobCiCounts {
  total: number;
  ended: number;
  failed: number;
  running: number;
}

/**
 * The jobs of one matrix, or a job on its own.
 */
export interface JobCiGroup {
  name: string;
  state: JobCiState;
  jobs: JobCiJob[];
}

/**
 * Reads a CI run (#E266). Pure and browser-loadable.
 */
export class JobCiRuns {
  /**
   * It has not ended.
   */
  public static moving(run: JobCiRun): boolean {
    return !run.endedAt && !JobCiRuns.over(run);
  }

  public static over(run: JobCiRun): boolean {
    return (
      run.status === "passed" ||
      run.status === "failed" ||
      run.status === "timed_out" ||
      run.status === "cancelled"
    );
  }

  /**
   * Asked for, and nothing of it runs yet.
   */
  public static waits(run: JobCiRun): boolean {
    return run.status === "starting" || run.status === "queued";
  }

  /**
   * Something in it failed already.
   */
  public static failed(run: JobCiRun): boolean {
    return (
      run.status === "failed" ||
      run.status === "timed_out" ||
      run.jobs.some((job) => job.state === "failed")
    );
  }

  /**
   * A run's inputs in few words: the value of each, the name of a switch
   * that is on, and nothing for one that is off.
   */
  public static inputs(
    given: Record<string, string | boolean> | undefined,
  ): string[] {
    return Object.entries(given ?? {}).flatMap(([name, value]) => {
      const text = String(value).trim();
      if (!text || text === "false") return [];
      return [text === "true" ? name : text];
    });
  }

  /**
   * What a job is made of: a step that says its tasks counts by them.
   */
  public static tasks(job: JobCiJob): JobCiTask[] {
    return job.steps.flatMap((step) =>
      step.tasks?.length ? step.tasks : [step],
    );
  }

  public static counts(run: JobCiRun): JobCiCounts {
    const [only] = run.jobs;
    const items: ReadonlyArray<{ state: JobCiState }> =
      only && run.jobs.length === 1 ? JobCiRuns.tasks(only) : run.jobs;
    const count = (...states: JobCiState[]) =>
      items.filter((it) => states.includes(it.state)).length;
    return {
      total: items.length,
      ended: count("passed", "failed", "skipped"),
      failed: count("failed"),
      running: count("running"),
    };
  }

  /**
   * The step a job is at, or the one it failed on.
   */
  public static at(job: JobCiJob): JobCiTask | undefined {
    const find = <T extends { state: JobCiState }>(items: readonly T[]) =>
      items.find((it) => it.state === "failed") ??
      items.findLast((it) => it.state === "running");
    const step: JobCiStep | undefined = find(job.steps);
    return (step?.tasks && find(step.tasks)) ?? step;
  }

  /**
   * What a run is called in a few words: `Release (dry run)` is `Release`.
   */
  public static shortName(run: JobCiRun): string {
    return run.name.replace(/ \([^()]*\)$/, "") || run.name;
  }

  /**
   * The run to say when several move: the last one asked for.
   */
  public static latestMoving(runs: readonly JobCiRun[]): JobCiRun | undefined {
    return runs
      .filter((run) => JobCiRuns.moving(run))
      .toSorted((a, b) => a.requestedAt.localeCompare(b.requestedAt))
      .at(-1);
  }

  /**
   * What to name a running run by: the step of its only job.
   */
  public static current(run: JobCiRun): string | undefined {
    const [only] = run.jobs;
    if (!only || run.jobs.length !== 1) return undefined;
    return JobCiRuns.at(only)?.name;
  }

  /**
   * How far the run is, from 0 to 1, by how long it usually takes. Without a
   * run that passed, by how much of it ended.
   */
  public static progress(run: JobCiRun, nowMs: number): number | undefined {
    if (JobCiRuns.waits(run)) return undefined;
    if (JobCiRuns.over(run)) return 1;
    if (run.usualMs && run.startedAt) {
      const share = (nowMs - Date.parse(run.startedAt)) / run.usualMs;
      return Math.min(0.96, Math.max(0, share));
    }
    const { total, ended } = JobCiRuns.counts(run);
    return total > 0 ? ended / total : undefined;
  }

  /**
   * What is left of a running run, or nothing when it cannot be told or
   * takes longer than usual.
   */
  public static leftMs(run: JobCiRun, nowMs: number): number | undefined {
    if (run.status !== "running" || !run.usualMs || !run.startedAt) {
      return undefined;
    }
    const left = run.usualMs - (nowMs - Date.parse(run.startedAt));
    return left > 0 ? left : undefined;
  }

  /**
   * The jobs by matrix: `test (1)` and `test (2)` are one group, in the
   * place of the first. A name in brackets nobody shares stays whole.
   */
  public static groups(jobs: readonly JobCiJob[]): JobCiGroup[] {
    const byName = new Map<string, JobCiJob[]>();
    for (const job of jobs) {
      const name = job.name.replace(/ \([^()]*\)$/, "");
      const group = byName.get(name);
      if (group) group.push(job);
      else byName.set(name, [job]);
    }
    return [...byName].map(([name, group]) => ({
      name: group.length > 1 ? name : group[0]!.name,
      state: JobCiRuns.groupState(group),
      jobs: group,
    }));
  }

  /**
   * When those jobs began, and how long they took together once all ended.
   */
  public static times(jobs: readonly JobCiJob[]): {
    startedAt?: string;
    ms?: number;
  } {
    const starts = jobs.flatMap((it) => it.startedAt ?? []).toSorted();
    const ends = jobs.flatMap((it) => it.endedAt ?? []).toSorted();
    const [startedAt] = starts;
    const endedAt = ends.at(-1);
    if (!startedAt) return {};
    return {
      startedAt,
      ...(endedAt && ends.length >= starts.length
        ? { ms: Date.parse(endedAt) - Date.parse(startedAt) }
        : {}),
    };
  }

  protected static groupState(jobs: readonly JobCiJob[]): JobCiState {
    const has = (state: JobCiState) => jobs.some((it) => it.state === state);
    if (has("failed")) return "failed";
    if (has("running")) return "running";
    if (has("pending")) return has("passed") ? "running" : "pending";
    return has("passed") ? "passed" : "skipped";
  }
}
