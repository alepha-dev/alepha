import type { TraceTestFailure } from "./TraceStepCards.ts";

/**
 * What a test run's output says: its counts, and its first failures.
 */
export interface TestRunSummary {
  passed: number;
  failed: number;
  skipped: number;
  files?: number;
  filesFailed?: number;
  failures: TraceTestFailure[];
}

/**
 * Pure parsers for the default reporters of `bun test` and Vitest (#E245,
 * #Q5768), fed a test command's full output on the server when its step's
 * result arrives (the stored preview is only the output's tail, past the
 * failures). A run that mixes reporters (`yarn v` over several workspaces)
 * sums every block they recognise. Browser-loadable, like `AgentTranscript`.
 */
export class TestOutputParsers {
  public static readonly MAX_FAILURES = 5;
  public static readonly MESSAGE_MAX = 600;

  /**
   * Every block both parsers recognise, summed, or `undefined` when the
   * output holds no summary line of either.
   */
  public static parse(output: string): TestRunSummary | undefined {
    const text = TestOutputParsers.clean(output);
    const blocks = [
      TestOutputParsers.vitest(text),
      TestOutputParsers.bun(text),
    ].filter((it): it is TestRunSummary => it !== undefined);
    if (blocks.length === 0) return undefined;
    const sum: TestRunSummary = {
      passed: 0,
      failed: 0,
      skipped: 0,
      failures: [],
    };
    for (const block of blocks) {
      sum.passed += block.passed;
      sum.failed += block.failed;
      sum.skipped += block.skipped;
      if (block.files !== undefined) sum.files = (sum.files ?? 0) + block.files;
      if (block.filesFailed !== undefined) {
        sum.filesFailed = (sum.filesFailed ?? 0) + block.filesFailed;
      }
      sum.failures.push(...block.failures);
    }
    sum.failures = sum.failures.slice(0, TestOutputParsers.MAX_FAILURES);
    return sum;
  }

  /**
   * Vitest's default reporter: `Test Files  2 failed | 1 passed (3)` and
   * `Tests  2 failed | 3 passed | 1 skipped (6)` (each summary of a
   * several-workspace run summed), and its `FAIL  file > suite > test`
   * blocks, each with the assertion and the ` ❯ file:line:col` it points at.
   */
  public static vitest(text: string): TestRunSummary | undefined {
    const lines = text.split("\n");
    let seen = false;
    const sum: TestRunSummary = {
      passed: 0,
      failed: 0,
      skipped: 0,
      failures: [],
    };
    let files = 0;
    let filesFailed = 0;
    for (const line of lines) {
      const fileMatch = /^\s*Test Files\s+(.+?)\s*\((\d+)\)\s*$/.exec(line);
      if (fileMatch) {
        const counts = TestOutputParsers.counts(fileMatch[1]);
        files += Number(fileMatch[2]);
        filesFailed += counts.failed;
        continue;
      }
      const testMatch = /^\s*Tests\s+(.+?)\s*\((\d+)\)\s*$/.exec(line);
      if (testMatch) {
        const counts = TestOutputParsers.counts(testMatch[1]);
        sum.passed += counts.passed;
        sum.failed += counts.failed;
        sum.skipped += counts.skipped;
        seen = true;
      }
    }
    if (!seen) return undefined;

    const names = new Set<string>();
    for (let i = 0; i < lines.length; i += 1) {
      const fail = /^\s*FAIL\s+(\|[^|]+\|\s+)?(\S+)\s+>\s+(.+?)\s*$/.exec(
        lines[i],
      );
      if (!fail) continue;
      const name = fail[3].split(/\s+>\s+/).join(" › ");
      if (names.has(`${fail[2]}|${name}`)) continue;
      names.add(`${fail[2]}|${name}`);
      const body: string[] = [];
      const project = fail[1]?.trim().replace(/^\||\|$/g, "");
      let file: string | undefined = fail[2];
      let line: number | undefined;
      let j = i + 1;
      for (; j < lines.length; j += 1) {
        const current = lines[j];
        if (/^\s*FAIL\s/.test(current) || /^⎯{3,}/.test(current.trim())) {
          break;
        }
        const at = /^\s*❯\s+(\S+?):(\d+)(?::\d+)?\s*$/.exec(current);
        if (at) {
          file = at[1];
          line = Number(at[2]);
          break;
        }
        body.push(current);
      }
      sum.failures.push({
        name: name.slice(0, 500),
        ...(file ? { file: file.slice(0, 500) } : {}),
        ...(project ? { project: project.slice(0, 100) } : {}),
        ...(line !== undefined ? { line } : {}),
        ...TestOutputParsers.message(body),
      });
      if (sum.failures.length >= TestOutputParsers.MAX_FAILURES) break;
    }
    return {
      ...sum,
      ...(files > 0 ? { files, filesFailed } : {}),
    };
  }

