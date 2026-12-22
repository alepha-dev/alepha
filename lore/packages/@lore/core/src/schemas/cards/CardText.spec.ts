import { describe, it } from "vitest";

import { CardText } from "./CardText.ts";

describe("CardText (#E249, #Q5876)", () => {
  it("prints every display block as plain text", ({ expect }) => {
    expect(CardText.block({ type: "text", text: "Hello **you**" })).toBe(
      "Hello **you**",
    );
    expect(
      CardText.block({
        type: "stat",
        label: "Open quests",
        value: 12,
        unit: "quests",
        source: { tool: "quest_list" },
      }),
    ).toBe("Open quests: 12 quests\n(from quest_list)");
    expect(
      CardText.block({
        type: "table",
        columns: ["Quest", "Status"],
        rows: [
          ["#Q12", "todo"],
          ["#Q7", "in_progress"],
        ],
        source: { unverified: "gh run list" },
      }),
    ).toBe(
      [
        "Quest | Status",
        "------|------------",
        "#Q12  | todo",
        "#Q7   | in_progress",
        "(from gh run list, not verified by Lore)",
      ].join("\n"),
    );
    expect(
      CardText.block({
        type: "chart",
        kind: "bar",
        title: "Runs",
        labels: ["Mon", "Tue"],
        series: [
          { name: "ok", values: [3, 4] },
          { name: "failed", values: [1] },
        ],
        source: { tool: "ci_run_list" },
      }),
    ).toBe(
      [
        "Chart (bar): Runs",
        "    | ok | failed",
        "----|----|-------",
        "Mon | 3  | 1",
        "Tue | 4  |",
        "(from ci_run_list)",
      ].join("\n"),
    );
    expect(
      CardText.block({ type: "progress", label: "Done", value: 3, max: 4 }),
    ).toBe("Done: 3/4 (75%)");
    expect(CardText.block({ type: "ref", kind: "quest", id: "12" })).toBe(
      "#Q12",
    );
    expect(CardText.block({ type: "ref", kind: "epic", id: "3" })).toBe("#E3");
    expect(CardText.block({ type: "ref", kind: "folio", id: "7" })).toBe("#F7");
    expect(
      CardText.block({
        type: "ref",
        kind: "job",
        id: "0193a1c2-0000-7000-8000-000000000000",
      }),
    ).toBe("job 0193a1c2-0000-7000-8000-000000000000");
    expect(
      CardText.block({ type: "diff", path: "a.ts", patch: "-a\n+b\n" }),
    ).toBe("```diff\n# a.ts\n-a\n+b\n```");
    expect(
      CardText.block({ type: "code", language: "ts", code: "const a = 1;" }),
    ).toBe("```ts\nconst a = 1;\n```");
    // A fence inside the code never closes the block early.
    expect(
      CardText.block({ type: "code", language: "md", code: "```\n# x\n```" }),
    ).toBe("````md\n```\n# x\n```\n````");
  });

  it("prints buttons and choices as numbered lists of what each would post", ({
    expect,
  }) => {
    expect(
      CardText.block({
        type: "actions",
        buttons: [
          { label: "Create", posts: "Create the epic" },
          { label: "Not now", posts: "Not now" },
        ],
      }),
    ).toBe("1. Create the epic\n2. Not now");
    expect(
      CardText.block({
        type: "choice",
        label: "Which release?",
        options: [{ label: "0.40" }, { label: "0.41" }],
      }),
    ).toBe("Which release?\n1. 0.40\n2. 0.41");
    expect(
      CardText.block({ type: "field", name: "title", label: "Title" }),
    ).toBe("Title: (your answer)");
    expect(
      CardText.block({
        type: "form",
        fields: [
          { name: "title", label: "Title", required: true },
          { name: "size", label: "Size" },
        ],
      }),
    ).toBe("Fill in:\n- Title (required)\n- Size");
  });

  it("reads an unknown block as such, and an answered card with its answer", ({
    expect,
  }) => {
    expect(CardText.of({ v: 1, blocks: [{ type: "hologram" }] })).toBe(
      CardText.UNKNOWN,
    );
    expect(
      CardText.of({
        v: 1,
        title: "Proposal",
        blocks: [
          { type: "actions", buttons: [{ label: "Yes", posts: "Create it" }] },
        ],
        answer: {
          at: "2026-12-21T10:00:00.000Z",
          by: "0193a1c2-0000-7000-8000-000000000000",
          byName: "Ada",
          value: { posts: "Create it" },
        },
      }),
    ).toBe("[Proposal]\n\n1. Create it\n\nAnswered by Ada: Create it");
    expect(CardText.answer({ values: { title: "A", size: 3 } })).toBe(
      "title: A; size: 3",
    );
    expect(
      CardText.answer(
        { values: { title: "A" } },
        {
          type: "form",
          fields: [{ name: "title", label: "Title" }],
        },
      ),
    ).toBe("Title: A");
    expect(CardText.answer({ choice: ["a", "b"] })).toBe("a, b");
    expect(CardText.answer({ text: "maybe later" })).toBe("maybe later");
    expect(CardText.all(undefined)).toBe("");
  });

  it("reads a mockup as its title and where its page is, never its markup (#Q5989)", ({
    expect,
  }) => {
    const file = crypto.randomUUID();
    expect(
      CardText.of({
        v: 1,
        blocks: [{ type: "design", title: "Cart", height: 320, file }],
      }),
    ).toBe(`Mockup "Cart": /api/files/${file}`);
  });
});
