import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TestCase, TestModule, Vitest } from "vitest/node";

import { ProgressReporter } from "../progress.ts";

describe("ProgressReporter", () => {
  let dir: string;
  let file: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "alepha-progress-"));
    await mkdir(join(dir, ".git"));
    file = join(dir, "progress.ndjson");
  });

  afterEach(async () => {
    delete process.env.ALEPHA_PROGRESS_FILE;
    delete process.env.ALEPHA_PROGRESS_PARENT;
    await rm(dir, { recursive: true, force: true });
  });

  const lines = async () =>
    (await readFile(file, "utf-8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

  const moduleOf = (state: string, errors: unknown[] = []) =>
    ({
      moduleId: join(dir, "apps/web/a.spec.ts"),
      project: { name: "web" },
      state: () => state,
      errors: () => errors,
    }) as unknown as TestModule;

  const testCase = (state: string, error?: unknown) =>
    ({
      fullName: "Cart > adds",
      project: { name: "web" },
      module: moduleOf("queued"),
      result: () => ({ state, errors: error ? [error] : [] }),
    }) as unknown as TestCase;

  it("counts tests and files, and writes a failure as it happens", async () => {
    const reporter = new ProgressReporter({
      file,
      root: join(dir, "apps/web"),
      parent: "run:2",
      shard: "1/3",
    });
    reporter.onTestRunStart([{}, {}]);
    reporter.onTestCaseResult(testCase("passed"));
    reporter.onTestCaseResult(
      testCase("failed", {
        message: "\u001b[31mexpected 1 to be 2\u001b[39m",
        stacks: [
          { file: join(dir, "apps/web/helper.ts"), line: 3 },
          { file: join(dir, "apps/web/a.spec.ts"), line: 12 },
        ],
      }),
    );

    // The failure is there before the run ends, and before the next counts.
    expect((await lines()).map((line) => line.kind)).toEqual([
      "tests",
      "failure",
    ]);
    expect((await lines())[1]).toMatchObject({
      name: "Cart > adds",
      project: "web",
      file: "apps/web/a.spec.ts",
      line: 12,
      message: "expected 1 to be 2",
      parent: "run:2",
    });

    reporter.onTestModuleEnd(moduleOf("failed"));
    reporter.onTestRunEnd([], [], "failed");
    expect((await lines()).at(-1)).toMatchObject({
      kind: "tests",
      state: "failed",
      folder: "apps/web",
      shard: "1/3",
      files: 2,
      filesDone: 1,
      filesFailed: 1,
      passed: 1,
      failed: 1,
      skipped: 0,
    });
  });

  it("reports a file that could not be loaded", async () => {
    const reporter = new ProgressReporter({ file, root: dir });
    reporter.onTestRunStart([{}]);
    reporter.onTestModuleEnd(
      moduleOf("failed", [{ message: "Cannot find module './x'" }]),
    );
    expect((await lines())[1]).toMatchObject({
      kind: "failure",
      name: "",
      file: "apps/web/a.spec.ts",
      message: "Cannot find module './x'",
    });
  });

  it("ends as failed when an error escaped every test", async () => {
    const reporter = new ProgressReporter({ file, root: dir });
    reporter.onTestRunStart([]);
    reporter.onTestRunEnd([], [new TypeError("late")], "passed");
    expect((await lines()).at(-1).state).toBe("failed");
  });

  it("never throws when the file cannot be written", () => {
    const reporter = new ProgressReporter({
      file: join(dir, "missing", "x.ndjson"),
      root: dir,
    });
    reporter.onTestRunStart([{}]);
    reporter.onTestRunEnd([], [], "passed");
  });

  it("attaches once per run, and hides the file from the workers", () => {
    const vitest = {
      config: { reporters: ["default"], root: dir },
    } as unknown as Vitest;
    const reporters = vitest.config.reporters as unknown[];

    ProgressReporter.attach(vitest);
    expect(reporters).toEqual(["default"]);

    process.env.ALEPHA_PROGRESS_FILE = file;
    ProgressReporter.attach(vitest);
    ProgressReporter.attach(vitest);
    expect(reporters).toHaveLength(2);
    expect(process.env.ALEPHA_PROGRESS_FILE).toBeUndefined();
  });
});
