import { describe, it } from "vitest";

import { closeStreamedMarkdown } from "../closeStreamedMarkdown.ts";

describe("closeStreamedMarkdown", () => {
  it.for([
    ["plain text", "plain text"],
    ["a **bold wor", "a **bold wor**"],
    ["a **bold** and", "a **bold** and"],
    ["a **", "a "],
    ["run `yarn v", "run `yarn v`"],
    ["run `", "run "],
    ["`a ** b` then", "`a ** b` then"],
    ["see [the gui", "see "],
    ["see [the guide](/do", "see "],
    ["see [the guide](/docs) and", "see [the guide](/docs) and"],
    ["see [[#Q12", "see "],
    ["**see [the gui", "**see**"],
    ["- [x] done", "- [x] done"],
    ["**open above\n\nnext", "**open above\n\nnext"],
    ["```ts\nconst a = `b", "```ts\nconst a = `b"],
    ["```ts\nx\n```\n**bo", "```ts\nx\n```\n**bo**"],
  ])("draws %j as %j", ([cut, drawn], { expect }) => {
    expect(closeStreamedMarkdown(cut)).toBe(drawn);
  });
});
