import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { BunTestCoverage } from "../helpers/BunTestCoverage.ts";

/**
 * The lcov and the JUnit text are in the shape Bun 1.5.0 gives them. The real
 * ones are read in `apps/e2e-cli/src/cli-bun.e2e.spec.ts`.
 */
describe("BunTestCoverage", () => {
  const root = resolve("/app");
  const path = (file: string) => resolve(root, file);

  const record = (
    file: string,
    lines: Record<number, number>,
    [found, hit]: [number, number],
  ) =>
    [
      "TN:",
      `SF:${file}`,
      `FNF:${found}`,
      `FNH:${hit}`,
      ...Object.entries(lines).map(([line, hits]) => `DA:${line},${hits}`),
      "end_of_record",
      "",
    ].join("\n");

  const measure = (it: { junit?: string; lcov?: string; at?: number }) => ({
    startTime: it.at ?? 0,
    endTime: (it.at ?? 0) + 10,
    ...it,
  });

  it("counts a line either pass ran once, and the higher count of functions", () => {
    const coverage = new BunTestCoverage(root);
    coverage.add(
      measure({
        lcov: record("src/a.ts", { 1: 2, 2: 1, 3: 0, 4: 0 }, [3, 1]),
      }),
    );
    coverage.add(
      measure({
        lcov:
          record("src/a.ts", { 1: 1, 2: 0, 3: 5, 4: 0 }, [3, 2]) +
          record("src/b.ts", { 1: 1, 2: 0 }, [0, 0]),
      }),
    );

    const figure = (covered: number, total: number, pct: number) => ({
      total,
      covered,
      skipped: 0,
      pct,
    });
    // Neither branches nor statements, which Bun does not measure.
    expect(coverage.summary()).toEqual({
      total: { lines: figure(4, 6, 66.66), functions: figure(2, 3, 66.66) },
      [path("src/a.ts")]: {
        lines: figure(3, 4, 75),
        functions: figure(2, 3, 66.66),
      },
      [path("src/b.ts")]: {
        lines: figure(1, 2, 50),
        functions: figure(0, 0, 100),
      },
    });
  });

  it("leaves out what Vitest does: setup files, and files out of the root", () => {
    const coverage = new BunTestCoverage(root);
    coverage.add(
      measure({
        lcov: ["test/setup.ts", "../other/x.ts", "src/a.ts", "..env.ts"]
          .map((it) => record(it, { 1: 1 }, [1, 1]))
          .join(""),
      }),
      [path("test/setup.ts")],
    );

    expect(Object.keys(coverage.summary())).toEqual([
      "total",
      path("..env.ts"),
      path("src/a.ts"),
    ]);
  });

  it("writes an empty report when no source file was loaded", () => {
    const coverage = new BunTestCoverage(root);
    coverage.add(measure({}));

    expect(coverage.summary()).toEqual({
      total: {
        lines: { total: 0, covered: 0, skipped: 0, pct: "Unknown" },
        functions: { total: 0, covered: 0, skipped: 0, pct: "Unknown" },
      },
    });
  });

  it("counts the tests by state, and times the passes", () => {
    const coverage = new BunTestCoverage(root);
    coverage.add(
      measure({
        at: 1000,
        junit: `<testsuites>
<testcase name="a" file="a.spec.ts" line="1" />
<testcase name="b" file="a.spec.ts" line="2"><failure type="E" message="no" /></testcase>
<testcase name="c" file="a.spec.ts" line="3"><skipped /></testcase>
<testcase name="d" file="a.spec.ts" line="4"><skipped message="TODO" /></testcase>
</testsuites>`,
      }),
    );
    coverage.add(
      measure({
        at: 2000,
        junit: `<testcase name="(unhandled error)" file="b.spec.ts"><failure type="E" message="no" /></testcase>
<testcase name="a" file="c.spec.ts" line="1" />`,
      }),
    );

    expect(coverage.results(false)).toEqual({
      numTotalTests: 5,
      numPassedTests: 2,
      numFailedTests: 1,
      numPendingTests: 1,
      numTodoTests: 1,
      startTime: 1000,
      success: false,
      testResults: [
        { name: "a.spec.ts", status: "failed", startTime: 1000, endTime: 1010 },
        { name: "b.spec.ts", status: "failed", startTime: 2000, endTime: 2010 },
        { name: "c.spec.ts", status: "passed", startTime: 2000, endTime: 2010 },
      ].map((it) => ({ ...it, name: path(it.name) })),
    });
  });
});
