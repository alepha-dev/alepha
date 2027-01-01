import { cp, glob, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { ShellProvider } from "alepha/system";

import { CommandError } from "../errors/CommandError.ts";
import { CommandProgress } from "../providers/CommandProgress.ts";
import { ConsoleOutputProvider } from "../providers/ConsoleOutputProvider.ts";

export type Task = {
  name: string;

  /**
   * The shell command behind it, when there is one.
   */
  command?: string;

  /**
   * @param step the step the progress file knows this task by, when the run
   *   is reported.
   */
  handler: (step?: number) => any;
};

/**
 * A task that ended well, as {@link RunObserver} receives it.
 */
export interface FinishedTask {
  name: string;
  command?: string;
  durationMs: number;
}

/**
 * Who follows a command's tasks: `Runner.observe`.
 */
export interface RunObserver {
  /**
   * One call of `run` is over: its tasks, one or a parallel group. Awaited
   * before the command goes on, so the next task finds what the observer
   * left.
   */
  finished(tasks: FinishedTask[]): Promise<void> | void;
}

export interface RunOptions {
  /**
   * Rename the command for logging purposes.
   */
  alias?: string;

  /**
   * Root directory to execute the command in.
   */
  root?: string;

  /**
   * Environment variables of a shell command, over the process's own.
   */
  env?: Record<string, string | undefined>;
}

export interface RunnerMethod {
  (
    cmd: string | Task | Array<string | Task>,
    options?: RunOptions | (() => any),
  ): Promise<string>;
  rm: (glob: string | string[], options?: RunOptions) => Promise<string>;
  cp: (source: string, dest: string, options?: RunOptions) => Promise<string>;

  /**
   * Name the steps about to run, for a command declared with
   * `progress: true`: whoever follows the run sees what is left. The names
   * are the ones `run` is given, alias included.
   */
  plan: (names: string[]) => void;

  /**
   * Ends the runner and prints a summary of executed tasks.
   *
   * > This is automatically called at the end of command execution.
   * > But can be called manually if needed to print more stuff before the command ends.
   */
  end: () => void;
}

/**
 * Runs CLI tasks (shell commands or functions) and logs their lifecycle.
 *
 * Output is intentionally plain: every task logs a
 * `Starting …` / `Finished … after Ns` line through the standard logger.
 * Shelled commands stream their stdout/stderr live only when DEBUG-level
 * logging is enabled (e.g. `LOG_LEVEL=debug`); at the default level their
 * output is captured and surfaced on failure.
 */
export class Runner {
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * How many tasks finished since the last `end()`.
   */
  protected finished = 0;
  protected observer?: RunObserver;
  protected readonly startTime: number = this.dateTime.nowMillis();
  protected readonly alepha = $inject(Alepha);
  protected readonly shell = $inject(ShellProvider);
  protected readonly output = $inject(ConsoleOutputProvider);
  protected readonly progress = $inject(CommandProgress);
  public readonly run: RunnerMethod;

  constructor() {
    this.run = this.createRunMethod();
  }

  protected createRunMethod() {
    const runFn: RunnerMethod = async (
      cmd: string | Task | Array<string | Task>,
      options?: RunOptions | (() => any),
    ) => {
      const root =
        typeof options === "object" && options.root ? options.root : undefined;
      const env = typeof options === "object" ? options.env : undefined;

      let tasks: Task | Task[];

      if (Array.isArray(cmd)) {
        tasks = cmd.map((it) =>
          typeof it === "string"
            ? {
                name: it,
                command: it,
                handler: (step) => this.exec(it, { root, env, step }),
              }
            : it,
        );
      } else {
        const alias = typeof options === "object" ? options.alias : undefined;
        const name = alias ?? (typeof cmd === "string" ? cmd : cmd.name);
        const handler =
          typeof options === "function"
            ? options
            : typeof cmd === "string"
              ? (step?: number) => this.exec(cmd, { root, env, step })
              : cmd.handler;

        tasks = {
          name,
          handler,
          ...(typeof cmd === "string" &&
            typeof options !== "function" && { command: cmd }),
        };
      }

      return await this.execute(tasks);
    };

    runFn.rm = async (
      files: string | string[],
      options: RunOptions = {},
    ): Promise<string> => {
      const root = options.root;

      // `options` is forwarded so `alias` and `root` are honoured here too.
      // `rm` and `cp` build their own Task, and `rm` used to drop the caller's
      // options on the floor, the same class of silent no-op that `root` was
      // fixed for.
      if (Array.isArray(files) || files.includes("*")) {
        return runFn(
          {
            name:
              options.alias ??
              `rm -rf ${Array.isArray(files) ? files.join(" ") : files}`,
            handler: async () => {
              // `glob` yields paths relative to its cwd, so re-anchor each match
              // before deleting: otherwise a matched entry would be resolved
              // against process.cwd() and silently miss (or hit the wrong tree).
              for await (const file of glob(files, root ? { cwd: root } : {})) {
                const target = this.resolveIn(root, file);
                this.log.trace(`Removing ${target}`);
                await rm(target, { recursive: true, force: true });
              }
            },
          },
          options,
        );
      }

      const target = this.resolveIn(root, files);
      this.log.trace(`Removing ${target}`);
      return runFn(
        {
          name: options.alias ?? `rm -rf ${files}`,
          handler: () => rm(target, { recursive: true, force: true }),
        },
        options,
      );
    };

    runFn.cp = async (
      source: string,
      dist: string,
      options: RunOptions = {},
    ): Promise<string> => {
      const from = this.resolveIn(options.root, source);
      const to = this.resolveIn(options.root, dist);
      this.log.trace(`Copying ${from} to ${to}`);
      return runFn(
        {
          name: options.alias ?? `cp -r ${source} ${dist}`,
          handler: () => cp(from, to, { recursive: true }),
        },
        options,
      );
    };

    runFn.plan = (names) => this.progress.plan(names);

    runFn.end = () => this.end();

    return runFn;
  }

  /**
   * Anchor a caller-supplied path inside `root`.
   *
   * Absolute paths are returned untouched (`root` scopes relative work, it
   * does not confine it), and with no `root` the path keeps resolving against
   * `process.cwd()`, which is the pre-existing behaviour.
   */
  protected resolveIn(root: string | undefined, path: string): string {
    return root ? resolve(root, path) : path;
  }

  protected async exec(
    cmd: string,
    opts: { root?: string; env?: RunOptions["env"]; step?: number } = {},
  ): Promise<string> {
    // Stream child output straight to the terminal only when DEBUG (or more
    // verbose) is enabled, i.e. under `--verbose` or `LOG_LEVEL=debug`; an
    // agent session (CLAUDECODE) no longer implies it. Otherwise capture it
    // so a quiet run (e.g. `alepha verify`) is not buried under sub-process
    // output; captured output is surfaced on failure by {@link executeTask}.
    const stream = this.log.isLevelEnabled("DEBUG");
    const { root, env, step } = opts;
    return this.shell.run(cmd, {
      root,
      capture: !stream,
      ...(step === undefined
        ? env && { env }
        : {
            env: { ...env, ...this.progress.childEnv(step) },
            onOutput: (chunk) => this.progress.output(step, chunk),
          }),
    });
  }

  /**
   * Executes one or more tasks.
   *
   * @param task - A single task or an array of tasks to run in parallel.
   */
  protected async execute(task: Task | Task[]): Promise<string> {
    const observer = this.observer;
    const finished: FinishedTask[] = [];
    const tasks = Array.isArray(task) ? task : [task];
    const outputs = await Promise.all(
      tasks.map((it, index) =>
        this.executeTask(it, (durationMs) => {
          finished[index] = {
            name: it.name,
            ...(it.command && { command: it.command }),
            durationMs,
          };
        }),
      ),
    );
    await observer?.finished(finished);
    if (Array.isArray(task)) {
      // Order follows the input array, not completion order, so the result is
      // deterministic regardless of how the parallel tasks interleave.
      return outputs.filter(Boolean).join("\n");
    }
    return outputs[0]!;
  }

  /**
   * Follow the tasks of the command until the returned function is called.
   * One observer at a time.
   */
  public observe(observer: RunObserver): () => void {
    if (this.observer) {
      throw new CommandError("The command's tasks are already observed");
    }
    this.observer = observer;
    return () => {
      this.observer = undefined;
    };
  }

  /**
   * Prints the total time once at least one task ran, then forgets them.
   */
  public end(): void {
    if (this.finished === 0) return;

    const totalTime = (
      (this.dateTime.nowMillis() - this.startTime) /
      1000
    ).toFixed(1);
    this.log.info(`Total time: ${totalTime}s`);

    this.finished = 0;
  }

  /**
   * Whether this is a job of Lore CI (`LORE_CI=1`). Not `CI`, which Bay sets
   * on every process it starts, an agent at work included.
   */
  public isLoreCi(): boolean {
    if (this.alepha.env.LORE_CI !== undefined) {
      return this.alepha.env.LORE_CI === "1";
    }
    return typeof process === "object" && process.env?.LORE_CI === "1";
  }

  protected async executeTask(
    task: Task,
    onFinished?: (durationMs: number) => void,
  ): Promise<string> {
    const now = this.dateTime.nowMillis();
    const emitSubstep = this.isLoreCi();

    if (emitSubstep) {
      const safeName = task.name.replace(/[\r\n]+/g, " ");
      this.output.print(`::substep::start:${safeName}`);
    }

    this.log.info(`Starting '${task.name}' ...`);

    const step = this.progress.start(task.name);

    let stdout = "";

    try {
      stdout = String((await task.handler(step)) ?? "");
    } catch (error) {
      // Streamed tasks have already printed their output live and reject
      // without stdout/stderr attached; this surfaces output from captured
      // tasks (capture: true, the default below DEBUG) before throwing.
      const err = error as { stdout?: string; stderr?: string };
      const captured = [err?.stdout, err?.stderr]
        .filter(Boolean)
        .join("\n")
        .trim();
      if (captured) {
        this.log.info(`\n\n${captured}`);
      }
      const exitCode =
        error instanceof CommandError ? error.data.exitCode : undefined;
      if (step !== undefined) {
        this.progress.finish(step, { failed: true, exitCode });
      }
      if (emitSubstep) {
        const durationMs = Math.max(0, this.dateTime.nowMillis() - now);
        this.output.print(`::substep::end:${exitCode ?? 1}:${durationMs}`);
      }
      // The wrapper names the task and keeps the exit code its cause asked
      // for, which is the only one the CLI reads.
      throw new CommandError(
        {
          exitCode,
        },
        { message: `Task '${task.name}' failed`, cause: error },
      );
    }

    if (step !== undefined) {
      this.progress.finish(step, { failed: false });
    }

    if (stdout) this.log.trace(stdout);

    const durationMs = Math.max(0, this.dateTime.nowMillis() - now);
    const duration = (durationMs / 1000).toFixed(1);

    // Shell output ends with a newline, so test for a single line AFTER
    // trimming or the suffix never shows.
    const trimmed = stdout?.trim();
    const message = trimmed && !trimmed.includes("\n") ? trimmed : undefined;
    const suffix = message ? ` - ${message}` : "";
    this.log.info(`Finished '${task.name}' after ${duration}s${suffix}`);

    if (emitSubstep) {
      this.output.print(`::substep::end:0:${durationMs}`);
    }

    this.finished++;
    onFinished?.(durationMs);

    return stdout;
  }
}
