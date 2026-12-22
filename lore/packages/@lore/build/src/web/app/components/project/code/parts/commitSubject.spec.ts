import { describe, it } from "vitest";

import { codeHeat } from "./codeHeat.ts";
import { commitSubject } from "./commitSubject.ts";

describe("commitSubject", () => {
  it("reads the type, the scope and the text, without the references at the end", ({
    expect,
  }) => {
    expect(commitSubject("feat(web/code): one viewer (#Q12, #E3)")).toEqual({
      type: "feat",
      scope: "web/code",
      text: "one viewer",
    });
    expect(commitSubject("fix!: a crash (#Q12)")).toEqual({
      type: "fix",
      text: "a crash",
    });
  });

  it("leaves prose alone, and never answers an empty text", ({ expect }) => {
    expect(commitSubject("Note: read this first")).toEqual({
      text: "Note: read this first",
    });
    expect(commitSubject("constructor: x")).toEqual({ text: "constructor: x" });
    expect(commitSubject("keep (#Q1) in the middle")).toEqual({
      text: "keep (#Q1) in the middle",
    });
    expect(commitSubject("(#Q12)")).toEqual({ text: "(#Q12)" });
    expect(commitSubject("a list (see below)")).toEqual({
      text: "a list (see below)",
    });
  });
});

describe("codeHeat", () => {
  const now = 1_800_000_000_000;
  const ago = (days: number) => codeHeat(now / 1000 - days * 86_400, now);

  it("falls with age and stays between 0.1 and 1", ({ expect }) => {
    expect(ago(0)).toBe(1);
    expect(ago(-3)).toBe(1);
    expect(ago(1)).toBeGreaterThan(ago(7));
    expect(ago(7)).toBeGreaterThan(ago(60));
    expect(ago(4000)).toBe(0.1);
  });
});
