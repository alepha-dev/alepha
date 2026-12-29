import {
  type TraceRun,
  type TraceStepCard,
  TraceRuns,
} from "@lore/core/schemas";

/**
 * What the live cards and the live labels share of a command's run (#Q6543).
 */
export class JobRunView {
  public static runOf(card: TraceStepCard | undefined): TraceRun | undefined {
    return card && "run" in card ? card.run : undefined;
  }

  /**
   * The command's own card has nothing to add to its live one: it still
   * runs, it ended well, or what failed is said there. A command that failed
   * after its checks passed keeps its card, which says how.
   */
  public static replaces(
    card: TraceStepCard | undefined,
    state: "running" | "done" | "failed" | "denied",
  ): boolean {
    const run = JobRunView.runOf(card);
    return run !== undefined && (state !== "failed" || TraceRuns.failed(run));
  }

  /**
   * A step's name without the script runner: `yarn test` reads `test`.
   */
  public static stepName(name: string): string {
    return name.replace(/^(?:yarn|npm run|bun run)\s+/, "");
  }

  /**
   * The tests that failed so far, in its checks and outside them.
   */
  public static failures(run: TraceRun): number {
    const own = run.tests
      ? Math.max(TraceRuns.counts(run.tests).failed, run.tests.failures.length)
      : 0;
    return (run.checks ?? []).reduce(
      (sum, check) => sum + TraceRuns.failures(check),
      own,
    );
  }

  /**
   * The step a running check is at: `test`.
   */
  public static at(run: TraceRun): string | undefined {
    const check = run.checks?.findLast((it) => it.state === "running");
    const step = check ? TraceRuns.current(check) : undefined;
    return step ? JobRunView.stepName(step.name) : undefined;
  }
}
