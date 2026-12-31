import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { BunTestProgress } from "../helpers/BunTestProgress.ts";

/**
 * The events and the JUnit files are in the shape Bun 1.5.0 gives them. The
 * real ones are read in `apps/e2e-cli/src/cli-bun.e2e.spec.ts`.
 */
describe("BunTestProgress", () => {
  let dir: string;
  let root: string;
  let file: string;
  let progress: BunTestProgress;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "alepha-bun-progress-"));
    await mkdir(join(dir, ".git"));
    root = join(dir, "apps/web");
    file = join(dir, "progress.ndjson");
    progress = new BunTestProgress({ file, root, parent: "run:1" });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const lines = async (kind: string) =>
    (await readFile(file, "utf8"))
      .trim()
      .split("\n")
      .map((it) => JSON.parse(it))
      .filter((it) => it.kind === kind);

  const events = (...list: object[]) =>
    list
      .map((it) => JSON.stringify({ file: join(root, "a.spec.ts"), ...it }))
      .join("\n");

  const junit = (...cases: string[]) =>
    `<?xml version="1.0"?>\n<testsuites>\n<testsuite name="a">${cases.join("\n")}</testsuite></testsuites>`;

  it("writes a failure as it comes, and not again from the JUnit file", async () => {
    progress.begin(1);
    progress.beginPass("server");
    progress.receive(
      events(
        { id: "1", name: "cart > adds", state: "pass" },
        {
          id: "2",
          name: "cart > removes",
          state: "fail",
          message: "expected 1",
          stack: `Error: expected 1\n    at toBe (unknown)\n    at <anonymous> (${join(root, "a.spec.ts")}:12:4)`,
        },
      ),
    );

    const failure = {
      v: 1,
      parent: "run:1",
      name: "cart > removes",
      project: "server",
      file: "apps/web/a.spec.ts",
      line: 12,
      message: "expected 1",
    };
    expect(await lines("failure")).toEqual([expect.objectContaining(failure)]);

    progress.endPass(
      1,
      junit(
        '<testcase name="cart &gt; adds" file="a.spec.ts" line="3" />',
        '<testcase name="cart &gt; removes" file="a.spec.ts" line="9"><failure type="E" message="expected 1">E: expected 1</failure></testcase>',
      ),
    );
    progress.end("failed");

    expect(await lines("failure")).toHaveLength(1);
    expect((await lines("tests")).at(-1)).toMatchObject({
      state: "failed",
      folder: "apps/web",
      files: 1,
      filesDone: 1,
      filesFailed: 1,
      passed: 1,
      failed: 1,
      skipped: 0,
    });
  });

  it("takes from the JUnit file what no hook sees", async () => {
    progress.begin(2);
    progress.beginPass("server");
    // A timeout has no message in the hook.
    progress.receive(events({ id: "1", name: "waits", state: "fail" }));
    expect(await lines("failure")).toEqual([]);

    progress.endPass(
      2,
      junit(
        '<testcase name="waits" file="a.spec.ts" line="8"><failure type="TimeoutError" message="test timed out" /></testcase>',
        '<testcase name="later" file="a.spec.ts" line="9"><skipped message="TODO" /></testcase>',
        '<testcase name="again" file="a.spec.ts" line="10"><flakyFailure message="once">x</flakyFailure></testcase>',
        '<testcase name="(unhandled error)" file="b.spec.ts"><failure type="Error" message="no &quot;x&quot; &amp; &lt;y&gt;&#10;">Error: no&#10;      at b.spec.ts:7:11&#10;</failure></testcase>',
      ),
    );
    progress.end("failed");

    expect(await lines("failure")).toEqual([
      expect.objectContaining({
        name: "waits",
        file: "apps/web/a.spec.ts",
        line: 8,
        message: "test timed out",
      }),
      expect.objectContaining({
        name: "",
        file: "apps/web/b.spec.ts",
        line: 7,
        message: 'no "x" & <y>\n',
      }),
    ]);
    expect((await lines("tests")).at(-1)).toMatchObject({
      filesDone: 2,
      filesFailed: 2,
      passed: 1,
      failed: 1,
      skipped: 1,
    });
  });

  it("finds the line in the frames Bun writes on Windows", async () => {
    progress.begin(1);
    progress.beginPass("server");
    progress.endPass(
      1,
      junit(
        '<testcase name="(unhandled error)" file="src/b.spec.ts"><failure type="Error" message="no">Error: no&#10;      at D:\\app\\src\\b.spec.ts:7:11&#10;</failure></testcase>',
      ),
    );

    expect(await lines("failure")).toEqual([
      expect.objectContaining({ name: "", line: 7 }),
    ]);
  });

  it("adds the passes up under one run", async () => {
    progress.begin(3);
    progress.beginPass("server");
    progress.receive(events({ id: "1", name: "a", state: "pass" }));
    progress.endPass(2, junit('<testcase name="a" file="a.spec.ts" />'));
    progress.beginPass("browser");
    progress.receive(
      events({ id: "1", name: "a", state: "pass" }, { end: true }),
    );
    // Bun stopped before it wrote the file.
    progress.endPass(1);
    progress.end("passed");

    const counts = await lines("tests");
    expect(new Set(counts.map((it) => it.run)).size).toBe(1);
    expect(counts.at(-1)).toMatchObject({
      state: "passed",
      files: 3,
      filesDone: 3,
      passed: 2,
    });
  });
});
