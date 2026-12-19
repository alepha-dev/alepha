import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter, ReactRouter } from "alepha/react/router";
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

  describe("drag-to-resize (#Q5640)", () => {
    const mountEditable = async (options?: {
      card?: Partial<DashboardCardResource>;
      canEdit?: boolean;
      armed?: boolean;
      busy?: boolean;
      withLink?: boolean;
      gridWidth?: number;
      onResize?: (size: { size: number; height: number }) => void;
      onDisarm?: () => void;
    }) => {
      alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
      alepha.inject(I18n);
      await alepha.start();
      await alepha.inject(I18nProvider).setLang("en");

      const tileCard = {
        ...card,
        ...options?.card,
      } as unknown as DashboardCardResource;

      render(
        <AlephaContext.Provider value={alepha}>
          <div data-testid="test-grid">
            <DashboardCard
              card={tileCard}
              value={
                options?.withLink
                  ? {
                      cardId: tileCard.id,
                      ok: true,
                      value: 5,
                      detail: {},
                      scopeNames: [],
                      link: {
                        route: "projectQuests",
                        params: { projectSlug: "acme" },
                      },
                    }
                  : undefined
              }
              labelKey="dashboard.metric.activeQuests"
              icon="list-todo"
              canEdit={options?.canEdit ?? true}
              armed={options?.armed ?? false}
              dragging={false}
              over={false}
              busy={options?.busy}
              onArm={noop}
              onDisarm={options?.onDisarm ?? noop}
              onDragStart={noop}
              onDragOver={noop}
              onDrop={noop}
              onDragEnd={noop}
              onChangeScope={noop}
              onResize={options?.onResize}
              onDuplicate={noop}
              onRemove={noop}
            />
          </div>
        </AlephaContext.Provider>,
      );

      const grid = screen.getByTestId("test-grid");
      if (options?.gridWidth !== undefined) {
        grid.getBoundingClientRect = () =>
          ({
            left: 0,
            top: 0,
            width: options.gridWidth,
            height: 600,
            right: options.gridWidth,
            bottom: 600,
          }) as DOMRect;
      }
      return { grid, cardEl: screen.getByTestId("dashboard-card") };
    };

    it("omits resize handles outside edit mode or without onResize", async ({
      expect,
    }) => {
      await mountEditable({ canEdit: false, onResize: noop });
      expect(screen.queryByTestId("dashboard-card-resize-right")).toBeNull();
      expect(screen.queryByTestId("dashboard-card-resize-bottom")).toBeNull();
      expect(screen.queryByTestId("dashboard-card-resize-corner")).toBeNull();

      cleanup();
      await alepha?.stop();
      alepha = undefined;

      await mountEditable({ canEdit: true, onResize: undefined });
      expect(screen.queryByTestId("dashboard-card-resize-right")).toBeNull();
      expect(screen.queryByTestId("dashboard-card-resize-bottom")).toBeNull();
      expect(screen.queryByTestId("dashboard-card-resize-corner")).toBeNull();
    });

    it("previews and commits a bottom-edge height resize on pointer release", async ({
      expect,
    }) => {
      const calls: Array<{ size: number; height: number }> = [];
      const { cardEl } = await mountEditable({
        card: { size: 1, height: 1 },
        onResize: (size) => calls.push(size),
      });

      const bottom = screen.getByTestId("dashboard-card-resize-bottom");
      const right = screen.getByTestId("dashboard-card-resize-right");
      const corner = screen.getByTestId("dashboard-card-resize-corner");
      // Hidden at phone width (`< sm`), positioned on outer edges clear of padding/scrollbars.
      expect(bottom.className).toContain("hidden");
      expect(bottom.className).toContain("sm:flex");
      expect(right.className).toContain("-right-2");
      expect(corner.className).toContain("-right-1");
      expect(corner.className).toContain("-bottom-1");

      fireEvent.pointerDown(bottom, {
        pointerId: 1,
        button: 0,
        clientX: 100,
        clientY: 168,
      });
      expect(cardEl.dataset.resizing).toBe("true");
      expect(
        screen.getByTestId("dashboard-card-resize-badge").textContent,
      ).toBe("1×1");

      // Drag down by one full row step (168 + 12 = 180px).
      fireEvent.pointerMove(bottom, {
        pointerId: 1,
        clientX: 100,
        clientY: 348,
      });
      expect(cardEl.style.getPropertyValue("--tile-rows")).toBe("2");
      expect(cardEl.style.getPropertyValue("--tile-cols")).toBe("1");
      expect(
        screen.getByTestId("dashboard-card-resize-badge").textContent,
      ).toBe("1×2");
      expect(calls).toHaveLength(0);

      fireEvent.pointerUp(bottom, {
        pointerId: 1,
        clientX: 100,
        clientY: 348,
      });
      expect(cardEl.dataset.resizing).toBeUndefined();
      expect(screen.queryByTestId("dashboard-card-resize-badge")).toBeNull();
      expect(calls).toEqual([{ size: 1, height: 2 }]);
    });

    it("snaps right-edge and corner drags to grid columns and clamps to valid bounds", async ({
      expect,
    }) => {
      const calls: Array<{ size: number; height: number }> = [];
      // 460px grid => 2 columns of ~224px (with 12px gap).
      const { cardEl } = await mountEditable({
        card: { size: 1, height: 1 },
        gridWidth: 460,
        onResize: (size) => calls.push(size),
      });

      const corner = screen.getByTestId("dashboard-card-resize-corner");
      fireEvent.pointerDown(corner, {
        pointerId: 2,
        button: 0,
        clientX: 200,
        clientY: 168,
      });
      // Drag far right and down: width clamps to 2 (grid columns), height clamps to 2.
      fireEvent.pointerMove(corner, {
        pointerId: 2,
        clientX: 900,
        clientY: 800,
      });
      expect(cardEl.style.getPropertyValue("--tile-cols")).toBe("2");
      expect(cardEl.style.getPropertyValue("--tile-rows")).toBe("2");
      fireEvent.pointerUp(corner, {
        pointerId: 2,
        clientX: 900,
        clientY: 800,
      });
      expect(calls).toEqual([{ size: 2, height: 2 }]);

      // Wide 1200px grid (4 columns): right-edge drag clamps at max size 3.
      cleanup();
      await alepha?.stop();
      alepha = undefined;
      calls.length = 0;

      const wide = await mountEditable({
        card: { size: 1, height: 1 },
        gridWidth: 1200,
        onResize: (size) => calls.push(size),
      });
      const right = screen.getByTestId("dashboard-card-resize-right");
      fireEvent.pointerDown(right, {
        pointerId: 3,
        button: 0,
        clientX: 250,
        clientY: 80,
      });
      fireEvent.pointerMove(right, {
        pointerId: 3,
        clientX: 1400,
        clientY: 400,
      });
      expect(wide.cardEl.style.getPropertyValue("--tile-cols")).toBe("3");
      expect(wide.cardEl.style.getPropertyValue("--tile-rows")).toBe("1");
      fireEvent.pointerUp(right, {
        pointerId: 3,
        clientX: 1400,
        clientY: 400,
      });
      expect(calls).toEqual([{ size: 3, height: 1 }]);
    });

    it("does not emit onResize on sub-threshold drags or pointer cancellation", async ({
      expect,
    }) => {
      const calls: Array<{ size: number; height: number }> = [];
      const { cardEl } = await mountEditable({
        card: { size: 1, height: 1 },
        gridWidth: 1000,
        onResize: (size) => calls.push(size),
      });

      const right = screen.getByTestId("dashboard-card-resize-right");
      fireEvent.pointerDown(right, {
        pointerId: 4,
        button: 0,
        clientX: 220,
        clientY: 80,
      });
      fireEvent.pointerMove(right, {
        pointerId: 4,
        clientX: 240,
        clientY: 80,
      });
      fireEvent.pointerUp(right, {
        pointerId: 4,
        clientX: 240,
        clientY: 80,
      });
      expect(calls).toHaveLength(0);

      // Cancelled drag reverts preview without calling onResize.
      fireEvent.pointerDown(right, {
        pointerId: 5,
        button: 0,
        clientX: 220,
        clientY: 80,
      });
      fireEvent.pointerMove(right, {
        pointerId: 5,
        clientX: 520,
        clientY: 80,
      });
      expect(cardEl.style.getPropertyValue("--tile-cols")).toBe("2");
      fireEvent.pointerCancel(right, { pointerId: 5 });
      expect(cardEl.dataset.resizing).toBeUndefined();
      expect(cardEl.style.getPropertyValue("--tile-cols")).toBe("1");
      expect(calls).toHaveLength(0);
    });

    it("disarms HTML5 drag, blocks drill-through clicks, and stays inert while busy", async ({
      expect,
    }) => {
      let disarms = 0;
      const calls: Array<{ size: number; height: number }> = [];
      const { cardEl } = await mountEditable({
        card: { size: 1, height: 1 },
        armed: true,
        withLink: true,
        onDisarm: () => {
          disarms += 1;
        },
        onResize: (size) => calls.push(size),
      });

      expect(cardEl.getAttribute("draggable")).toBe("true");
      const router = alepha!.inject(ReactRouter);
      let navigations = 0;
      router.push = (async () => {
        navigations += 1;
      }) as never;

      const bottom = screen.getByTestId("dashboard-card-resize-bottom");
      const openBtn = screen.getByTestId("dashboard-card-open");
      fireEvent.pointerDown(bottom, {
        pointerId: 6,
        button: 0,
        clientX: 80,
        clientY: 168,
      });
      expect(disarms).toBeGreaterThan(0);
      expect(cardEl.getAttribute("draggable")).toBeNull();
      fireEvent.pointerUp(bottom, {
        pointerId: 6,
        clientX: 80,
        clientY: 168,
      });
      // Clicking the handle or a trailing click on the card body right after
      // pointer release must not trigger drill-through navigation.
      fireEvent.click(bottom);
      fireEvent.click(openBtn);
      expect(navigations).toBe(0);

      // Busy state disables resize starts.
      cleanup();
      await alepha?.stop();
      alepha = undefined;

      await mountEditable({
        card: { size: 1, height: 1 },
        busy: true,
        onResize: (size) => calls.push(size),
      });
      const busyBottom = screen.getByTestId("dashboard-card-resize-bottom");
      expect(busyBottom.className).toContain("pointer-events-none");
      fireEvent.pointerDown(busyBottom, {
        pointerId: 7,
        button: 0,
        clientX: 80,
        clientY: 168,
      });
      fireEvent.pointerMove(busyBottom, {
        pointerId: 7,
        clientX: 80,
        clientY: 380,
      });
      fireEvent.pointerUp(busyBottom, {
        pointerId: 7,
        clientX: 80,
        clientY: 380,
      });
      expect(calls).toHaveLength(0);
    });
  });

  describe("edge-aligned scrollbar layout (#Q5659)", () => {
    it("moves horizontal padding off the outer tile and places scrollable bodies flush against the 1px right border", async ({
      expect,
    }) => {
      alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
      alepha.inject(I18n);
      await alepha.start();
      await alepha.inject(I18nProvider).setLang("en");

      render(
        <AlephaContext.Provider value={alepha}>
          <DashboardCard
            card={{ ...card, metric: "recentActivity" }}
            presentation="feed"
            value={{
              cardId: 1,
              ok: true,
              detail: {},
              scopeNames: [],
              link: {
                route: "projectActivity",
                params: { projectSlug: "acme" },
              },
              rows: [
                {
                  id: "#Q1",
                  title: "Shipped feature",
                  at: "2026-12-18T10:00:00Z",
                },
                { id: "#Q2", title: "Fixed bug", at: "2026-12-18T11:00:00Z" },
              ],
            }}
            labelKey="dashboard.metric.recentActivity"
            icon="activity"
            canEdit={true}
            onResize={noop}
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
      const list = screen.getByTestId("tile-rows");
      const seeAll = screen.getByTestId("dashboard-card-open");
      const rightHandle = screen.getByTestId("dashboard-card-resize-right");

      expect(cardEl.className).toContain("py-3.5");
      expect(cardEl.className).not.toContain(" p-3.5");
      expect(list.parentElement?.className).toContain("pr-px");
      expect(list.parentElement?.className).not.toContain("px-3.5");
      expect(list.className).toContain("pl-3.5");
      expect(list.className).toContain("pr-[13px]");
      expect(seeAll.className).toContain("mx-3.5");
      // Right resize handle sits outside the tile in the grid gutter so it
      // never steals pointer events from the edge-aligned scrollbar.
      expect(rightHandle.className).toContain("-right-2");
      expect(rightHandle.className).toContain("w-2");
    });

    it("keeps 14px horizontal inset on non-scrollable tile bodies", async ({
      expect,
    }) => {
      alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
      alepha.inject(I18n);
      await alepha.start();
      await alepha.inject(I18nProvider).setLang("en");

      render(
        <AlephaContext.Provider value={alepha}>
          <DashboardCard
            card={card}
            value={{
              cardId: 1,
              ok: true,
              value: 42,
              detail: {},
              scopeNames: [],
              link: {
                route: "projectQuests",
                params: { projectSlug: "acme" },
              },
            }}
            labelKey="dashboard.metric.activeQuests"
            icon="list-todo"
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

      const openBtn = screen.getByTestId("dashboard-card-open");
      expect(openBtn.className).toContain("px-3.5");
      expect(openBtn.className).not.toContain("pr-px");
    });
  });
});
