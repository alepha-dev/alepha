import { describe, it } from "vitest";

import { CiLogFold } from "../src/api/services/CiLogFold.ts";

describe("CiLogFold (#Q6571)", () => {
  const log = [
    "::group::0:Install",
    "262 packages installed",
    "::endgroup::0:0:512",
    "::group::1:Build",
    "before the tasks",
    "::substep::start:build client",
    "\u001b[32mrendering\u001b[0m chunks",
    "::substep::end:0:38000",
    "::substep::start:build server",
    "bundling",
    "",
  ].join("\n");

  it("reads steps, tasks and lines, whatever way the text is cut", ({
    expect,
  }) => {
    for (const size of [1, 7, 40, log.length]) {
      const fold = new CiLogFold();
      for (let at = 0; at < log.length; at += size) {
        fold.push(log.slice(at, at + size));
      }
      expect(fold.steps).toEqual([
        {
          index: 0,
          name: "Install",
          exitCode: 0,
          ms: 512,
          lines: ["262 packages installed"],
          tasks: [],
        },
        {
          index: 1,
          name: "Build",
          lines: ["before the tasks"],
          tasks: [
            {
              name: "build client",
              exitCode: 0,
              ms: 38_000,
              lines: ["rendering chunks"],
            },
            { name: "build server", lines: ["bundling"] },
          ],
        },
      ]);
    }
  });

  it("ends the task a step died in with the step", ({ expect }) => {
    const fold = new CiLogFold();
    fold.push(`${log}\n::endgroup::1:137:41000\n`);
    expect(fold.steps[1]).toMatchObject({ exitCode: 137, ms: 41_000 });
    expect(fold.steps[1]?.tasks[1]?.exitCode).toBe(137);
  });

  it("keeps the last lines of a long step", ({ expect }) => {
    const fold = new CiLogFold();
    fold.push("::group::0:Test\n");
    for (let i = 0; i < CiLogFold.KEEP_LINES + 10; i += 1) {
      fold.push(`line ${i}\n`);
    }
    expect(fold.steps[0]?.lines).toHaveLength(CiLogFold.KEEP_LINES);
    expect(fold.steps[0]?.lines[0]).toBe("line 10");
  });
});
