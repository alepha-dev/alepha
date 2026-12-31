import { isAbsolute, relative, resolve } from "node:path";

import { type BunTestCase, BunTestJunit } from "./BunTestJunit.ts";

/**
 * The two reports of `alepha test --coverage`, from the root of the app.
 */
export const COVERAGE_SUMMARY_FILE = "coverage/coverage-summary.json";
export const TEST_RESULTS_FILE = "coverage/test-results.json";

/**
 * What one `bun test` process measured.
 */
export interface BunTestMeasure {
  startTime: number;
  endTime: number;

  /**
   * Absent when Bun stopped before writing it.
   */
  junit?: string;

  /**
   * Absent when no source file was loaded: Bun writes no file then.
   */
  lcov?: string;
}

/**
 * One source file, over all the passes.
 */
interface CoveredFile {
  /**
   * Whether a pass ran each line.
   */
  lines: Map<number, boolean>;
  functions: number;
  functionsHit: number;
}

interface CoverageFigure {
  total: number;
  covered: number;
  skipped: number;
  pct: number | "Unknown";
}

type CoverageFigures = Record<"lines" | "functions", CoverageFigure>;

/**
 * Turns what Bun writes, an lcov file and a JUnit one for each pass, into the
 * two reports `alepha test --coverage` promises on both toolchains (#Q6719):
 * istanbul's `json-summary` and Vitest's JSON report, in the parts a reader of
 * totals needs.
 *
 * Bun measures lines and functions. Branches and statements are left out, never
 * written as 0.
 */
export class BunTestCoverage {
  protected readonly files = new Map<string, CoveredFile>();
  protected readonly measures: Array<
    Omit<BunTestMeasure, "junit" | "lcov"> & { cases: BunTestCase[] }
  > = [];
  protected readonly junit = new BunTestJunit();
  protected readonly root: string;

  /**
   * @param root the folder the paths are relative to.
   */
  constructor(root: string) {
    this.root = root;
  }

  /**
   * @param setupFiles left out of the figures, as Vitest does.
   */
  public add(measure: BunTestMeasure, setupFiles: string[] = []): void {
    const { startTime, endTime, junit = "", lcov = "" } = measure;
    this.measures.push({
      startTime,
      endTime,
      cases: this.junit.parse(junit),
    });
    this.addLcov(lcov, setupFiles);
  }

  /**
   * `coverage-summary.json`: the total, then each file.
   */
  public summary(): Record<string, CoverageFigures> {
    const files = [...this.files]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([path, file]) => {
        const lines = [...file.lines.values()];
        return {
          path,
          lines: lines.length,
          linesHit: lines.filter(Boolean).length,
          functions: file.functions,
          functionsHit: file.functionsHit,
        };
      });
    const sum = (key: Exclude<keyof (typeof files)[number], "path">) =>
      files.reduce((total, it) => total + it[key], 0);
    return {
      total: {
        lines: this.figure(
          sum("linesHit"),
          sum("lines"),
          // What istanbul writes when no file was loaded.
          files.length === 0 ? "Unknown" : 100,
        ),
        functions: this.figure(
          sum("functionsHit"),
          sum("functions"),
          files.length === 0 ? "Unknown" : 100,
        ),
      },
      ...Object.fromEntries(
        files.map((it) => [
          it.path,
          {
            lines: this.figure(it.linesHit, it.lines),
            functions: this.figure(it.functionsHit, it.functions),
          },
        ]),
      ),
    };
  }

  /**
   * `test-results.json`.
   *
   * @param success whether every pass was green. A file that does not load, or
   * a worker that crashes, is no failed test and still a failed run.
   */
  public results(success: boolean) {
    const cases = this.measures.flatMap((it) => it.cases);
    // A failure outside of any test is no test, in Vitest's report either.
    const tests = cases.filter((it) => it.name !== BunTestJunit.UNHANDLED);
    const count = (state: BunTestCase["state"]) =>
      tests.filter((it) => it.state === state).length;
    return {
      numTotalTests: tests.length,
      numPassedTests: count("passed"),
      numFailedTests: count("failed"),
      numPendingTests: count("skipped"),
      numTodoTests: count("todo"),
      startTime: this.measures[0]?.startTime ?? 0,
      success,
      testResults: this.measures.flatMap(({ cases, startTime, endTime }) =>
        [...new Set(cases.map((it) => it.file))].map((file) => ({
          name: resolve(this.root, file),
          status: cases.some((it) => it.file === file && it.state === "failed")
            ? "failed"
            : "passed",
          // Those of its pass: the clock of `alepha test`, not of a worker.
          startTime,
          endTime,
        })),
      ),
    };
  }

  /**
   * A line is covered once a pass ran it. Functions come as two numbers and no
   * name, so nothing tells which ones a second pass ran again: the higher count
   * is kept, which is a minimum.
   */
  protected addLcov(lcov: string, setupFiles: string[]): void {
    let file: CoveredFile | undefined;
    for (const line of lcov.split(/\r?\n/)) {
      const [, key, value] = /^(SF|DA|FNF|FNH):(.*)$/.exec(line) ?? [];
      if (key === "SF") {
        file = this.file(value, setupFiles);
      } else if (!file) {
        continue;
      } else if (key === "DA") {
        const [number, hits] = value.split(",").map(Number);
        file.lines.set(number, hits > 0 || file.lines.get(number) === true);
      } else if (key === "FNF") {
        file.functions = Math.max(file.functions, Number(value));
      } else if (key === "FNH") {
        file.functionsHit = Math.max(file.functionsHit, Number(value));
      }
    }
  }

  /**
   * The entry of a file, or nothing for one Vitest does not count: a setup
   * file, or a file outside of the root.
   */
  protected file(path: string, setupFiles: string[]): CoveredFile | undefined {
    const absolute = resolve(this.root, path);
    const fromRoot = relative(this.root, absolute);
    if (
      setupFiles.includes(absolute) ||
      isAbsolute(fromRoot) ||
      /^\.\.([\\/]|$)/.test(fromRoot)
    ) {
      return undefined;
    }
    let file = this.files.get(absolute);
    if (!file) {
      file = { lines: new Map(), functions: 0, functionsHit: 0 };
      this.files.set(absolute, file);
    }
    return file;
  }

  /**
   * Rounded down to two decimals, as istanbul does.
   */
  protected figure(
    covered: number,
    total: number,
    empty: CoverageFigure["pct"] = 100,
  ): CoverageFigure {
    return {
      total,
      covered,
      skipped: 0,
      pct: total === 0 ? empty : Math.floor((10_000 * covered) / total) / 100,
    };
  }
}
