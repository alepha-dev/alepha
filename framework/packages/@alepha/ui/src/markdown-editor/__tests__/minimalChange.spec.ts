import { describe, it } from "vitest";

import { minimalChange } from "../minimalChange.ts";

const apply = (from: string, to: string): string => {
  const change = minimalChange(from, to);
  return from.slice(0, change.from) + change.insert + from.slice(change.to);
};

describe("minimalChange", () => {
  it("replaces only what differs", ({ expect }) => {
    expect(minimalChange("one two three", "one 2 three")).toEqual({
      from: 4,
      to: 7,
      insert: "2",
    });
  });

  it("turns the first text into the second, whatever they share", ({
    expect,
  }) => {
    const texts = ["", "a", "aa", "aaa", "aba", "abba", "one\ntwo", "one\n"];
    for (const from of texts) {
      for (const to of texts) {
        expect(apply(from, to)).toBe(to);
      }
    }
  });
});
