import type {
  TraceRun,
  TraceRunCheck,
  TraceRunStep,
  TraceRunTests,
} from "./traceRunSchema.ts";

/**
 * The counts of a test run, its shards added up.
 */
export interface TraceRunCounts {
  passed: number;
  failed: number;
  skipped: number;
  files: number;
  filesDone: number;
  filesFailed: number;
  /**
   * How much of it is done, from 0 to 1, by its spec files: Vitest finds the
   * tests as it goes. A shard not started yet counts as long as the others.
   */
  share: number;
}

/**
 * Reads a command's live progress (#Q6543). Pure and browser-loadable.
 */
export class TraceRuns {
  public static live(run: TraceRun): boolean {
    return (
      (run.checks ?? []).some((it) => it.state === "running") ||
      (run.tests ? TraceRuns.testsLive(run.tests) : false)
    );
  }

  /**
   * A check or a test of it failed: its card says why, not the command's.
   */
  public static failed(run: TraceRun): boolean {
    return (
      (run.checks ?? []).some(
        (it) => it.state === "failed" || TraceRuns.failures(it) > 0,
      ) || (run.tests ? TraceRuns.testsFailed(run.tests) : false)
    );
  }

  public static testsLive(tests: TraceRunTests): boolean {
    return tests.shards.some((it) => it.state === "running");
  }

  public static testsFailed(tests: TraceRunTests): boolean {
    return (
      tests.failures.length > 0 ||
      tests.shards.some(
        (it) => it.state === "failed" || it.failed > 0 || it.filesFailed > 0,
      )
    );
  }

  /**
   * The shards of a suite no run has started yet, by their number: `2` and
   * `3` while only `1/3` runs.
   */
  public static queued(tests: TraceRunTests): number[] {
    if (!TraceRuns.testsLive(tests)) return [];
    const [first] = tests.shards;
    const count = Number(first?.shard?.split("/")[1] ?? 0);
    if (count > 40) return [];
    if (tests.shards.some((it) => it.folder !== first?.folder)) return [];
    const seen = new Set(
      tests.shards.map((it) => Number(it.shard?.split("/")[0])),
    );
    return Array.from({ length: count }, (_, index) => index + 1).filter(
      (index) => !seen.has(index),
    );
  }

  public static counts(tests: TraceRunTests): TraceRunCounts {
    const sum = (
      key:
        | "passed"
        | "failed"
        | "skipped"
        | "files"
        | "filesDone"
        | "filesFailed",
    ) => tests.shards.reduce((total, it) => total + it[key], 0);
    const files = sum("files");
    const filesDone = sum("filesDone");
    const known = tests.shards.length;
    const whole = known
      ? (files * (known + TraceRuns.queued(tests).length)) / known
      : 0;
    return {
      passed: sum("passed"),
      failed: sum("failed"),
      skipped: sum("skipped"),
      files,
      filesDone,
      filesFailed: sum("filesFailed"),
      share: whole > 0 ? Math.min(1, filesDone / whole) : 0,
    };
  }

  /**
   * The tests that failed so far in a check: a spec file that could not load
   * counts as one.
   */
  public static failures(check: TraceRunCheck): number {
    return check.steps.reduce((total, step) => {
      if (!step.tests) return total;
      const counts = TraceRuns.counts(step.tests);
      return total + Math.max(counts.failed, step.tests.failures.length);
    }, 0);
  }

  /**
   * The step to name a running check by: its tests when they run, else the
   * one that started last.
   */
  public static current(check: TraceRunCheck): TraceRunStep | undefined {
    const running = check.steps.filter((it) => it.state === "running");
    return running.find((it) => it.tests) ?? running.at(-1);
  }

  /**
   * How far a step is, from 0 to 1: by its spec files, else by the time it
   * usually takes. Undefined when neither is known.
   */
  public static share(
    step: TraceRunStep,
    elapsedMs: number,
  ): number | undefined {
    if (step.state === "passed" || step.state === "failed") return 1;
    if (step.state !== "running") return 0;
    if (step.tests) return TraceRuns.counts(step.tests).share;
    return step.usualMs ? Math.min(0.96, elapsedMs / step.usualMs) : undefined;
  }

  /**
   * How far the command is: its tests' share, else its check's steps, each as
   * long as it usually takes.
   */
  public static progress(run: TraceRun, nowMs: number): number | undefined {
    const check = run.checks?.findLast((it) => it.state === "running");
    if (!check) {
      return run.tests && TraceRuns.testsLive(run.tests)
        ? TraceRuns.counts(run.tests).share
        : undefined;
    }
    if (check.usualMs === undefined) {
      const tests = TraceRuns.current(check)?.tests;
      return tests ? TraceRuns.counts(tests).share : undefined;
    }
    let whole = 0;
    let done = 0;
    for (const step of check.steps) {
      const weight = step.ms ?? step.usualMs ?? 0;
      const elapsed = step.startedAt ? nowMs - Date.parse(step.startedAt) : 0;
      whole += weight;
      done += weight * (TraceRuns.share(step, elapsed) ?? 0);
    }
    return whole > 0 ? Math.min(1, done / whole) : undefined;
  }

  /**
   * What is left of a running check, by how long it usually takes. Undefined
   * without an earlier run, or once it takes longer than usual.
   */
  public static leftMs(
    check: TraceRunCheck,
    nowMs: number,
  ): number | undefined {
    if (check.state !== "running" || check.usualMs === undefined) {
      return undefined;
    }
    const left = check.usualMs - (nowMs - Date.parse(check.startedAt));
    return left > 0 ? left : undefined;
  }

  /**
   * The run with the last lines its steps printed left out, for a message
   * that holds too much.
   */
  public static withoutOutput(run: TraceRun): TraceRun {
    return {
      ...run,
      ...(run.checks
        ? {
            checks: run.checks.map((check) => ({
              ...check,
              steps: check.steps.map(({ output: _output, ...step }) => step),
            })),
          }
        : {}),
    };
  }
}