  /**
   * `bun test`'s default reporter: ` 47 pass`, ` 1 fail`, ` 2 skip`,
   * `Ran 50 tests across 12 files.`, and each `(fail) suite > test` line
   * after the `error:` block of its assertion, under the `file.test.ts:`
   * header of its file.
   */
  public static bun(text: string): TestRunSummary | undefined {
    const lines = text.split("\n");
    let seen = false;
    const sum: TestRunSummary = {
      passed: 0,
      failed: 0,
      skipped: 0,
      failures: [],
    };
    let files: number | undefined;
    let fileHeader: string | undefined;
    let buffer: string[] = [];
    const failedFiles = new Set<string>();
    for (const line of lines) {
      const count = /^\s*(\d+)\s+(pass|fail|skip|todo)\s*$/.exec(line);
      if (count) {
        const value = Number(count[1]);
        if (count[2] === "pass") sum.passed += value;
        else if (count[2] === "fail") sum.failed += value;
        else sum.skipped += value;
        seen = true;
        continue;
      }
      const ran = /^Ran \d+ tests? across (\d+) files?\./.exec(line.trim());
      if (ran) {
        files = (files ?? 0) + Number(ran[1]);
        continue;
      }
      const header = /^(\S+\.(?:test|spec)\.[cm]?[jt]sx?):\s*$/.exec(line);
      if (header) {
        fileHeader = header[1];
        buffer = [];
        continue;
      }
      const fail = /^\(fail\)\s+(.+?)(?:\s+\[[\d.]+m?s\])?\s*$/.exec(line);
      if (fail) {
        if (sum.failures.length < TestOutputParsers.MAX_FAILURES) {
          const errorAt = buffer.findIndex((it) =>
            it.trim().startsWith("error:"),
          );
          const body: string[] = [];
          let lineNo: number | undefined;
          for (const current of errorAt >= 0 ? buffer.slice(errorAt) : []) {
            const at = /^\s+at\s.*?:(\d+):\d+\)?\s*$/.exec(current);
            if (at) {
              lineNo ??= Number(at[1]);
              continue;
            }
            body.push(current);
          }
          sum.failures.push({
            name: fail[1]
              .split(/\s+>\s+/)
              .join(" › ")
              .slice(0, 500),
            ...(fileHeader ? { file: fileHeader.slice(0, 500) } : {}),
            ...(lineNo !== undefined ? { line: lineNo } : {}),
            ...TestOutputParsers.message(body),
          });
        }
        if (fileHeader) failedFiles.add(fileHeader);
        buffer = [];
        continue;
      }
      if (/^\((pass|skip|todo)\)\s/.test(line)) {
        buffer = [];
        continue;
      }
      buffer.push(line);
    }
    if (!seen) return undefined;
    return {
      ...sum,
      ...(files !== undefined ? { files, filesFailed: failedFiles.size } : {}),
    };
  }

  /**
   * `2 failed | 3 passed | 1 skipped | 1 todo`.
   */
  protected static counts(text: string): {
    passed: number;
    failed: number;
    skipped: number;
  } {
    const out = { passed: 0, failed: 0, skipped: 0 };
    for (const part of text.split("|")) {
      const match = /(\d+)\s+(passed|failed|skipped|todo)/.exec(part);
      if (!match) continue;
      const value = Number(match[1]);
      if (match[2] === "passed") out.passed += value;
      else if (match[2] === "failed") out.failed += value;
      else out.skipped += value;
    }
    return out;
  }

  /**
   * An assertion block, its blank edges trimmed and capped.
   */
  protected static message(body: string[]): { message?: string } {
    const lines = body.map((it) => it.replace(/\s+$/, ""));
    while (lines.length && !lines[0].trim()) lines.shift();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    const text = lines.join("\n");
    if (!text) return {};
    return {
      message:
        text.length > TestOutputParsers.MESSAGE_MAX
          ? `${text.slice(0, TestOutputParsers.MESSAGE_MAX - 1)}…`
          : text,
    };
  }

  /**
   * The output without ANSI colours, carriage returns, or the
   * `[workspace]: ` prefix `yarn workspaces foreach` puts on each line.
   */
  public static clean(output: string): string {
    return output
      .replace(/\u001b\[[0-9;]*m/g, "")
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.replace(/^\[[^\]\s]+\]:\s?/, ""))
      .join("\n");
  }
}
