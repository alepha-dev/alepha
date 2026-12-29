import type { JobProgressLine } from "@lore/core/machine";
import {
  type TraceRun,
  type TraceRunCheck,
  type TraceRunShard,
  type TraceRunState,
  type TraceRunStep,
  type TraceRunTests,
  TraceRuns,
  TraceStepCards,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type { TurnStreamState, TurnToolStep } from "./ChatStreamParser.ts";

/**
 * How long a check of the project usually takes, from its earlier runs.
 */
export interface UsualCheck {
  ms?: number;
  /**
   * In the order the last one ran them.
   */
  steps: Array<{ name: string; ms: number }>;
}

/**
 * Where a run named in the progress lines is drawn.
 */
export interface JobRunPlace {
  /**
   * The step of the job whose command it belongs to.
   */
  stepId: string;
  kind: "check" | "tests";
  /**
   * The check's step the run is a part of, by its place in the list.
   */
  check?: { run: string; index: number };
  /**
   * A check started by a step of another one: its own steps are that step's
   * business, and only its tests are shown.
   */
  nested?: boolean;
}

/**
 * Reads the progress lines Bay writes in a job's log (#E265, #Q6543) into the
 * steps of the job: which command each run belongs to, and how far it is. The
 * runs live on the step's card, so they are stored and sent with it.
 */
export class JobRunReader {
  public static readonly MAX_CHECKS = 10;
  public static readonly MAX_SHARDS = 40;
  public static readonly MAX_FAILURES = 20;
  /**
   * A run still writing this long after its command ended goes on without it.
   * Sooner, it is the log's own lag.
   */
  public static readonly DETACHED_AFTER_MS = 3_000;
  /**
   * The name of the step a run gets when no command of the job is its own.
   */
  public static readonly STEP_NAME = "Bash";

  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Reads one line. Returns what changed: `counts` can wait for the next
   * write, a step that starts or ends and a failure cannot.
   */
  public read(
    line: JobProgressLine,
    state: TurnStreamState,
    atMs: number,
  ): "none" | "counts" | "shown" {
    const place = this.placeOf(line, state, atMs);
    if (!place || place.nested) return "none";
    const step = state.tools.find((it) => it.id === place.stepId);
    if (!step) return "none";
    const run = this.runOf(step);
    const running = "state" in line && line.state === "running";
    if (running) this.reopen(step, atMs);

    let changed: "none" | "counts" | "shown" = "shown";
    if (line.kind === "steps") {
      this.readSteps(line, run, state, atMs);
    } else if (line.kind === "output") {
      changed = this.readOutput(line, run) ? "counts" : "none";
    } else {
      const tests = this.testsOf(run, place);
      if (!tests) return "none";
      if (line.kind === "tests") {
        const known = tests.shards.some((it) => it.run === line.run);
        this.readTests(line, tests, atMs);
        changed = known && line.state === "running" ? "counts" : "shown";
      } else {
        this.readFailure(line, tests);
      }
    }
    if (!running) this.endDetached(step, atMs);
    return changed;
  }

  /**
   * Closes what a command left running: it ended, or its job did.
   */
  public close(step: TurnToolStep, atMs: number): void {
    const run = this.existing(step);
    if (!run) return;
    for (const check of run.checks ?? []) {
      for (const it of check.steps) {
        if (it.tests) this.closeTests(it.tests, atMs);
      }
      if (check.state !== "running") continue;
      check.state = "stopped";
      check.ms = Math.max(0, atMs - Date.parse(check.startedAt));
      this.closeSteps(check, atMs);
    }
    if (run.tests) this.closeTests(run.tests, atMs);
  }

  /**
   * The command's own card with its runs kept on it.
   */
  public withRun<T extends TurnToolStep["card"]>(
    step: TurnToolStep,
    card: T,
  ): T {
    const run = this.existing(step);
    if (!run || !card || !JobRunReader.isShell(card)) return card;
    return { ...card, run };
  }

  /**
   * Every check of the job, with the step it is drawn on.
   */
  public checks(state: TurnStreamState): TraceRunCheck[] {
    return state.tools.flatMap((step) => this.existing(step)?.checks ?? []);
  }

  public usualKey(check: Pick<TraceRunCheck, "folder" | "command">): string {
    return `${check.folder ?? ""}\n${check.command}`;
  }

  /**
   * Says how long a check usually takes, and the steps it has not started.
   */
  public applyUsual(check: TraceRunCheck, usual: UsualCheck | undefined): void {
    if (!usual) return;
    if (usual.ms !== undefined) check.usualMs = usual.ms;
    const byName = new Map(usual.steps.map((it) => [it.name, it.ms]));
    for (const step of check.steps) {
      const ms = byName.get(step.name);
      if (ms !== undefined) step.usualMs = ms;
      byName.delete(step.name);
    }
    if (check.state !== "running") return;
    for (const [name, usualMs] of byName) {
      check.steps.push({ name, state: "pending", usualMs });
    }
  }

  protected static isShell(
    card: NonNullable<TurnToolStep["card"]>,
  ): card is Extract<
    NonNullable<TurnToolStep["card"]>,
    { type: "shell" | "tests" | "git" }
  > {
    return (
      card.type === "shell" || card.type === "tests" || card.type === "git"
    );
  }

  protected existing(step: TurnToolStep): TraceRun | undefined {
    return step.card && JobRunReader.isShell(step.card)
      ? step.card.run
      : undefined;
  }

  protected runOf(step: TurnToolStep): TraceRun {
    const existing = this.existing(step);
    if (existing) return existing;
    const run: TraceRun = {};
    if (step.card && JobRunReader.isShell(step.card)) {
      step.card = { ...step.card, run };
    } else {
      step.card = {
        type: "shell",
        command: this.commandOf(step) ?? "",
        outputTail: [],
        outputLines: 0,
        run,
      };
    }
    return run;
  }

  protected commandOf(step: TurnToolStep): string | undefined {
    if (step.card && JobRunReader.isShell(step.card)) return step.card.command;
    const command = step.input?.command;
    if (typeof command === "string" && command.trim()) return command.trim();
    return step.kind === "shell" ? step.target : undefined;
  }

  // --- where a run goes -------------------------------------------------

  protected placeOf(
    line: JobProgressLine,
    state: TurnStreamState,
    atMs: number,
  ): JobRunPlace | undefined {
    const runs = (state.runs ??= new Map());
    const known = runs.get(line.run);
    if (known) return known;
    // A run says its steps or its counts before anything else of it.
    if (line.kind === "output" || line.kind === "failure") return undefined;
    const kind = line.kind === "steps" ? "check" : "tests";

    const parent = this.parentOf(line.parent, runs);
    if (parent) {
      const place: JobRunPlace = {
        stepId: parent.stepId,
        kind,
        check: parent.check,
        ...(kind === "check" ? { nested: true } : {}),
      };
      runs.set(line.run, place);
      return place;
    }

    const step =
      (line.kind === "tests"
        ? this.siblingOf(line.folder, line.shard, state)
        : undefined) ??
      this.commandFor(kind, state) ??
      this.addStep(line, state, atMs);
    const place: JobRunPlace = { stepId: step.id!, kind };
    runs.set(line.run, place);
    return place;
  }

  protected parentOf(
    parent: string | undefined,
    runs: Map<string, JobRunPlace>,
  ): { stepId: string; check: { run: string; index: number } } | undefined {
    const split = parent?.lastIndexOf(":") ?? -1;
    if (!parent || split < 0) return undefined;
    const run = parent.slice(0, split);
    const index = Number(parent.slice(split + 1));
    const place = runs.get(run);
    if (!place || place.kind !== "check" || !Number.isInteger(index)) {
      return undefined;
    }
    return {
      stepId: place.stepId,
      check: place.nested && place.check ? place.check : { run, index },
    };
  }

  /**
   * The step already showing the other shards of the same suite. Shards run
   * one after the other join it too, while their command runs: no shard is
   * live between two of them.
   */
  protected siblingOf(
    folder: string,
    shard: string | undefined,
    state: TurnStreamState,
  ): TurnToolStep | undefined {
    const count = shard?.split("/")[1];
    if (!count) return undefined;
    return state.tools.findLast((step) => {
      const tests = this.existing(step)?.tests;
      return (
        tests !== undefined &&
        (TraceRuns.testsLive(tests) ||
          step.state === "running" ||
          step.detached === true) &&
        tests.shards.every(
          (it) =>
            (it.folder ?? "") === folder &&
            it.shard?.split("/")[1] === count &&
            it.shard !== shard,
        )
      );
    });
  }

  /**
   * The command that started a run: among those running, one that names it,
   * else the only one there is.
   */
  protected commandFor(
    kind: JobRunPlace["kind"],
    state: TurnStreamState,
  ): TurnToolStep | undefined {
    const running = state.tools.filter(
      (step) => step.state === "running" && step.id && this.commandOf(step),
    );
    const named = running.findLast((step) => {
      const command = this.commandOf(step)!;
      return kind === "check"
        ? TraceStepCards.isVerifyCommand(command)
        : TraceStepCards.isTestCommand(command);
    });
    return named ?? (running.length === 1 ? running[0] : undefined);
  }

  /**
   * A run whose command is over, or that nothing says who started: it gets a
   * step of its own, where the text is.
   */
  protected addStep(
    line: Extract<JobProgressLine, { kind: "steps" | "tests" }>,
    state: TurnStreamState,
    atMs: number,
  ): TurnToolStep {
    const command = line.kind === "steps" ? line.command : "vitest";
    if (state.text.trim()) state.needsParagraphBreak = true;
    const step: TurnToolStep = {
      id: `progress-${line.run}`.slice(0, 64),
      name: JobRunReader.STEP_NAME,
      rawName: JobRunReader.STEP_NAME,
      kind: "shell",
      state: "running",
      background: true,
      detached: true,
      target: command,
      startedAt: this.dateTime.of(atMs).toISOString(),
      startedAtMs: atMs,
      at: state.text.trimEnd().length,
    };
    state.tools.push(step);
    return step;
  }

  /**
   * A run that goes on after its command ended runs in the background.
   */
  protected reopen(step: TurnToolStep, atMs: number): void {
    if (step.state === "running" || step.startedAtMs === undefined) return;
    const endedAt = step.startedAtMs + (step.durationMs ?? 0);
    if (!step.detached && atMs - endedAt < JobRunReader.DETACHED_AFTER_MS) {
      return;
    }
    step.state = "running";
    step.background = true;
    step.detached = true;
    delete step.durationMs;
  }

  protected endDetached(step: TurnToolStep, atMs: number): void {
    if (!step.detached || step.state !== "running") return;
    const run = this.existing(step);
    if (!run || TraceRuns.live(run)) return;
    step.state = TraceRuns.failed(run) ? "failed" : "done";
    if (step.startedAtMs !== undefined) {
      step.durationMs = Math.max(0, atMs - step.startedAtMs);
    }
  }

  // --- what a line says -------------------------------------------------

  protected readSteps(
    line: Extract<JobProgressLine, { kind: "steps" }>,
    run: TraceRun,
    state: TurnStreamState,
    atMs: number,
  ): void {
    const checks = (run.checks ??= []);
    const at = this.dateTime.of(atMs).toISOString();
    let check = checks.find((it) => it.run === line.run);
    if (!check) {
      if (checks.length >= JobRunReader.MAX_CHECKS) return;
      check = {
        run: line.run,
        command: line.command,
        ...(line.folder ? { folder: line.folder } : {}),
        state: "running",
        startedAt: at,
        steps: [],
      };
      checks.push(check);
    }
    const before = check.steps;
    check.steps = line.steps.map((it, index) => {
      const known = before[index]?.name === it.name ? before[index] : undefined;
      const startedAt =
        known?.startedAt ?? (it.state === "pending" ? undefined : at);
      const step: TraceRunStep = {
        name: it.name,
        state: it.state,
        ...(startedAt ? { startedAt } : {}),
        ...(it.ms !== undefined ? { ms: Math.round(it.ms) } : {}),
        ...(it.exitCode !== undefined ? { exitCode: it.exitCode } : {}),
        ...(known?.output ? { output: known.output } : {}),
        ...(known?.tests ? { tests: known.tests } : {}),
      };
      return step;
    });
    check.state = line.state;
    this.applyUsual(check, state.usual?.get(this.usualKey(check)));
    if (line.state === "running") {
      delete check.ms;
      return;
    }
    check.ms = Math.max(0, atMs - Date.parse(check.startedAt));
    this.closeSteps(check, atMs);
    if (line.state === "passed") {
      // It is folded, and its log holds the rest.
      for (const step of check.steps) delete step.output;
    } else {
      for (const step of check.steps) {
        if (step.state !== "failed") delete step.output;
      }
      this.addSkipped(check, before);
    }
  }

  /**
   * The steps an earlier run had and a failed one never reached.
   */
  protected addSkipped(check: TraceRunCheck, before: TraceRunStep[]): void {
    const names = new Set(check.steps.map((it) => it.name));
    for (const step of before) {
      if (step.state === "pending" && !names.has(step.name)) {
        check.steps.push(step);
      }
    }
  }

  protected readOutput(
    line: Extract<JobProgressLine, { kind: "output" }>,
    run: TraceRun,
  ): boolean {
    const step = run.checks?.find((it) => it.run === line.run)?.steps[
      line.step
    ];
    if (!step) return false;
    step.output = line.lines;
    return true;
  }

  protected testsOf(
    run: TraceRun,
    place: JobRunPlace,
  ): TraceRunTests | undefined {
    if (!place.check) {
      return (run.tests ??= { shards: [], failures: [] });
    }
    const { run: id, index } = place.check;
    const step = run.checks?.find((it) => it.run === id)?.steps[index];
    if (!step) return undefined;
    return (step.tests ??= { shards: [], failures: [] });
  }

  protected readTests(
    line: Extract<JobProgressLine, { kind: "tests" }>,
    tests: TraceRunTests,
    atMs: number,
  ): void {
    const index = tests.shards.findIndex((it) => it.run === line.run);
    if (index < 0 && tests.shards.length >= JobRunReader.MAX_SHARDS) return;
    const startedAt =
      tests.shards[index]?.startedAt ?? this.dateTime.of(atMs).toISOString();
    const shard: TraceRunShard = {
      run: line.run,
      ...(line.folder ? { folder: line.folder } : {}),
      ...(line.shard ? { shard: line.shard } : {}),
      state: line.state,
      startedAt,
      ...(line.state === "running"
        ? {}
        : { ms: Math.max(0, atMs - Date.parse(startedAt)) }),
      files: line.files,
      filesDone: line.filesDone,
      filesFailed: line.filesFailed,
      passed: line.passed,
      failed: line.failed,
      skipped: line.skipped,
    };
    if (index >= 0) tests.shards[index] = shard;
    else tests.shards.push(shard);
    tests.shards.sort(
      (a, b) => JobRunReader.shardIndex(a) - JobRunReader.shardIndex(b),
    );
  }

  protected static shardIndex(shard: TraceRunShard): number {
    return Number(shard.shard?.split("/")[0] ?? 0);
  }

  protected readFailure(
    line: Extract<JobProgressLine, { kind: "failure" }>,
    tests: TraceRunTests,
  ): void {
    if (tests.failures.length >= JobRunReader.MAX_FAILURES) return;
    const message = line.message.trim().slice(0, 600);
    tests.failures.push({
      ...(line.name ? { name: line.name } : {}),
      ...(line.project ? { project: line.project } : {}),
      file: line.file,
      ...(line.line !== undefined ? { line: line.line } : {}),
      ...(message ? { message } : {}),
    });
  }

  // --- ends -------------------------------------------------------------

  protected closeSteps(check: TraceRunCheck, atMs: number): void {
    for (const step of check.steps) {
      if (step.state !== "running") continue;
      step.state = "stopped" satisfies TraceRunState;
      if (step.startedAt) {
        step.ms = Math.max(0, atMs - Date.parse(step.startedAt));
      }
      if (step.tests) this.closeTests(step.tests, atMs);
    }
  }

  protected closeTests(tests: TraceRunTests, atMs: number): void {
    for (const shard of tests.shards) {
      if (shard.state !== "running") continue;
      shard.state = "stopped";
      shard.ms = Math.max(0, atMs - Date.parse(shard.startedAt));
    }
  }
}
