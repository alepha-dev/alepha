import type { TraceLoreCard } from "@lore/core/schemas";
import { describe, expect, it } from "vitest";

import { LoreWriting } from "./LoreWriting.ts";

const card = (over: Partial<TraceLoreCard> = {}): TraceLoreCard => ({
  type: "lore",
  tool: "quest_create",
  entity: "quest",
  title: "Title",
  objectives: ["One", "Two"],
  writing: { at: "fields", tail: "Some text", length: 9 },
  ...over,
});

describe("LoreWriting (#Q6591)", () => {
  it("writes the title, then the text, then the objectives", () => {
    const written = card();
    expect(LoreWriting.total(written)).toBe(5 + 9 + 7);
    expect(LoreWriting.cut(written, 0)).toEqual({
      title: "",
      text: "",
      objectives: [],
      at: "title",
    });
    expect(LoreWriting.cut(written, 3)).toMatchObject({
      title: "Tit",
      at: "title",
    });
    expect(LoreWriting.cut(written, 9)).toMatchObject({
      title: "Title",
      text: "Some",
      objectives: [],
      at: "text",
    });
    expect(LoreWriting.cut(written, 19)).toMatchObject({
      text: "Some text",
      objectives: ["One", "T"],
      at: "objectives",
    });
  });

  it("leaves the pen where the agent is once all is shown", () => {
    const at = (over: Partial<TraceLoreCard>) => {
      const written = card(over);
      return LoreWriting.cut(written, LoreWriting.total(written)).at;
    };
    expect(at({ writing: { at: "title" }, objectives: undefined })).toBe(
      "title",
    );
    expect(at({ objectives: undefined })).toBe("text");
    expect(at({})).toBe("objectives");
  });

  it("knows only the end of a long text", () => {
    const written = card({
      title: "",
      objectives: undefined,
      writing: { at: "text", tail: "the end", length: 1007 },
    });
    expect(LoreWriting.cut(written, 900).text).toBe("");
    expect(LoreWriting.cut(written, 1003).text).toBe("the");
    expect(LoreWriting.cut(written, 1007).text).toBe("the end");
  });

  it("shows markdown as its words", () => {
    const tail = "## Why\n\nIt is **slow** (see [[#Q12]]), in `Card.tsx`.";
    const written = card({
      title: "",
      objectives: undefined,
      writing: { at: "text", tail, length: tail.length },
    });
    expect(LoreWriting.cut(written, tail.length).text).toBe(
      "Why\nIt is slow (see #Q12), in Card.tsx.",
    );
  });
});
