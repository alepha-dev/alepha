import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";

import type { Plugin } from "vitest/config";
import type { Reporter, TestCase, TestModule, Vitest } from "vitest/node";

/**
 * Reports a Vitest run to the file the `ALEPHA_PROGRESS_FILE` environment
 * variable names, one JSON object per line, while the run goes on:
 *
 * - `tests`: how many tests passed, failed and were skipped, and how many
 *   files are done out of how many. At most one line a second, each replacing
 *   the previous one.
 * - `failure`: a test that failed, with its file, line and message, as soon
 *   as it fails.
 *
 * Without the variable it does nothing, and a line it cannot write is
 * dropped: it never changes what a run prints nor how it ends.
 *
 * Add it to every entry of `projects`: Vitest only calls the plugins of its
 * projects, and one instance reports the whole run whatever their number.
 *
 * @example
 * ```ts
 * // vitest.config.ts
 * import { progressPlugin } from "alepha/testing/vitest";
 * import { defineConfig } from "vitest/config";
 *
 * export default defineConfig({ plugins: [progressPlugin()] });
 * ```
 */
export const progressPlugin = (): Plugin => ({
  name: "alepha-progress",
  configureVitest: ({ vitest }) => {
    ProgressReporter.attach(vitest);
  },
});

export interface ProgressReporterOptions {
  /**
   * The file the lines are appended to.
   */
  file: string;

  /**
   * The step of another reported command this run belongs to.
   */
  parent?: string;
  root: string;

  /**
   * The slice of the spec files this run is, `<index>/<count>`.
   */
  shard?: string;
}

/**
 * Writes the lines of one run, whatever runs the tests: how many are done, and
 * each failure.
 */
export class ProgressWriter {
  protected static readonly intervalMs = 1_000;
  protected static readonly maxFailures = 50;

  protected readonly options: ProgressReporterOptions;
  protected readonly run = randomUUID();
  protected readonly folder: string;
  protected readonly repository: string;

  protected files = 0;
  protected filesDone = 0;
  protected filesFailed = 0;
  protected passed = 0;
  protected failed = 0;
  protected skipped = 0;
  protected failures = 0;
  protected writtenAt = Number.NEGATIVE_INFINITY;
  protected timer?: ReturnType<typeof setTimeout>;

  constructor(options: ProgressReporterOptions) {
    this.options = options;
    this.repository = this.repositoryOf(options.root);
    this.folder = this.pathOf(options.root);
  }

  /**
   * Write the counts one last time.
   */
  protected finish(state: "passed" | "failed"): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.writeCounts(state);
  }

  /**
   * Write the counts, now or once a second has passed since the last line.
   */
  protected changed(): void {
    if (this.timer) {
      return;
    }
    const wait = this.writtenAt + ProgressWriter.intervalMs - performance.now();
    if (wait <= 0) {
      this.writeCounts("running");
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.writeCounts("running");
    }, wait);
    this.timer.unref();
  }

  protected writeCounts(state: "running" | "passed" | "failed"): void {
    this.writtenAt = performance.now();
    this.write({
      kind: "tests",
      state,
      folder: this.folder,
      shard: this.options.shard,
      files: this.files,
      filesDone: this.filesDone,
      filesFailed: this.filesFailed,
      passed: this.passed,
      failed: this.failed,
      skipped: this.skipped,
    });
  }

  protected writeFailure(failure: {
    name: string;
    project: string;
    moduleId: string;
    error?: {
      message?: string;
      stacks?: ReadonlyArray<{ file: string; line: number }>;
    };
  }): void {
    if (this.failures >= ProgressWriter.maxFailures) {
      return;
    }
    this.failures++;
    const { error, moduleId } = failure;
    // The frame in the spec itself, not the one inside a helper it called.
    const frame =
      error?.stacks?.find((it) => it.file === moduleId) ?? error?.stacks?.[0];
    this.write({
      kind: "failure",
      name: failure.name.slice(0, 300),
      project: failure.project.slice(0, 100) || undefined,
      file: this.pathOf(moduleId).slice(0, 300),
      line: frame?.file === moduleId ? frame.line : undefined,
      message: stripVTControlCharacters(error?.message ?? "").slice(0, 1_000),
    });
  }

  protected write(body: object): void {
    try {
      appendFileSync(
        this.options.file,
        `${JSON.stringify({
          v: 1,
          run: this.run,
          parent: this.options.parent,
          ...body,
        })}\n`,
      );
    } catch {
      // A report never fails the run it describes.
    }
  }

  /**
   * A path inside the repository, the same in every checkout.
   */
  protected pathOf(path: string): string {
    return relative(this.repository, path).replaceAll("\\", "/");
  }

  protected repositoryOf(root: string): string {
    let at = resolve(root);
    while (!existsSync(resolve(at, ".git"))) {
      const up = dirname(at);
      if (up === at) {
        return root;
      }
      at = up;
    }
    return at;
  }
}

/**
 * The reporter behind {@link progressPlugin}.
 */
export class ProgressReporter extends ProgressWriter implements Reporter {
  /**
   * The Vitest instances already reported: a run has one report, not one per
   * project.
   */
  protected static readonly attached = new WeakSet<object>();

  /**
   * Add the reporter to a run, once, when a progress file is named.
   *
   * The variables leave the environment here, before any worker starts: a
   * spec that runs a command or a Vitest of its own is not a run anybody
   * follows.
   */
  public static attach(vitest: Vitest): void {
    const file = process.env.ALEPHA_PROGRESS_FILE;
    if (!file || ProgressReporter.attached.has(vitest)) {
      return;
    }
    ProgressReporter.attached.add(vitest);
    const parent = process.env.ALEPHA_PROGRESS_PARENT;
    delete process.env.ALEPHA_PROGRESS_FILE;
    delete process.env.ALEPHA_PROGRESS_PARENT;
    (vitest.config.reporters as unknown[]).push(
      new ProgressReporter({
        file,
        parent,
        root: vitest.config.root,
        shard: vitest.config.shard
          ? `${vitest.config.shard.index}/${vitest.config.shard.count}`
          : undefined,
      }),
    );
  }

  public onTestRunStart(specifications: ReadonlyArray<unknown>): void {
    this.files = specifications.length;
    this.filesDone = 0;
    this.filesFailed = 0;
    this.passed = 0;
    this.failed = 0;
    this.skipped = 0;
    this.failures = 0;
    this.writeCounts("running");
  }

  public onTestCaseResult(testCase: TestCase): void {
    const result = testCase.result();
    if (result.state === "passed") {
      this.passed++;
    } else if (result.state === "skipped") {
      this.skipped++;
    } else if (result.state === "failed") {
      this.failed++;
      this.writeFailure({
        name: testCase.fullName,
        project: testCase.project.name,
        moduleId: testCase.module.moduleId,
        error: result.errors[0],
      });
    }
    this.changed();
  }

  public onTestModuleEnd(module: TestModule): void {
    this.filesDone++;
    if (module.state() === "failed") {
      this.filesFailed++;
      // A file that never ran its tests: a failing import, a syntax error.
      const error = module.errors()[0];
      if (error) {
        this.writeFailure({
          name: "",
          project: module.project.name,
          moduleId: module.moduleId,
          error,
        });
      }
    }
    this.changed();
  }

  public onTestRunEnd(
    _modules: ReadonlyArray<TestModule>,
    unhandledErrors: ReadonlyArray<unknown>,
    reason: "passed" | "interrupted" | "failed",
  ): void {
    this.finish(
      reason === "passed" && unhandledErrors.length === 0 ? "passed" : "failed",
    );
  }
}
