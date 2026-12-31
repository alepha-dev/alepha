import { resolve } from "node:path";

import { ProgressWriter } from "alepha/testing/vitest";

/**
 * One line a worker of `bun test` sends.
 */
interface BunTestEvent {
  /**
   * The spec file, as an absolute path.
   */
  file: string;

  /**
   * The file is done.
   */
  end?: true;

  /**
   * The test, unique in its file.
   */
  id?: string;
  name?: string;
  state?: string;
  message?: string;
  stack?: string;
}

interface JunitCase {
  /**
   * As the file writes it: relative to the root.
   */
  file: string;
  name: string;
  line?: number;
  state: "passed" | "failed" | "skipped";
  message?: string;
  stack?: string;
}

/**
 * Reports `bun test` while it runs (#Q6720), in the lines `progressPlugin`
 * writes for Vitest.
 *
 * Bun takes no reporter of one's own, and prints no passing test in an agent
 * session. So a preload sends each result from the hooks, and the JUnit file,
 * which Bun writes when it ends, corrects them: a skipped test runs no hook, and
 * a file that does not load has no test.
 *
 * One instance for the whole run: the passes add up.
 */
export class BunTestProgress extends ProgressWriter {
  /**
   * The name Bun gives what fails outside of any test.
   */
  protected static readonly UNHANDLED = "(unhandled error)";

  /**
   * The counts of the passes that ended.
   */
  protected ended = {
    filesDone: 0,
    filesFailed: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
  };

  // The pass under way.
  protected project = "";
  protected readonly states = new Map<string, string>();
  protected readonly doneFiles = new Set<string>();
  protected readonly failedFiles = new Set<string>();

  /**
   * The failures already written, as many times as they were: two tests of a
   * file may have one name.
   */
  protected readonly written = new Map<string, number>();

  /**
   * The preload that sends the events. It has to be the first one: the hook
   * registered first runs last, once the others may have failed the test.
   *
   * The path is in its source and not in a variable, which a spec would see.
   */
  public static preload(events: string): string {
    return `// Written by \`alepha test\` for one run.
import { appendFileSync } from "node:fs";
import { afterAll, afterEach } from "vitest";

// Kept from a spec that mocks node:fs.
const append = appendFileSync;
const file = Bun.main;
const send = (event) => {
  try {
    append(${JSON.stringify(events)}, JSON.stringify({ file, ...event }) + "\\n");
  } catch {}
};

afterEach((context) => {
  const task = context?.task;
  const result = task?.result;
  if (!result) return;
  let state = result.state;
  // It runs again.
  if (state === "fail" && (result.retryCount ?? 0) < (task.retry ?? 0)) return;
  if (task.fails) state = state === "fail" ? "pass" : "fail";
  const error = state === "fail" ? result.errors?.[0] : undefined;
  send({
    id: task.id,
    name: task.fullTestName ?? task.name,
    state,
    message: error?.message?.slice(0, 1000),
    stack: error?.stack?.slice(0, 4000),
  });
});
afterAll(() => send({ end: true }));
`;
  }

  /**
   * @param files how many spec files the whole run has.
   */
  public begin(files: number): void {
    this.files = files;
    this.writeCounts("running");
  }

  public beginPass(project: string): void {
    this.project = project;
    this.states.clear();
    this.doneFiles.clear();
    this.failedFiles.clear();
    this.written.clear();
  }

