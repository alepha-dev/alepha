import { describe, it } from "vitest";

import { ChatReplyQuote } from "./ChatReplyQuote.ts";

describe("ChatReplyQuote.line", () => {
  const cases: Array<[name: string, markdown: string, line: string]> = [
    ["joins lines", "one\n\ntwo", "one two"],
    ["drops headings, quotes and lists", "# A\n> b\n- [ ] c\n* d", "A b c d"],
    ["drops emphasis", "**a** _b_ *c* ~~d~~ `e`", "a b c d e"],
    [
      "keeps a link's words",
      "see [the plan](https://example.app)",
      "see the plan",
    ],
    ["keeps an image's name", "![shot](/api/files/1)", "shot"],
    [
      "keeps references and mentions",
      "@bob [[#Q12]] and #Q13",
      "@bob #Q12 and #Q13",
    ],
    [
      "keeps names with underscores",
      "run quest_list_all now",
      "run quest_list_all now",
    ],
    ["keeps a product of numbers", "2 * 3 * 4", "2 * 3 * 4"],
    ["opens a code block", "```ts\nconst a = 1;\n```", "const a = 1;"],
    ["is empty for no words", " \n ", ""],
  ];
  it.for(cases)("%s", ([, markdown, line], { expect }) => {
    expect(ChatReplyQuote.line(markdown)).toBe(line);
  });

  it("cuts a long message", ({ expect }) => {
    const line = ChatReplyQuote.line("word ".repeat(100));
    expect(line).toHaveLength(ChatReplyQuote.MAX);
    expect(line.endsWith("…")).toBe(true);
  });
});
