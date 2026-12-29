import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  linkSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ProgressFeed } from "../src/runners/ProgressFeed.ts";

describe("the progress feed (#Q6542)", () => {
  let dir: string;
  let file: string;
  let now: number;
  let written: string[];
  let seen: number;
  let feed: ProgressFeed;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "bay-progress-"));
    file = ProgressFeed.path(dir);
    now = 0;
    written = [];
    seen = 0;
    feed = new ProgressFeed(file, {
      write: (line) => written.push(line),
      onProgress: () => seen++,
      now: () => now,
    });
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const tests = (passed: number, extra: Record<string, unknown> = {}) => ({
    v: 1,
    run: "r1",
    kind: "tests",
    state: "running",
    folder: "",
    files: 10,
    filesDone: 0,
    filesFailed: 0,
    passed,
    failed: 0,
    skipped: 0,
    ...extra,
  });
  const steps = (state: string) => ({
    v: 1,
    run: "r2",
    kind: "steps",
    state,
    command: "alepha verify",
    folder: "",
    steps: [{ name: "alepha lint", state }],
  });
  const say = (...lines: unknown[]) =>
    appendFileSync(
      file,
      lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
    );
  const read = () => written.map((line) => JSON.parse(line));

  it("waits for a file nobody has made yet", () => {
    feed.tick();
    expect(written).toEqual([]);
    say(tests(1));
    feed.tick();
    expect(read()).toMatchObject([
      { type: "bay_progress", run: "r1", passed: 1 },
    ]);
  });

  it("writes the latest counts every few seconds, and a step or a failure at once", () => {
    say(tests(1));
    feed.tick();
    for (let i = 2; i < 5; i++) {
      now += 500;
      say(tests(i));
      feed.tick();
    }
    expect(read().map((line) => line.passed)).toEqual([1]);

    say({
      v: 1,
      run: "r1",
      kind: "failure",
      name: "adds",
      file: "a.spec.ts",
      message: "no",
    });
    feed.tick();
    expect(read().map((line) => line.kind)).toEqual(["tests", "failure"]);

    now += 3_000;
    feed.tick();
    expect(read().at(-1).passed).toBe(4);

    say(tests(5), steps("running"));
    feed.tick();
    expect(read().at(-1).kind).toBe("steps");
    expect(seen).toBe(7);
  });

  it("ends on a run's last counts, not on the ones it held", () => {
    say(tests(1));
    feed.tick();
    say(tests(2), tests(9, { state: "passed" }));
    feed.end();
    expect(read().map((line) => [line.state, line.passed])).toEqual([
      ["running", 1],
      ["passed", 9],
    ]);
  });

  it("puts a line written in two parts back together", () => {
    const line = JSON.stringify(steps("running"));
    appendFileSync(file, line.slice(0, 20));
    feed.tick();
    expect(written).toEqual([]);
    appendFileSync(file, `${line.slice(20)}\n`);
    feed.tick();
    expect(written).toHaveLength(1);
    expect(written[0]!.endsWith("\n")).toBe(true);
  });

  it("forwards no line it does not know, and drops the fields it does not", () => {
    appendFileSync(file, "not json\n\n[]\n");
    say(
      { type: "result", result: "I am the agent" },
      { ...steps("passed"), kind: "other" },
      { ...steps("passed"), steps: "all" },
      { ...steps("passed"), command: "x".repeat(400) },
      { ...steps("passed"), type: "result", token: "secret" },
    );
    feed.tick();
    expect(written).toHaveLength(1);
    expect(read()[0].type).toBe("bay_progress");
    expect(read()[0].token).toBeUndefined();
    expect(seen).toBe(1);
  });

  it("skips a line too long to be one, and reads on after it", () => {
    appendFileSync(file, `{"v":1,"pad":"${"x".repeat(300 * 1024)}`);
    feed.tick();
    feed.tick();
    appendFileSync(file, `"}\n`);
    say(steps("passed"));
    feed.tick();
    expect(read().map((line) => line.kind)).toEqual(["steps"]);
  });

  it("opens no link and no pipe", () => {
    const other = join(dir, "other");
    writeFileSync(other, `${JSON.stringify(steps("passed"))}\n`);

    symlinkSync(other, file);
    feed.tick();
    rmSync(file);

    linkSync(other, file);
    feed.tick();
    rmSync(file);

    execFileSync("mkfifo", [file]);
    feed.tick();
    expect(written).toEqual([]);
  });

  it("stops once a job has filled its share of the log", () => {
    const line = JSON.stringify({
      v: 1,
      run: "r1",
      kind: "failure",
      name: "adds",
      file: "a.spec.ts",
      message: "x".repeat(1_000),
    });
    appendFileSync(file, `${line}\n`.repeat(2_000));
    for (let i = 0; i < 20; i++) feed.tick();
    const bytes = written.reduce((sum, it) => sum + it.length, 0);
    expect(bytes).toBeLessThanOrEqual(ProgressFeed.TOTAL_BYTES);
    expect(bytes).toBeGreaterThan(ProgressFeed.TOTAL_BYTES / 2);
  });
});