  /**
   * Take in complete lines of the events file.
   */
  public receive(lines: string): void {
    for (const line of lines.split("\n")) {
      let event: BunTestEvent;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.end) {
        this.doneFiles.add(event.file);
      } else if (event.id && event.state) {
        this.states.set(`${event.file}\0${event.id}`, event.state);
        if (event.state === "fail") {
          this.failedFiles.add(event.file);
          // Bun gives a timeout no message here. The JUnit file has one.
          if (event.message) {
            this.fail(event.file, event.name ?? "", event.message, event.stack);
          }
        }
      }
    }
    const states = [...this.states.values()];
    const passed = states.filter((it) => it === "pass").length;
    const failed = states.filter((it) => it === "fail").length;
    this.count({
      filesDone: this.doneFiles.size,
      filesFailed: this.failedFiles.size,
      passed,
      failed,
      skipped: states.length - passed - failed,
    });
    this.changed();
  }

  /**
   * @param files how many spec files the pass had.
   * @param junit what Bun wrote, or nothing when it stopped before.
   */
  public endPass(files: number, junit?: string): void {
    if (junit) {
      const cases = this.parse(junit);
      const failed = cases.filter((it) => it.state === "failed");
      for (const it of failed) {
        const file = resolve(this.options.root, it.file);
        const name = it.name === BunTestProgress.UNHANDLED ? "" : it.name;
        const key = `${file}\0${name}`;
        const count = this.written.get(key) ?? 0;
        if (count > 0) {
          this.written.set(key, count - 1);
          continue;
        }
        const line = this.lineIn(it.stack, it.file) ?? it.line;
        this.writeFailure({
          name,
          project: this.project,
          moduleId: file,
          error: {
            message: it.message,
            stacks: line ? [{ file, line }] : [],
          },
        });
      }
      this.count({
        filesDone: files,
        filesFailed: new Set(failed.map((it) => it.file)).size,
        passed: cases.filter((it) => it.state === "passed").length,
        failed: failed.filter((it) => it.name !== BunTestProgress.UNHANDLED)
          .length,
        skipped: cases.filter((it) => it.state === "skipped").length,
      });
    }
    this.ended = {
      filesDone: this.filesDone,
      filesFailed: this.filesFailed,
      passed: this.passed,
      failed: this.failed,
      skipped: this.skipped,
    };
    this.changed();
  }

  public end(state: "passed" | "failed"): void {
    this.finish(state);
  }

  /**
   * The counts of the pass under way, on top of those that ended.
   */
  protected count(pass: BunTestProgress["ended"]): void {
    this.filesDone = this.ended.filesDone + pass.filesDone;
    this.filesFailed = this.ended.filesFailed + pass.filesFailed;
    this.passed = this.ended.passed + pass.passed;
    this.failed = this.ended.failed + pass.failed;
    this.skipped = this.ended.skipped + pass.skipped;
  }

  protected fail(
    file: string,
    name: string,
    message: string,
    stack?: string,
  ): void {
    const key = `${file}\0${name}`;
    this.written.set(key, (this.written.get(key) ?? 0) + 1);
    const line = this.lineIn(stack, file);
    this.writeFailure({
      name,
      project: this.project,
      moduleId: file,
      error: { message, stacks: line ? [{ file, line }] : [] },
    });
  }

  /**
   * The line of the first frame that is in the file.
   */
  protected lineIn(stack: string | undefined, file: string) {
    for (const frame of stack?.split("\n") ?? []) {
      const at = frame.indexOf(`${file}:`);
      const line =
        at < 0 ? 0 : Number.parseInt(frame.slice(at + file.length + 1));
      if (line > 0) {
        return line;
      }
    }
    return undefined;
  }

  /**
   * The tests of a JUnit file written with `--reporter-junit-suites=flat`,
   * where a test has its groups in its name.
   */
  protected parse(junit: string): JunitCase[] {
    const attributes = String.raw`((?:\s+[\w:-]+="[^"]*")*)\s*`;
    const testcase = new RegExp(
      `<testcase${attributes}(?:/>|>([\\s\\S]*?)</testcase>)`,
      "g",
    );
    const failure = new RegExp(
      `<failure${attributes}(?:/>|>([\\s\\S]*?)</failure>)`,
    );
    return [...junit.matchAll(testcase)].map(([, head, body = ""]) => {
      const { name = "", file = "", line } = this.attributes(head);
      const failed = failure.exec(body);
      return {
        file,
        name,
        line: line ? Number(line) : undefined,
        state: failed
          ? "failed"
          : /<skipped\b/.test(body)
            ? "skipped"
            : "passed",
        message: failed ? this.attributes(failed[1]).message : undefined,
        stack: failed ? this.unescape(failed[2] ?? "") : undefined,
      };
    });
  }

  protected attributes(text: string): Record<string, string | undefined> {
    return Object.fromEntries(
      [...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map(([, key, value]) => [
        key,
        this.unescape(value),
      ]),
    );
  }

  protected unescape(text: string): string {
    const named: Record<string, string> = {
      lt: "<",
      gt: ">",
      quot: '"',
      apos: "'",
      amp: "&",
    };
    return text.replace(
      /&(?:#x([\da-f]+)|#(\d+)|(lt|gt|quot|apos|amp));/gi,
      (_, hex, decimal, name) =>
        name
          ? named[name.toLowerCase()]
          : String.fromCodePoint(
              hex ? Number.parseInt(hex, 16) : Number(decimal),
            ),
    );
  }
}
