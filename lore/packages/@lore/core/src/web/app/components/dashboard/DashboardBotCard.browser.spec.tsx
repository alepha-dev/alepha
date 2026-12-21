import { cleanup, render, screen, within } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import { CoreDashboardMetrics } from "../../../../api/schemas/CoreDashboardMetrics.ts";
import type { DashboardCardResource } from "../../../../api/schemas/dashboardCardResourceSchema.ts";
import { DashboardMetricCatalog } from "../../../../api/schemas/DashboardMetricCatalog.ts";
import { CardBlockViewRegistry } from "../../registries/CardBlockViewRegistry.ts";
import { ElementReferenceRegistry } from "../../registries/ElementReferenceRegistry.ts";
import { I18n } from "../../services/I18n.ts";
import { ElementReferenceBatcher } from "../shared/element/ElementReferenceBatcher.ts";
import DashboardCatalogue from "./DashboardCatalogue.tsx";
import DashboardGrid from "./DashboardGrid.tsx";

const noop = () => {};

/**
 * The Bot card tile (#Q5928) as the board draws it: from its own filters,
 * with no value resolved.
 */
describe("Bot card tile", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const boot = async () => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(CoreDashboardMetrics);
    alepha.inject(CardBlockViewRegistry);
    alepha.inject(ElementReferenceBatcher);
    alepha.inject(ElementReferenceRegistry);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");
    return alepha;
  };

  const mount = async (
    filters: Record<string, unknown>,
    facts: Partial<DashboardCardResource> = {},
  ) => {
    const app = await boot();
    const catalog = app.inject(DashboardMetricCatalog);
    render(
      <AlephaContext.Provider value={app}>
        <DashboardGrid
          cards={[
            {
              id: 1,
              metric: "card",
              scope: { kind: "projects", projectIds: [1] },
              filters,
              size: 2,
              height: 2,
              position: 0,
              ...facts,
            } satisfies DashboardCardResource,
          ]}
          metrics={new Map(catalog.all().map((it) => [it.key, it]))}
          boardProjectId={1}
          onReorder={noop}
          onAdd={noop}
          onChangeScope={noop}
          onDuplicate={noop}
          onRemove={noop}
        />
      </AlephaContext.Provider>,
    );
    return screen.getByTestId("dashboard-card");
  };

  it("draws the blocks before any resolve, the card's title in the header once", async ({
    expect,
  }) => {
    const tile = await mount({
      card: {
        v: 1,
        title: "CI this week",
        blocks: [
          { type: "text", text: "Two **red** runs." },
          {
            type: "stat",
            label: "Median",
            value: 14,
            unit: "min",
            source: { unverified: "gh run list" },
          },
          { type: "progress", label: "Green", value: 8, max: 10 },
          { type: "code", language: "ts", code: "const a = 1;" },
        ],
      },
    });
    expect(within(tile).getAllByText("CI this week")).toHaveLength(1);
    expect(within(tile).queryByText("Bot card")).toBeNull();
    expect(within(tile).getByText("red").tagName).toBe("STRONG");
    expect(within(tile).getByTestId("card-stat").textContent).toContain("14");
    expect(within(tile).getByTestId("card-progress")).toBeTruthy();
    expect(within(tile).getByTestId("card-code")).toBeTruthy();
    const body = within(tile).getByTestId("tile-card");
    expect(body.className).toContain("overflow-y-auto");
    expect(within(tile).queryByTestId("tile-loading")).toBeNull();
  });

  it("reads Bot card without a title, and an unknown block as unknown beside the rest", async ({
    expect,
  }) => {
    const tile = await mount({
      card: {
        v: 1,
        blocks: [{ type: "hologram" }, { type: "text", text: "Still here" }],
      },
    });
    expect(within(tile).getByText("Bot card")).toBeTruthy();
    expect(within(tile).getByTestId("card-unknown")).toBeTruthy();
    expect(within(tile).getByText("Still here")).toBeTruthy();
  });

  it("says its age and that Lore did not verify it, a text-only or progress-only card included (#Q5929)", async ({
    expect,
  }) => {
    const contentAt = new Date(
      new Date().getTime() - 3 * 86_400_000,
    ).toISOString();
    for (const block of [
      { type: "text", text: "12 open" },
      { type: "progress", label: "Done", value: 3, max: 4 },
    ]) {
      const tile = await mount(
        { card: { v: 1, blocks: [block] } },
        { contentAt, verified: false },
      );
      const age = within(tile).getByTestId("tile-card-age");
      expect(age.textContent).toContain("Updated 3 days ago");
      expect(age.textContent).toContain("Not verified by Lore");
      cleanup();
      await alepha?.stop();
    }
  });

  it("marks a tool source as not verified, unless Lore copied the card itself (#Q5929)", async ({
    expect,
  }) => {
    const card = {
      v: 1,
      blocks: [
        {
          type: "stat",
          label: "Open",
          value: 12,
          source: { tool: "quest_list" },
        },
        {
          type: "table",
          columns: ["A"],
          rows: [["1"]],
          source: { tool: "quest_list" },
        },
      ],
    };
    const written = await mount({ card }, { verified: false });
    expect(within(written).queryByTestId("card-source")).toBeNull();
    expect(
      within(written)
        .getAllByTestId("card-source-unverified")
        .map((it) => it.textContent),
    ).toEqual([
      "from quest_list, not verified by Lore",
      "from quest_list, not verified by Lore",
    ]);
    cleanup();
    await alepha?.stop();

    const pinned = await mount({ card }, { verified: true });
    expect(
      within(pinned)
        .getAllByTestId("card-source")
        .map((it) => it.textContent),
    ).toEqual(["from quest_list", "from quest_list"]);
    expect(within(pinned).queryByTestId("tile-card-unverified")).toBeNull();
  });

  it("is not offered in the Add card panel", async ({ expect }) => {
    const app = await boot();
    render(
      <AlephaContext.Provider value={app}>
        <DashboardCatalogue
          open
          board="project"
          boardProjectId={1}
          cards={[]}
          projects={[]}
          apps={[]}
          onClose={noop}
          onAdd={noop}
          onUpdate={noop}
        />
      </AlephaContext.Provider>,
    );
    expect(await screen.findByText("Note")).toBeTruthy();
    expect(screen.queryByText("Bot card")).toBeNull();
  });
});
