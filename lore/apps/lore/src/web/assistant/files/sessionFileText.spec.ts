import { describe, expect, it } from "vitest";

import {
  applyEdits,
  editHunks,
  revertEdits,
  textHunks,
} from "./sessionFileText.ts";

const numbered = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`);

describe("sessionFileText (#Q6154)", () => {
  it("makes a bot's edits over the file it started from", () => {
    expect(
      applyEdits("a\nb\nc\n", [
        { old: "b\n", new: "b\nb2\n" },
        { old: "c", new: "d" },
      ]),
    ).toEqual({ text: "a\nb\nb2\nd\n", made: 2 });
  });

  it("leaves alone the ones the repository has already", () => {
    const edits = [
      { old: "b\n", new: "b\nb2\n" },
      { old: "x\n", new: "" },
    ];
    expect(applyEdits("a\nb\nb2\n", edits)).toEqual({
      text: "a\nb\nb2\n",
      made: 0,
    });
    expect(applyEdits("a\nb\nb2\nx\n", edits)).toEqual({
      text: "a\nb\nb2\n",
      made: 1,
    });
  });

  it("gives up on an edit whose text is nowhere, and on a file it cannot read", () => {
    expect(applyEdits("a\n", [{ old: "z", new: "y" }])).toBeUndefined();
    expect(applyEdits(undefined, [{ old: "z", new: "y" }])).toBeUndefined();
    expect(
      applyEdits(undefined, [{ old: "", new: "a\n", write: "created" }]),
    ).toEqual({ text: "a\n", made: 1 });
  });

  it("undoes them, unless nothing is left of what was there", () => {
    expect(revertEdits("a\nd\n", [{ old: "c", new: "d" }])).toBe("a\nc\n");
    expect(
      revertEdits("a\n", [{ old: "", new: "a\n", write: "created" }]),
    ).toBe("");
    expect(
      revertEdits("a\n", [{ old: "", new: "a\n", write: "rewritten" }]),
    ).toBeUndefined();
    expect(revertEdits("a\n", [{ old: "b\n", new: "" }])).toBeUndefined();
  });

  it("numbers the hunks as the file does, and joins two that touch", () => {
    const before = numbered(1, 40);
    const after = [...before];
    after[9] = "ten";
    after[13] = "fourteen";
    after.splice(29, 0, "new");
    const hunks = textHunks("a.ts", before.join("\n"), after.join("\n"));
    expect(
      hunks.map(({ oldStart, oldLines, newStart, newLines }) => [
        oldStart,
        oldLines,
        newStart,
        newLines,
      ]),
    ).toEqual([
      [7, 11, 7, 11],
      [27, 6, 27, 7],
    ]);
    expect(hunks[1]!.lines.filter((it) => it.kind !== "context")).toEqual([
      { kind: "add", text: "new", newLine: 30, anchor: "a.ts:new:30" },
    ]);
  });

  it("shows the edits alone when the file is not known, with no line number", () => {
    const hunks = editHunks("a.ts", [
      { old: "a", new: "b" },
      { old: "c", new: "c\nd" },
    ]);
    expect(hunks).toHaveLength(2);
    expect(hunks[0]!.lines.map((it) => [it.kind, it.text])).toEqual([
      ["del", "a"],
      ["add", "b"],
    ]);
    expect(hunks.flatMap((it) => it.lines).some((it) => it.newLine)).toBe(
      false,
    );
  });
});
