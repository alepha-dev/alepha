import type { JobCiRun } from "../../../../../../api/schemas/jobCiRunSchema.ts";
import type { JobChildCardStep } from "../../../../registries/JobChildCardRegistry.ts";

/**
 * Which step of a session started which CI run: a card goes under its own.
 */
export class JobCiMatch {
  protected static readonly TOOL =
    /(?:^|__|:)(ci_run|ci_dispatch|ci_rerun|workflow_run)$/;

  /**
   * The CLI's words for the same: `lore ci run`, `lore workflow run`.
   */
  protected static readonly COMMAND =
    /\blore\s+(?:ci|workflow)\s+(?:run|dispatch|rerun)\b/;

  /**
   * The CI a step starts runs on.
   */
  public static ciOf(step: JobChildCardStep): JobCiRun["ci"] | undefined {
    const tool = JobCiMatch.TOOL.exec(step.name)?.[1];
    if (tool) return tool === "workflow_run" ? "github" : "lore";
    const command = JobCiMatch.COMMAND.exec(step.detail ?? "")?.[0];
    if (!command) return undefined;
    return /\sworkflow\s/.test(command) ? "github" : "lore";
  }

  public static keyOf(step: JobChildCardStep): string {
    return (
      step.id ?? `${step.name}:${step.startedAt ?? ""}:${step.detail ?? ""}`
    );
  }

  /**
   * The runs by step: first those a step names by their id or number, then by
   * what the run is called, then the rest in the order both were started.
   * `rest` is what no step started, oldest first.
   */
  public static match(
    runs: readonly JobCiRun[],
    steps: readonly JobChildCardStep[],
  ): { byStep: Map<string, JobCiRun[]>; rest: JobCiRun[] } {
    const byStep = new Map<string, JobCiRun[]>();
    const left = new Set(
      runs.toSorted((a, b) => a.requestedAt.localeCompare(b.requestedAt)),
    );
    const starters = steps.filter(
      (step) => step.state !== "denied" && JobCiMatch.ciOf(step),
    );
    const attach = (step: JobChildCardStep, run: JobCiRun) => {
      const key = JobCiMatch.keyOf(step);
      byStep.set(key, [...(byStep.get(key) ?? []), run]);
      left.delete(run);
    };
    const free = (step: JobChildCardStep) =>
      !byStep.has(JobCiMatch.keyOf(step));
    const pair = (test: (run: JobCiRun, text: string) => boolean) => {
      for (const step of starters.filter(free)) {
        const ci = JobCiMatch.ciOf(step);
        const text = JobCiMatch.textOf(step);
        const run = [...left].find((it) => it.ci === ci && test(it, text));
        if (run) attach(step, run);
      }
    };

    for (const step of starters) {
      const text = JobCiMatch.textOf(step);
      for (const run of left) {
        if (text.includes(run.id)) attach(step, run);
      }
    }
    pair((run, text) => JobCiMatch.saysNumber(run, text));
    pair((run, text) => text.toLowerCase().includes(run.name.toLowerCase()));
    for (const step of starters.filter(free)) {
      if (step.state === "failed") continue;
      const ci = JobCiMatch.ciOf(step);
      const run = [...left].find((it) => it.ci === ci);
      if (run) attach(step, run);
    }
    return { byStep, rest: [...left] };
  }

  protected static textOf(step: JobChildCardStep): string {
    return [step.detail, step.summary, step.result].filter(Boolean).join("\n");
  }

  protected static saysNumber(run: JobCiRun, text: string): boolean {
    return (
      run.number !== undefined &&
      new RegExp(
        `(?:(?:^|[^0-9#])#|"(?:runN|n)umber"\\s*:\\s*)${run.number}(?![0-9])`,
      ).test(text)
    );
  }
}
