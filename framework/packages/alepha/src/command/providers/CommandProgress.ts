import { randomUUID } from "node:crypto";
import { dirname, relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

import { $inject, Alepha } from "alepha";
import { DateTimeProvider, type Timeout } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { FileSystemProvider } from "alepha/system";

/**
 * One step of a command, as the progress file reports it.
 */
export interface CommandProgressStep {
  name: string;
  state: "pending" | "running" | "passed" | "failed";

  /**
   * How long the step took, in milliseconds, once it ended.
   */
  ms?: number;
  exitCode?: number;
}

/**
 * The run being reported.
 */
interface CommandProgressRun {
  file: string;
  id: string;
  parent?: string;
  command: string;
  folder: string;
  steps: CommandProgressStep[];
  startedAt: Map<number, number>;
  tails: Map<number, CommandProgressTail>;
}

interface CommandProgressTail {
  /**
   * The end of the output, the line being written included.
   */
  text: string;
  written: string;
  writtenAt: number;
  timer?: Timeout;
}

/**
 * Reports a command's steps to the file `ALEPHA_PROGRESS_FILE` names, one
 * JSON object per line, for a program that shows the run while it goes on.
 *
 * Only a command declared with `progress: true` is reported. Without the
 * variable nothing is written, and a write that fails is dropped: a report
 * never fails the command it describes.
 *
 * Two kinds of line:
 *
 * - `steps`: every step with its state, written when one starts or ends. Each
 *   line replaces the previous one, so a reader may skip any of them.
 * - `output`: the last lines a running step printed.
 */
export class CommandProgress {
  protected static readonly outputIntervalMs = 3_000;
  protected static readonly outputLines = 6;
  protected static readonly lineLength = 160;
  protected static readonly nameLength = 120;
  protected static readonly maxSteps = 60;

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly fs = $inject(FileSystemProvider);

  protected current?: CommandProgressRun;

  /**
   * The writes under way, one after the other so the lines stay in order.
   */
  protected writes: Promise<void> = Promise.resolve();

  /**
   * Start reporting a command. Does nothing when no file is named, or when a
   * command is already reported in this process.
   *
   * @returns whether this call opened the report, and so has to close it.
   */
  public async begin(command: string, root: string): Promise<boolean> {
    const file = this.env("ALEPHA_PROGRESS_FILE");
    if (!file || this.current) {
      return false;
    }
    this.current = {
      file,
      id: randomUUID(),
      parent: this.env("ALEPHA_PROGRESS_PARENT"),
      command: command.slice(0, 300),
      folder: await this.folderOf(root),
      steps: [],
      startedAt: new Map(),
      tails: new Map(),
    };
    return true;
  }

  /**
   * Name the steps before they run, so a reader sees what is left.
   */
  public plan(names: string[]): void {
    if (!this.current) {
      return;
    }
    this.current.steps = names
      .slice(0, CommandProgress.maxSteps)
      .map((name) => ({ name: this.nameOf(name), state: "pending" }));
    this.writeSteps("running");
  }

  /**
   * A step started.
   *
   * @returns the step's index, for the calls that follow, or `undefined`
   *   when nothing is reported.
   */
  public start(name: string): number | undefined {
    const run = this.current;
    if (!run) {
      return undefined;
    }
    const step: CommandProgressStep = {
      name: this.nameOf(name),
      state: "running",
    };
    let index = run.steps.findIndex(
      (it) => it.state === "pending" && it.name === step.name,
    );
    if (index >= 0) {
      run.steps[index] = step;
    } else {
      if (run.steps.length >= CommandProgress.maxSteps) {
        return undefined;
      }
      index = run.steps.push(step) - 1;
    }
    run.startedAt.set(index, this.dateTime.nowMillis());
    this.writeSteps("running");
    return index;
  }

  /**
   * What a step's child process needs to say it runs inside this step.
   */
  public childEnv(index: number): Record<string, string> {
    return this.current
      ? { ALEPHA_PROGRESS_PARENT: `${this.current.id}:${index}` }
      : {};
  }

  /**
   * A step printed something.
   */
  public output(index: number, chunk: string): void {
    const run = this.current;
    if (!run) {
      return;
    }
    const tail = run.tails.get(index) ?? {
      text: "",
      written: "",
      writtenAt: 0,
    };
    run.tails.set(index, tail);
    tail.text = (tail.text + chunk).slice(-8_000);
    if (tail.timer) {
      return;
    }
    const wait =
      tail.writtenAt +
      CommandProgress.outputIntervalMs -
      this.dateTime.nowMillis();
    if (wait <= 0) {
      this.writeOutput(run, index, tail);
      return;
    }
    tail.timer = this.dateTime.createTimeout(() => {
      tail.timer = undefined;
      this.writeOutput(run, index, tail);
    }, wait);
  }

  /**
   * A step ended.
   */
  public finish(
    index: number,
    result: { failed: boolean; exitCode?: number },
  ): void {
    const run = this.current;
    const step = run?.steps[index];
    if (!run || !step) {
      return;
    }
    const tail = run.tails.get(index);
    if (tail) {
      this.stopTimer(tail);
      this.writeOutput(run, index, tail);
    }
    step.state = result.failed ? "failed" : "passed";
    step.exitCode = result.exitCode;
    step.ms = Math.max(
      0,
      this.dateTime.nowMillis() -
        (run.startedAt.get(index) ?? this.dateTime.nowMillis()),
    );
    this.writeSteps("running");
  }

  /**
   * The command ended. Settles once every line is written.
   */
  public async end(result: { failed: boolean }): Promise<void> {
    const run = this.current;
    if (!run) {
      return;
    }
    for (const tail of run.tails.values()) {
      this.stopTimer(tail);
    }
    this.writeSteps(result.failed ? "failed" : "passed");
    this.current = undefined;
    await this.writes;
  }

  protected writeSteps(state: "running" | "passed" | "failed"): void {
    const run = this.current;
    if (run) {
      this.write(run, {
        kind: "steps",
        state,
        command: run.command,
        folder: run.folder,
        steps: run.steps,
      });
    }
  }

  protected writeOutput(
    run: CommandProgressRun,
    index: number,
    tail: CommandProgressTail,
  ): void {
    const lines = stripVTControlCharacters(tail.text)
      .split(/\r?\n|\r/)
      .map((line) => line.trimEnd().slice(0, CommandProgress.lineLength))
      .filter(Boolean)
      .slice(-CommandProgress.outputLines);
    const text = lines.join("\n");
    tail.writtenAt = this.dateTime.nowMillis();
    if (!text || text === tail.written) {
      return;
    }
    tail.written = text;
    this.write(run, { kind: "output", step: index, lines });
  }

  protected stopTimer(tail: CommandProgressTail): void {
    if (tail.timer) {
      this.dateTime.clearTimeout(tail.timer);
      tail.timer = undefined;
    }
  }

  protected write(run: CommandProgressRun, body: object): void {
    const line = `${JSON.stringify({
      v: 1,
      run: run.id,
      parent: run.parent,
      ...body,
    })}\n`;
    this.writes = this.append(run.file, line, this.writes);
  }

  /**
   * Append a line once the ones before it are written, and never throw.
   */
  protected async append(
    file: string,
    line: string,
    previous: Promise<void>,
  ): Promise<void> {
    await previous;
    try {
      await this.fs.appendFile(file, line);
    } catch (error) {
      this.log.debug("Progress line not written", { error });
    }
  }

  /**
   * The command's folder inside its repository, empty at the root: the same
   * in every checkout, unlike an absolute path.
   */
  protected async folderOf(root: string): Promise<string> {
    const from = resolve(root);
    let at = from;
    try {
      while (!(await this.fs.exists(resolve(at, ".git")))) {
        const up = dirname(at);
        if (up === at) {
          return "";
        }
        at = up;
      }
    } catch {
      return "";
    }
    return relative(at, from).replaceAll("\\", "/");
  }

  protected nameOf(name: string): string {
    return name.replace(/[\r\n]+/g, " ").slice(0, CommandProgress.nameLength);
  }

  protected env(name: string): string | undefined {
    const value =
      this.alepha.env[name] ??
      (typeof process === "object" ? process.env[name] : undefined);
    return value ? String(value) : undefined;
  }
}
