import { I18n } from "@lore/core/web";
import { render, screen, within } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { afterEach, describe, it } from "vitest";

import type { StoredCard } from "../../../../schemas/cards/storedCardSchema.ts";
import {
  BotUiRegistry,
  type CardBlockRendererProps,
} from "../../services/BotUiRegistry.ts";
import { ChatI18n } from "../../services/ChatI18n.ts";
import CardView from "./CardView.tsx";

/**
 * A card under a bot's answer (#E249, #Q5874): each display block drawn
 * natively, a view the app registered winning for its type, and a block
 * this version cannot draw read as text, never an error.
 */
describe("CardView", () => {
  let alepha: Alepha | undefined;

  afterEach(async () => {
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    card: StoredCard,
    blocks?: Record<string, (props: CardBlockRendererProps) => React.ReactNode>,
  ) => {
    alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ChatI18n);
    alepha.inject(BotUiRegistry).register(blocks ? { blocks } : {});
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    render(
      <AlephaContext.Provider value={alepha}>
        <CardView
          card={card}
          projectSlug="acme"
          renderMarkdown={(markdown) => (
            <div data-testid="markdown">{markdown}</div>
          )}
        />
      </AlephaContext.Provider>,
    );
    return screen.getByTestId("bot-answer-card");
  };

  it("draws text, stat, table, progress, code, ref and diff blocks", async ({
    expect,
  }) => {
    const card = await mount({
      v: 1,
      title: "Where things stand",
      blocks: [
        { type: "text", text: "Here is **the plan**." },
        {
          type: "stat",
          label: "Open quests",
          value: 12,
          unit: "quests",
          source: { tool: "quest_list" },
        },
        {
          type: "table",
          columns: ["Quest", "Points"],
          rows: [
            ["#Q12", 3],
            ["#Q7", 5],
          ],
          source: { unverified: "gh run list" },
        },
        { type: "progress", label: "Done", value: 3, max: 4 },
        { type: "code", language: "ts", code: "const a = 1;" },
        { type: "ref", kind: "quest", id: "12" },
        { type: "diff", path: "a.ts", patch: "-a\n+b" },
      ],
    });
    expect(within(card).getByRole("heading").textContent).toBe(
      "Where things stand",
    );
    expect(within(card).getByTestId("card-text").textContent).toBe(
      "Here is **the plan**.",
    );
    const stat = within(card).getByTestId("card-stat");
    expect(stat.textContent).toContain("Open quests");
    expect(stat.textContent).toContain("12quests");
    expect(within(stat).getByTestId("card-source").textContent).toBe(
      "from quest_list",
    );
    const table = within(card).getByTestId("card-table");
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((it) => it.textContent),
    ).toEqual(["Quest", "Points"]);
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(
      within(table).getByTestId("card-source-unverified").textContent,
    ).toBe("from gh run list, not verified by Lore");
    const progress = within(card).getByTestId("card-progress");
    expect(progress.textContent).toContain("3/4");
    expect(within(progress).getByRole("progressbar")).toBeDefined();
    expect(within(card).getByTestId("card-code").textContent).toBe(
      "```ts\nconst a = 1;\n```",
    );
    expect(within(card).getByTestId("card-ref").textContent).toBe("[[#Q12]]");
    expect(within(card).getByTestId("card-diff").textContent).toBe(
      "```diff\n# a.ts\n-a\n+b\n```",
    );
  });

  it("draws a block with the view the app registered for its type", async ({
    expect,
  }) => {
    const card = await mount(
      { v: 1, blocks: [{ type: "diff", path: "a.ts", patch: "+b" }] },
      {
        diff: (props) => (
          <p data-testid="registered-diff">
            {props.block.type === "diff" ? props.block.path : ""}
          </p>
        ),
      },
    );
    expect(within(card).getByTestId("registered-diff").textContent).toBe(
      "a.ts",
    );
    expect(within(card).queryByTestId("card-diff")).toBeNull();
  });

  it("reads an unknown block or a newer version as text, never an error", async ({
    expect,
  }) => {
    const card = await mount({
      v: 1,
      blocks: [
        { type: "text", text: "Still here" },
        { type: "hologram", beam: 3 },
      ],
    });
    expect(within(card).getByTestId("card-text").textContent).toBe(
      "Still here",
    );
    expect(within(card).getByTestId("card-unknown").textContent).toBe(
      "(a block this version cannot show)",
    );
    await alepha?.stop();
    alepha = undefined;
    document.body.innerHTML = "";
    const newer = await mount({
      v: 2,
      blocks: [{ type: "text", text: "From the future" }],
    });
    expect(within(newer).getAllByTestId("card-unknown")).toHaveLength(1);
  });

  it("draws a line, a bar and a pie chart, each with its source line (#Q5875)", async ({
    expect,
  }) => {
    const chart = (kind: "line" | "bar" | "pie", source: object) => ({
      type: "chart",
      kind,
      title: `A ${kind}`,
      labels: ["Mon", "Tue", "Wed"],
      series: [
        { name: "ok", values: [3, 4, 5] },
        { name: "failed", values: [1, 0, 2] },
      ],
      source,
    });
    const card = await mount({
      v: 1,
      blocks: [
        chart("line", { tool: "ci_run_list" }),
        chart("bar", { tool: "quest_list" }),
        chart("pie", { unverified: "gh run list" }),
      ],
    });
    const charts = await within(card).findAllByTestId("card-chart");
    expect(charts.map((it) => it.getAttribute("data-kind"))).toEqual([
      "line",
      "bar",
      "pie",
    ]);
    expect(within(charts[0]!).getByText("A line")).toBeDefined();
    expect(within(charts[0]!).getByTestId("card-source").textContent).toBe(
      "from ci_run_list",
    );
    expect(
      within(charts[2]!).getByTestId("card-source-unverified").textContent,
    ).toBe("from gh run list, not verified by Lore");
  });
});
