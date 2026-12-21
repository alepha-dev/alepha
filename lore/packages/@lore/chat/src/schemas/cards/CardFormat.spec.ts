import { describe, it } from "vitest";

import { CardFormat } from "./CardFormat.ts";
import { type Card, cardSchema } from "./cardSchema.ts";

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
          { type: "table", columns: ["A"], rows: [["a", "b"]] },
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
});
