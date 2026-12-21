import type { TraceEditCard } from "@lore/core/schemas";
import { describe, expect, it } from "vitest";

import { JobDiff } from "./JobDiff.ts";

const edit = (over: Partial<TraceEditCard>): TraceEditCard => ({
  type: "edit",
  path: "src/api/ping.ts",
  hunks: [],
  added: 0,
  removed: 0,
  edits: 1,
  ...over,
});

describe("JobDiff (#Q5766)", () => {
  it("diffs an Edit's hunk, numbered from 1 on both sides", () => {
    const rows = JobDiff.hunkRows({
      old: "const a = 1;\nconst b = 2;\nconst c = 3;",
      new: "const a = 1;\nconst b = 20;\nconst c = 3;\nconst d = 4;",
    });
    expect(rows).toEqual([
      { type: "same", text: "const a = 1;", oldLine: 1, newLine: 1 },
      { type: "remove", text: "const b = 2;", oldLine: 2 },
      { type: "add", text: "const b = 20;", newLine: 2 },
      { type: "same", text: "const c = 3;", oldLine: 3, newLine: 3 },
      { type: "add", text: "const d = 4;", newLine: 4 },
    ]);
  });

  it("draws a Write as every line added, numbered from the file's first", () => {
    const rows = JobDiff.hunkRows({ old: "", new: "a\nb\nc\n" });
    expect(rows).toEqual([
      { type: "add", text: "a", newLine: 1 },
      { type: "add", text: "b", newLine: 2 },
      { type: "add", text: "c", newLine: 3 },
    ]);
  });

  it("folds several edits of one file into one card, a gap between hunks", () => {
    const file = JobDiff.file([
      edit({ hunks: [{ old: "x", new: "y" }], added: 1, removed: 1 }),
      edit({
        hunks: [
          { old: "a", new: "a\nb" },
          { old: "q", new: "" },
        ],
        edits: 2,
      }),
    ]);
    expect(file.edits).toBe(3);
    expect(file.rows.map((row) => row.type)).toEqual([
      "remove",
      "add",
      "gap",
      "same",
      "add",
      "gap",
      "remove",
    ]);
    expect(file.added).toBe(2);
    expect(file.removed).toBe(2);
    expect(file.truncated).toBe(false);
  });

  it("keeps the server's counts for a cut payload", () => {
    const file = JobDiff.file([
      edit({
        hunks: [],
        added: 140,
        removed: 3,
        truncated: true,
        created: true,
      }),
    ]);
    expect(file).toMatchObject({
      added: 140,
      removed: 3,
      truncated: true,
      created: true,
      rewritten: false,
      rows: [],
    });
  });

  it("labels a Write over an existing file rewritten", () => {
    expect(
      JobDiff.file([edit({ rewritten: true, hunks: [{ old: "", new: "a" }] })])
        .rewritten,
    ).toBe(true);
  });

  it("reads a bot card's unified patch, numbering rows from its hunk headers (#E249)", () => {
    const file = JobDiff.fromPatch(
      "src/a.ts",
      [
        "--- a/src/a.ts",
        "+++ b/src/a.ts",
        "@@ -10,2 +10,2 @@",
        " keep",
        "-old",
        "+new",
        "@@ -40 +40,2 @@",
        "--- a removed SQL comment",
        "+++ an added line",
        "+x",
      ].join("\n"),
    );
    expect(file.path).toBe("src/a.ts");
    expect(file.added).toBe(3);
    expect(file.removed).toBe(2);
    expect(file.rows).toEqual([
      { type: "same", text: "keep", oldLine: 10, newLine: 10 },
      { type: "remove", text: "old", oldLine: 11 },
      { type: "add", text: "new", newLine: 11 },
      { type: "gap", text: "" },
      { type: "remove", text: "-- a removed SQL comment", oldLine: 40 },
      { type: "add", text: "++ an added line", newLine: 40 },
      { type: "add", text: "x", newLine: 41 },
    ]);
  });
});
