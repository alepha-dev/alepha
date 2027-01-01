import { describe, it } from "vitest";

import { CardFormat } from "./CardFormat.ts";
import { type Card, cardSchema } from "./cardSchema.ts";
import { cardSentSchema } from "./cardSentSchema.ts";

const card = (blocks: Card["blocks"], title?: string): Card => ({
  v: 1,
  ...(title ? { title } : {}),
  blocks,
});

describe("the card format (#E249)", () => {
  it("parses every block of the catalog", ({ expect }) => {
    const parsed = cardSchema.safeParse({
      v: 1,
      title: "Proposal",
      blocks: [
        { type: "text", text: "Here is **the plan**." },
        {
          type: "stat",
          label: "Open quests",
          value: 12,
          source: { tool: "quest_list" },
        },
        {
          type: "table",
          columns: ["Quest", "Status"],
          rows: [["#Q12", "todo"]],
          source: { unverified: "gh run list" },
        },
        {
          type: "chart",
          kind: "bar",
          labels: ["Mon", "Tue"],
          series: [{ name: "Runs", values: [3, 4] }],
          source: { tool: "ci_run_list" },
        },
        { type: "progress", label: "Done", value: 3, max: 7 },
        { type: "ref", kind: "quest", id: "12" },
        { type: "diff", path: "a.ts", patch: "-a\n+b\n" },
        { type: "code", language: "ts", code: "  const a = 1;" },
        {
          type: "actions",
          buttons: [{ label: "Create it", posts: "Create the epic" }],
        },
      ],
    });
    expect(parsed.success).toBe(true);
    for (const input of [
      {
        type: "choice",
        label: "Which?",
        options: [{ label: "A" }, { label: "B" }],
      },
      { type: "field", name: "title", label: "Title" },
      {
        type: "form",
        fields: [
          { name: "title", label: "Title" },
          { name: "size", label: "Size", input: "number" },
        ],
      },
    ]) {
      expect(cardSchema.safeParse({ v: 1, blocks: [input] }).success).toBe(
        true,
      );
    }
  });

  it("refuses a block outside the catalog, HTML or a nested form", ({
    expect,
  }) => {
    for (const block of [
      { type: "html", html: "<script>alert(1)</script>" },
      { type: "button", label: "Go" },
      {
        type: "form",
        fields: [{ type: "form", fields: [] }],
      },
    ]) {
      expect(cardSchema.safeParse({ v: 1, blocks: [block] }).success).toBe(
        false,
      );
    }
    expect(
      cardSchema.safeParse({ v: 2, blocks: [{ type: "text", text: "x" }] })
        .success,
    ).toBe(false);
  });

  it("refuses a stat, table or chart with no source (#Q5875)", ({ expect }) => {
    for (const block of [
      { type: "stat", label: "Open", value: 3 },
      { type: "table", columns: ["A"], rows: [["a"]] },
      {
        type: "chart",
        kind: "pie",
        labels: ["a"],
        series: [{ name: "s", values: [1] }],
      },
    ]) {
      expect(cardSchema.safeParse({ v: 1, blocks: [block] }).success).toBe(
        false,
      );
      expect(
        cardSchema.safeParse({
          v: 1,
          blocks: [{ ...block, source: { unverified: "gh run list" } }],
        }).success,
      ).toBe(true);
    }
  });

  it("refuses more than 20 blocks, 10 fields, 6 series", ({ expect }) => {
    const text = { type: "text" as const, text: "x" };
    expect(
      cardSchema.safeParse({
        v: 1,
        blocks: Array.from({ length: 21 }, () => text),
      }).success,
    ).toBe(false);
    expect(
      cardSchema.safeParse({
        v: 1,
        blocks: [
          {
            type: "form",
            fields: Array.from({ length: 11 }, (_, i) => ({
              name: `f${i}`,
              label: `F${i}`,
            })),
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      cardSchema.safeParse({
        v: 1,
        blocks: [
          {
            type: "chart",
            kind: "line",
            labels: ["a"],
            series: Array.from({ length: 7 }, (_, i) => ({
              name: `s${i}`,
              values: [1],
            })),
            source: { unverified: "x" },
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("caps an answer at 4 cards, one of them with input, and one input block a card", ({
    expect,
  }) => {
    const text = card([{ type: "text", text: "x" }]);
    const ask = card([
      { type: "actions", buttons: [{ label: "Yes", posts: "yes" }] },
    ]);
    expect(CardFormat.refusalOf(text, [])).toBeUndefined();
    expect(
      CardFormat.refusalOf(text, [
        CardFormat.toStored(text),
        CardFormat.toStored(text),
        CardFormat.toStored(text),
        CardFormat.toStored(text),
      ]),
    ).toContain("at most 4 cards");
    expect(CardFormat.refusalOf(ask, [CardFormat.toStored(ask)])).toContain(
      "at most one card with input",
    );
    expect(
      CardFormat.refusalOf(
        card([
          { type: "actions", buttons: [{ label: "Yes", posts: "yes" }] },
          { type: "field", name: "why", label: "Why?" },
        ]),
      ),
    ).toContain("at most one input block");
  });

  it("caps a card at 16 KB and an answer's cards at 48 KB, naming the rule", ({
    expect,
  }) => {
    const big = card(
      Array.from({ length: 5 }, () => ({
        type: "text" as const,
        text: "x".repeat(3900),
      })),
    );
    expect(CardFormat.refusalOf(big)).toContain("16384");
    const medium = card(
      Array.from({ length: 4 }, () => ({
        type: "text" as const,
        text: "x".repeat(3900),
      })),
    );
    const stored = CardFormat.toStored(medium);
    expect(CardFormat.refusalOf(medium, [stored, stored, stored])).toContain(
      "49152",
    );
  });

  it("names the path of a block that breaks its own rule", ({ expect }) => {
    expect(
      CardFormat.refusalOf(
        card([
          { type: "text", text: "x" },
          {
            type: "table",
            columns: ["A"],
            rows: [["a", "b"]],
            source: { unverified: "a list" },
          },
        ]),
      ),
    ).toMatch(/^blocks\[1\]\.rows\[0\]/);
    expect(
      CardFormat.refusalOf(card([{ type: "ref", kind: "quest", id: "Q12" }])),
    ).toContain("digits only");
    expect(
      CardFormat.refusalOf(
        card([
          {
            type: "form",
            fields: [
              { name: "a", label: "A" },
              { name: "a", label: "B" },
            ],
          },
        ]),
      ),
    ).toContain("names two fields");
  });

  it("narrows a stored card, keeping an unknown block or version as unknown", ({
    expect,
  }) => {
    const narrow = CardFormat.narrow({
      v: 1,
      blocks: [
        { type: "text", text: "hello" },
        { type: "hologram", beam: 3 },
        { nothing: true },
      ],
    });
    expect(narrow.blocks).toEqual([
      { type: "text", text: "hello" },
      { type: "unknown", was: "hologram" },
      { type: "unknown" },
    ]);
    const newer = CardFormat.narrow({
      v: 2,
      blocks: [{ type: "text", text: "hello" }],
    });
    expect(newer.blocks).toEqual([{ type: "unknown", was: "text" }]);
  });

  it("checks an answer against its block, and says what it posts (#Q5872)", ({
    expect,
  }) => {
    const actions = {
      type: "actions" as const,
      buttons: [
        { label: "Create", posts: "Create the epic" },
        { label: "Not now", posts: "Not now" },
      ],
    };
    expect(CardFormat.checkAnswer(actions, { posts: "Not now" })).toEqual({
      value: { posts: "Not now" },
      posted: "Not now",
    });
    expect(CardFormat.checkAnswer(actions, { posts: "Delete" })).toBeTypeOf(
      "string",
    );
    const choice = {
      type: "choice" as const,
      label: "Which?",
      options: [{ label: "a" }, { label: "b" }, { label: "c" }],
    };
    expect(CardFormat.checkAnswer(choice, { choice: ["a", "b"] })).toBe(
      "Pick one option only.",
    );
    expect(
      CardFormat.checkAnswer(
        { ...choice, multiple: true },
        { choice: ["c", "a"] },
      ),
    ).toEqual({ value: { choice: ["a", "c"] }, posted: "a, c" });
    expect(CardFormat.checkAnswer(choice, { choice: ["z"] })).toBeTypeOf(
      "string",
    );
    expect(
      CardFormat.checkAnswer(
        { type: "field", name: "why", label: "Why?", required: true },
        { values: { why: "  " } },
      ),
    ).toBe("Why? is required.");
  });

  it("matches a typed reply to a button or an option by number or text (#Q5872)", ({
    expect,
  }) => {
    const actions = {
      type: "actions" as const,
      buttons: [
        { label: "Create", posts: "Create the epic" },
        { label: "Not now", posts: "Not now" },
      ],
    };
    expect(CardFormat.typedAnswer(actions, "2")).toEqual({ posts: "Not now" });
    expect(CardFormat.typedAnswer(actions, " create THE epic ")).toEqual({
      posts: "Create the epic",
    });
    expect(CardFormat.typedAnswer(actions, "create")).toEqual({
      posts: "Create the epic",
    });
    expect(CardFormat.typedAnswer(actions, "9")).toEqual({ text: "9" });
    expect(CardFormat.typedAnswer(actions, "maybe later")).toEqual({
      text: "maybe later",
    });
    expect(
      CardFormat.typedAnswer(
        {
          type: "choice",
          label: "Which?",
          options: [{ label: "0.40" }, { label: "0.41" }],
        },
        "0.41",
      ),
    ).toEqual({ choice: ["0.41"] });
  });

  it("names the option it recommends by its label, and refuses one that is no option (#Q6838)", ({
    expect,
  }) => {
    const choice = {
      type: "choice" as const,
      label: "Which one?",
      options: [{ label: "Alpha", description: "First" }, { label: "Beta" }],
    };
    expect(CardFormat.recommendedIndex(choice)).toBeUndefined();
    expect(
      CardFormat.recommendedIndex({ ...choice, recommended: "Beta" }),
    ).toBe(1);
    expect(
      CardFormat.refusalOf(card([{ ...choice, recommended: "Beta" }], "Which")),
    ).toBeUndefined();
    expect(
      CardFormat.refusalOf(
        card([{ ...choice, recommended: "Gamma" }], "Which"),
      ),
    ).toContain('.recommended: "Gamma"');
    expect(
      CardFormat.refusalOf(
        card(
          [
            {
              type: "actions",
              recommended: "Maybe",
              buttons: [{ label: "Yes", posts: "yes" }],
            },
          ],
          "Go on?",
        ),
      ),
    ).toContain("buttons (Yes)");
  });

  it("matches a typed letter where the card shows letters, a label first (#Q6838)", ({
    expect,
  }) => {
    const options = [
      { label: "Alpha", description: "First" },
      { label: "Beta" },
    ];
    const choice = { type: "choice" as const, label: "Which one?", options };
    expect(CardFormat.typedAnswer(choice, "b")).toEqual({ choice: ["Beta"] });
    expect(CardFormat.typedAnswer(choice, "C")).toEqual({ text: "C" });
    // No letters on short buttons, nor beside checkboxes.
    expect(
      CardFormat.typedAnswer(
        { ...choice, options: [{ label: "Alpha" }, { label: "Beta" }] },
        "b",
      ),
    ).toEqual({ text: "b" });
    expect(CardFormat.typedAnswer({ ...choice, multiple: true }, "b")).toEqual({
      text: "b",
    });
    // An option called "B" is the one meant, not the second.
    expect(
      CardFormat.typedAnswer(
        {
          ...choice,
          options: [{ label: "B", description: "x" }, { label: "A" }],
        },
        "b",
      ),
    ).toEqual({ choice: ["B"] });
  });

  it("takes a mockup from card_show only, and keeps a reference to its page (#Q5989)", ({
    expect,
  }) => {
    const sent = {
      v: 1,
      blocks: [
        { type: "design", title: "Cart", html: "<p>cart</p>", height: 320 },
        { type: "text", text: "Or this one:" },
        { type: "design", title: "Cart, wide", html: "<p>b</p>", height: 200 },
      ],
    };
    expect(cardSchema.safeParse(sent).success).toBe(false);
    const parsed = cardSentSchema.parse(sent);
    expect(CardFormat.designRefusal(parsed)).toBeUndefined();

    const first = crypto.randomUUID();
    const second = crypto.randomUUID();
    const stored = CardFormat.toStored(
      CardFormat.withFiles(parsed, [first, second]),
    );
    expect(stored.blocks).toEqual([
      { type: "design", title: "Cart", height: 320, file: first },
      { type: "text", text: "Or this one:" },
      { type: "design", title: "Cart, wide", height: 200, file: second },
    ]);
    expect(CardFormat.designFiles([stored])).toEqual([first, second]);
    expect(CardFormat.narrow(stored).blocks.map((it) => it.type)).toEqual([
      "design",
      "text",
      "design",
    ]);
  });

  it("refuses mockups over their own cap, naming it, whatever the card's other blocks weigh (#Q5989)", ({
    expect,
  }) => {
    const half = "é".repeat(CardFormat.MAX_DESIGN_BYTES / 4);
    const design = (html: string) => ({
      type: "design" as const,
      title: "Cart",
      html,
      height: 320,
    });
    const at = cardSentSchema.parse({
      v: 1,
      blocks: [design(half), design(half)],
    });
    expect(CardFormat.designRefusal(at)).toBeUndefined();
    const over = cardSentSchema.parse({
      v: 1,
      blocks: [design(half), design(`${half}x`)],
    });
    expect(CardFormat.designRefusal(over)).toContain("204800 bytes at most");
  });
});
