import { describe, it } from "vitest";

import { pairLines } from "./codeDiffView.ts";
import { diffFiles } from "./diffFiles.ts";
import { loadGate } from "./loadGate.ts";

const line = (kind: "context" | "add" | "del") => ({
  kind,
  text: "",
  anchor: "",
});

describe("a diff's view", () => {
  it("puts what was added beside what it replaced", ({ expect }) => {
    expect(
      pairLines(
        (["context", "del", "del", "add", "context", "add"] as const).map(line),
      ),
    ).toEqual([
      [0, 0],
      [1, 3],
      [2, undefined],
      [4, 4],
      [undefined, 5],
    ]);
  });

  it("lists every changed file in the tree's order, the unread ones pending and the generated ones closed", ({
    expect,
  }) => {
    const lines = { additions: 1, deletions: 0 };
    const { files, additions } = diffFiles(
      {
        to: "b".repeat(40),
        total: 3,
        page: 0,
        pageSize: 50,
        partial: false,
        files: [
          {
            path: "a.ts",
            kind: "modified",
            generated: false,
            submodule: false,
            status: "loaded",
            hunks: [],
          },
        ],
      },
      {
        files: [
          { path: "a.ts", kind: "modified", generated: false, ...lines },
          { path: "src/b.ts", kind: "added", generated: false, ...lines },
          { path: "yarn.lock", kind: "modified", generated: true, ...lines },
        ],
        additions: 3,
        deletions: 0,
        partial: false,
      },
    );
    expect(files.map((it) => [it.path, it.status])).toEqual([
      ["src/b.ts", "pending"],
      ["a.ts", "loaded"],
      ["yarn.lock", "collapsed"],
    ]);
    expect(additions).toBe(3);
  });

  it("runs a few loads at a time, in order, and goes on after one fails", async ({
    expect,
  }) => {
    const gate = loadGate(2);
    const started: number[] = [];
    let running = 0;
    let most = 0;
    const results = await Promise.allSettled(
      [0, 1, 2, 3, 4].map((it) =>
        gate(async () => {
          started.push(it);
          most = Math.max(most, ++running);
          await Promise.resolve();
          running -= 1;
          if (it === 1) throw new Error("no");
          return it;
        }),
      ),
    );
    expect(started).toEqual([0, 1, 2, 3, 4]);
    expect(most).toBe(2);
    expect(results.map((it) => it.status)).toEqual([
      "fulfilled",
      "rejected",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
  });
});
