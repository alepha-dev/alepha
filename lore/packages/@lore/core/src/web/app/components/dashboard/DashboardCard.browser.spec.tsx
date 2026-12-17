import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { DashboardCardResource } from "../../../../api/schemas/dashboardCardResourceSchema.ts";
import { I18n } from "../../services/I18n.ts";
import DashboardCard from "./DashboardCard.tsx";

const card = {
  id: 1,
  metric: "activeQuests",
  scope: { kind: "all" },
  filters: {},
  size: 1,
  position: 0,
} as unknown as DashboardCardResource;

const noop = () => {};

/**
 * The card's edge, which is a Control field's (feedback #P2179).
 *
 * The colours themselves are proven in a browser - that the card and a field
 * resolve to the same two sRGB values in light and in dark - because jsdom
 * computes no styles. What this pins is the part a browser check cannot see
 * by hovering: which rule a card in each state carries, and that the drag-over
 * ring is never fought by the hover edge.
 */
describe("DashboardCard", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (over: boolean) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <DashboardCard
          card={card}
          labelKey="dashboard.metric.activeQuests"
          icon="list-todo"
          canEdit={false}
          armed={false}
          dragging={false}
          over={over}
          onArm={noop}
          onDisarm={noop}
          onDragStart={noop}
          onDragOver={noop}
          onDrop={noop}
          onDragEnd={noop}
          onChangeScope={noop}
          onDuplicate={noop}
          onRemove={noop}
        />
      </AlephaContext.Provider>,
    );
    return screen.getByTestId("dashboard-card").className;
  };

  it("rests on --border and hovers to --border-hover, like every other edge", async ({
    expect,
  }) => {
    const classes = await mount(false);

    expect(classes).toContain("shadow-[inset_0_0_0_1px_var(--border)]");
    expect(classes).toContain(
      "hover:shadow-[inset_0_0_0_1px_var(--border-hover)]",
    );
    // ⚠️ This used to assert the opposite: `--input` at rest, and NOT
    // `--border`, on the reading that a field's edge and a rule were two
    // different colours. They are one now - `--input` is the field FILL and
    // nothing else - so an edge drawn from it is the bug.
    expect(classes).not.toContain("var(--input)");
  });

  it("lets the drag-over ring win: no hover edge while a card is dragged over", async ({
    expect,
  }) => {
    const classes = await mount(true);

    expect(classes).toContain("shadow-[inset_0_0_0_2px_var(--primary)]");
    expect(classes).not.toContain("hover:shadow");
  });

  it("keeps See all pinned below a scrolling list tile (#Q5511)", async ({
    expect,
  }) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <DashboardCard
          card={{ ...card, metric: "runningJobs" }}
          presentation="list"
          value={{
            cardId: 1,
            ok: true,
            detail: {},
            scopeNames: [],
            link: {
              route: "projectSettingsPromptJobs",
              params: { projectSlug: "acme" },
            },
            rows: Array.from({ length: 8 }, (_, index) => ({
              id: `job-${index + 1}`,
              title: `Job ${index + 1}`,
              link: {
                route: "projectJob",
                params: { projectSlug: "acme", jobId: `job-${index + 1}` },
              },
            })),
          }}
          labelKey="dashboard.metric.runningJobs"
          icon="activity"
          canEdit={false}
          armed={false}
          dragging={false}
          over={false}
          onArm={noop}
          onDisarm={noop}
          onDragStart={noop}
          onDragOver={noop}
          onDrop={noop}
          onDragEnd={noop}
          onChangeScope={noop}
          onDuplicate={noop}
          onRemove={noop}
        />
      </AlephaContext.Provider>,
    );

    const list = screen.getByTestId("tile-rows");
    const seeAll = screen.getByTestId("dashboard-card-open");
    expect(list.className).toContain("overflow-y-auto");
    expect(list.className).toContain("min-h-0");
    expect(list.className).toContain("flex-1");
    expect(seeAll.className).toContain("shrink-0");
    expect(list.contains(seeAll)).toBe(false);
    expect(seeAll.parentElement?.children).toHaveLength(2);
  });

  it("does not wrap a scrollable status tile body inside a button when it has a card link (#Q5511)", async ({
    expect,
  }) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <DashboardCard
          card={{ ...card, metric: "boardColumns" }}
          presentation="status"
          value={{
            cardId: 1,
            ok: true,
            detail: {},
            scopeNames: [],
            link: {
              route: "projectQuests",
              params: { projectSlug: "acme" },
            },
            rows: [
              { id: "todo", title: "To do", state: "ok" },
              { id: "in_progress", title: "In progress", state: "ok" },
            ],
          }}
          labelKey="dashboard.metric.boardColumns"
          icon="layout-grid"
          canEdit={false}
          armed={false}
          dragging={false}
          over={false}
          onArm={noop}
          onDisarm={noop}
          onDragStart={noop}
          onDragOver={noop}
          onDrop={noop}
          onDragEnd={noop}
          onChangeScope={noop}
          onDuplicate={noop}
          onRemove={noop}
        />
      </AlephaContext.Provider>,
    );

    const status = screen.getByTestId("tile-status");
    const seeAll = screen.getByTestId("dashboard-card-open");
    expect(status.closest("button")).toBeNull();
    expect(seeAll.contains(status)).toBe(false);
  });

  it("portals the sparkline hover tooltip outside the card's overflow-hidden body (#Q5522)", async ({
    expect,
  }) => {
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    render(
      <AlephaContext.Provider value={alepha}>
        <DashboardCard
          card={{ ...card, metric: "hostMemory" }}
          presentation="chart"
          chartStyle="area"
          value={{
            cardId: 1,
            ok: true,
            detail: {},
            scopeNames: [],
            link: {
              route: "projectSettingsMachines",
              params: { projectSlug: "acme" },
            },
            series: [
              { at: "2026-12-16", value: 42 },
              { at: "2026-12-17", value: 50.8 },
              { at: "2026-12-18", value: 47 },
            ],
          }}
          labelKey="dashboard.metric.activeQuests"
          icon="activity"
          canEdit={false}
          armed={false}
          dragging={false}
          over={false}
          onArm={noop}
          onDisarm={noop}
          onDragStart={noop}
          onDragOver={noop}
          onDrop={noop}
          onDragEnd={noop}
          onChangeScope={noop}
          onDuplicate={noop}
          onRemove={noop}
        />
      </AlephaContext.Provider>,
    );

    const cardEl = screen.getByTestId("dashboard-card");
    const openBtn = screen.getByTestId("dashboard-card-open");
    const graph = screen.getByTestId("dashboard-sparkline");
    graph.getBoundingClientRect = () =>
      ({
        left: 24,
        top: 160,
        width: 200,
        height: 80,
        bottom: 240,
      }) as DOMRect;

    fireEvent.mouseMove(graph, { clientX: 124 });
    const tooltip = screen.getByTestId("dashboard-sparkline-tooltip");
    expect(tooltip.parentElement).toBe(document.body);
    expect(cardEl.contains(tooltip)).toBe(false);
    expect(openBtn.contains(tooltip)).toBe(false);
    expect(tooltip.textContent).toContain("50.8");
  });
});
