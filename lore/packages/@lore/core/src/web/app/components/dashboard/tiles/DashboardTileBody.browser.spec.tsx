import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaContext } from "alepha/react";
import { AlephaReactI18n, I18nProvider } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { setupJsdomMocks } from "alepha/testing/react";
import { afterEach, beforeAll, describe, it } from "vitest";

import type { DashboardCardResource } from "../../../../../api/schemas/dashboardCardResourceSchema.ts";
import type { DashboardCardValue } from "../../../../../api/schemas/dashboardCardValueSchema.ts";
import type { DashboardPresentation } from "../../../../../api/schemas/DashboardMetricCatalog.ts";
import { I18n } from "../../../services/I18n.ts";
import DashboardTileBody from "./DashboardTileBody.tsx";

const card = (filters: Record<string, unknown> = {}) =>
  ({
    id: 1,
    metric: "anything",
    scope: { kind: "projects", projectIds: [1] },
    filters,
    size: 1,
    position: 0,
  }) as unknown as DashboardCardResource;

const value = (over: Partial<DashboardCardValue>): DashboardCardValue => ({
  cardId: 1,
  ok: true,
  detail: {},
  scopeNames: [],
  ...over,
});

describe("DashboardTileBody", () => {
  let alepha: Alepha | undefined;

  beforeAll(() => {
    setupJsdomMocks();
  });

  afterEach(async () => {
    cleanup();
    await alepha?.stop();
    alepha = undefined;
  });

  const mount = async (
    presentation: DashboardPresentation,
    resolved?: DashboardCardValue,
    options: {
      filters?: Record<string, unknown>;
      chartStyle?: "area" | "bars";
      metric?: string;
    } = {},
  ) => {
    await alepha?.stop();
    alepha = Alepha.create().with(AlephaReactRouter).with(AlephaReactI18n);
    alepha.inject(I18n);
    await alepha.start();
    await alepha.inject(I18nProvider).setLang("en");

    return render(
      <AlephaContext.Provider value={alepha}>
        <DashboardTileBody
          card={{
            ...card(options.filters),
            ...(options.metric ? { metric: options.metric } : {}),
          }}
          value={resolved}
          presentation={presentation}
          chartStyle={options.chartStyle}
        />
      </AlephaContext.Provider>,
    );
  };

  describe("states every renderer shares", () => {
    it("shows a skeleton before the resolve returns", async ({ expect }) => {
      await mount("list");
      expect(screen.getByTestId("tile-loading")).toBeTruthy();
    });

    it("says it failed rather than drawing a zero", async ({ expect }) => {
      await mount("chart", value({ ok: false }));
      expect(screen.getByTestId("tile-failed").textContent).toContain(
        "Unreadable",
      );
      expect(screen.queryByTestId("tile-chart")).toBeNull();
    });

    it("shows the empty reason, never the renderer", async ({ expect }) => {
      await mount("trend", value({ empty: "noBeacon", value: 0 }));
      const empty = screen.getByTestId("tile-empty");
      expect(empty.dataset.reason).toBe("noBeacon");
      expect(empty.textContent).toContain("page views");
      expect(screen.queryByTestId("dashboard-sparkline-end")).toBeNull();
      // The tile's body column aligns its children to the start, so the
      // empty block stretches across it to be centred in the tile, not on
      // its own content (#Q4407).
      expect(empty.className).toContain("self-stretch");
    });
  });

  describe("a value that names its own presentation (#Q3520)", () => {
    it("draws a note with Read more when the resolver cut it", async ({
      expect,
    }) => {
      await mount(
        "note",
        value({
          presentation: "note",
          detail: { markdown: "First paragraph.", more: true },
          link: { route: "projectFolios", params: { projectSlug: "acme" } },
        }),
      );
      expect(screen.getByTestId("tile-note").textContent).toContain(
        "First paragraph.",
      );
      expect(screen.getByText("Read more")).toBeTruthy();
    });

    it("draws a small table from a note metric", async ({ expect }) => {
      await mount(
        "note",
        value({
          presentation: "table",
          rows: [
            { id: "1", title: "a" },
            { id: "2", title: "b" },
          ],
          detail: {
            columns: ["Goal", "Done"],
            cells: [
              ["a", "✓"],
              ["b", ""],
            ],
          },
        }),
      );
      const table = screen.getByTestId("tile-table");
      expect(
        [...table.querySelectorAll("th")].map((th) => th.textContent),
      ).toEqual(["Goal", "Done"]);
      expect(
        [...table.querySelectorAll("tbody tr")].map((tr) => tr.textContent),
      ).toEqual(["a✓", "b"]);
    });

    it("draws the next dated rows as a feed", async ({ expect }) => {
      await mount(
        "note",
        value({
          presentation: "feed",
          rows: [{ id: "4", title: "Launch", at: "2030-01-01T12:00:00.000Z" }],
        }),
      );
      expect(screen.getByTestId("tile-rows").textContent).toContain("Launch");
    });

    it("says a table has no rows, and that nothing is ahead", async ({
      expect,
    }) => {
      await mount("note", value({ empty: "nothingAhead" }));
      expect(screen.getByTestId("tile-empty").textContent).toContain(
        "Nothing ahead",
      );
    });
  });

  describe("scalar", () => {
    it("renders decimal coverage as a percent with its actual branch and closed UTC date", async ({
      expect,
    }) => {
      const rendered = await mount(
        "scalar",
        value({
          value: 84.5,
          unit: "percent",
          detail: { branch: "topic", day: "2026-10-14" },
        }),
        { metric: "quality.coverage.lines" },
      );
      expect(rendered.container.textContent).toContain("84.5%");
      expect(rendered.container.textContent).toContain(
        "topic - 2026-10-14 UTC",
      );
      expect(screen.queryByTestId("tile-delta")).toBeNull();
    });

    it("draws the delta as a direction and a sign", async ({ expect }) => {
      await mount("scalar", value({ value: 12, delta: -8 }));
      expect(screen.getByTestId("tile-delta").textContent).toBe("-8%");
    });
  });

  describe("trend", () => {
    it("ends the sparkline on the last reading, to scale from zero", async ({
      expect,
    }) => {
      await mount(
        "trend",
        value({
          value: 40,
          series: [
            { at: "2026-10-12", value: 20 },
            { at: "2026-10-13", value: 0 },
            { at: "2026-10-14", value: 40 },
          ],
        }),
      );
      const end = screen.getByTestId("dashboard-sparkline-end");
      expect(end.style.left).toBe("100%");
      expect(end.style.top).toBe("0%");
    });

    it("marks the hovered day and gives its date and count (#Q4239)", async ({
      expect,
    }) => {
      await mount(
        "trend",
        value({
          value: 40,
          series: [
            { at: "2026-10-12", value: 20 },
            { at: "2026-10-13", value: 0 },
            { at: "2026-10-14", value: 40 },
          ],
        }),
      );
      const graph = screen.getByTestId("dashboard-sparkline");
      // jsdom lays nothing out: a 200px-wide box, so the pointer has a day
      // to be nearest to.
      graph.getBoundingClientRect = () =>
        ({ left: 0, top: 0, width: 200, height: 36 }) as DOMRect;
      expect(screen.queryByTestId("dashboard-sparkline-tooltip")).toBeNull();

      fireEvent.mouseMove(graph, { clientX: 90 });

      const tooltip = screen.getByTestId("dashboard-sparkline-tooltip");
      expect(tooltip.textContent).toBe("Oct 13, 2026: 0");
      expect(tooltip.parentElement).toBe(document.body);
      expect(graph.contains(tooltip)).toBe(false);
      expect(tooltip.className).toContain("fixed");
      expect(tooltip.className).toContain("pointer-events-none");
      expect(tooltip.getAttribute("role")).toBe("tooltip");
      const dot = screen.getByTestId("dashboard-sparkline-hover");
      expect(dot.style.left).toBe("50%");
      expect(dot.style.top).toBe("100%");

      fireEvent.scroll(window);
      expect(screen.queryByTestId("dashboard-sparkline-tooltip")).toBeNull();

      fireEvent.mouseMove(graph, { clientX: 90 });
      expect(screen.getByTestId("dashboard-sparkline-tooltip")).toBeTruthy();

      fireEvent.mouseLeave(graph);
      expect(screen.queryByTestId("dashboard-sparkline-tooltip")).toBeNull();
    });

    it("clamps the portaled tooltip horizontally and flips below near the top edge (#Q5522)", async ({
      expect,
    }) => {
      const origOffsetWidth = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "offsetWidth",
      );
      const origOffsetHeight = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "offsetHeight",
      );
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
        configurable: true,
        get() {
          return this.dataset?.testid === "dashboard-sparkline-tooltip"
            ? 120
            : 0;
        },
      });
      Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
        configurable: true,
        get() {
          return this.dataset?.testid === "dashboard-sparkline-tooltip"
            ? 28
            : 0;
        },
      });

      try {
        await mount(
          "chart",
          value({
            series: [
              { at: "2026-10-12", value: 10 },
              { at: "2026-10-13", value: 50 },
              { at: "2026-10-14", value: 30 },
            ],
          }),
          { chartStyle: "area" },
        );

        const graph = screen.getByTestId("dashboard-sparkline");
        // Left edge + near top edge: clamps left to 8px and flips below anchorBottom + 6.
        graph.getBoundingClientRect = () =>
          ({
            left: 2,
            top: 10,
            width: 200,
            height: 40,
            bottom: 50,
          }) as DOMRect;

        fireEvent.mouseMove(graph, { clientX: 2 });
        const leftTooltip = screen.getByTestId("dashboard-sparkline-tooltip");
        expect(Number.parseFloat(leftTooltip.style.left)).toBe(8);
        expect(Number.parseFloat(leftTooltip.style.top)).toBe(56);
        expect(leftTooltip.style.transform).toBe("none");

        // Right edge with room above: clamps right edge within innerWidth - 120 - 8 and stays above.
        const vw = window.innerWidth;
        graph.getBoundingClientRect = () =>
          ({
            left: vw - 202,
            top: 120,
            width: 200,
            height: 80,
            bottom: 200,
          }) as DOMRect;
        fireEvent.mouseMove(graph, { clientX: vw - 2 });
        const rightTooltip = screen.getByTestId("dashboard-sparkline-tooltip");
        expect(Number.parseFloat(rightTooltip.style.left)).toBe(vw - 128);
        expect(Number.parseFloat(rightTooltip.style.top)).toBe(86);
        expect(rightTooltip.style.transform).toBe("none");

        fireEvent.mouseLeave(graph);
        expect(screen.queryByTestId("dashboard-sparkline-tooltip")).toBeNull();
      } finally {
        if (origOffsetWidth) {
          Object.defineProperty(
            HTMLElement.prototype,
            "offsetWidth",
            origOffsetWidth,
          );
        }
        if (origOffsetHeight) {
          Object.defineProperty(
            HTMLElement.prototype,
            "offsetHeight",
            origOffsetHeight,
          );
        }
      }
    });
  });

  describe("progress", () => {
    it("stacks the segments by their share", async ({ expect }) => {
      await mount(
        "progress",
        value({
          value: 75,
          segments: [
            { label: "done", value: 3, state: "ok" },
            { label: "todo", value: 1, state: "neutral" },
          ],
        }),
      );
      const parts = screen.getAllByTestId("tile-segment");
      expect(parts.map((it) => it.style.width)).toEqual(["75%", "25%"]);
    });

    it("marks a release ready to publish beside its 100%", async ({
      expect,
    }) => {
      await mount(
        "progress",
        value({ value: 100, detail: { readyToPublish: true } }),
      );
      expect(screen.getByTestId("tile-ready").textContent).toBe(
        "Ready to publish",
      );
    });

    it("draws no ready mark while work is left", async ({ expect }) => {
      await mount("progress", value({ value: 75 }));
      expect(screen.queryByTestId("tile-ready")).toBeNull();
    });
  });

  describe("list and feed", () => {
    it("renders typed references, titles and state pills", async ({
      expect,
    }) => {
      await mount(
        "list",
        value({
          rows: [
            { id: "Q12", title: "Fix login", badge: "held", state: "warn" },
            { id: "Q13", title: "Ship docs", meta: "Ana" },
          ],
        }),
      );
      const rows = screen.getAllByTestId("tile-row");
      expect(rows).toHaveLength(2);
      expect(rows[0]!.textContent).toContain("Q12");
      expect(rows[0]!.textContent).toContain("Fix login");
      expect(rows[1]!.textContent).toContain("Ana");
    });

    it("makes a row with a link a button", async ({ expect }) => {
      await mount(
        "feed",
        value({
          rows: [
            {
              id: "F3",
              title: "Decision",
              at: "2026-10-14T10:00:00.000Z",
              link: { route: "projectFolio", params: { shortId: "3" } },
            },
          ],
        }),
      );
      expect(
        screen.getByTestId("tile-row").querySelector("button"),
      ).toBeTruthy();
    });

    it("renders action badges, ActivityDetails, repeat counts, and links for activity feed rows (#Q5632)", async ({
      expect,
    }) => {
      await mount(
        "feed",
        value({
          rows: [
            {
              title: "Acme",
              at: "2026-10-14T10:00:00.000Z",
              excerpt: "Alice",
              activity: {
                action: "capability",
                type: "project",
                metadata: { capability: "ship", enabled: true },
              },
            },
            {
              title: "Acme",
              at: "2026-10-14T09:59:00.000Z",
              excerpt: "Alice",
              activity: {
                action: "capability",
                type: "project",
                metadata: { capability: "ship", enabled: false },
              },
            },
            {
              title: "web/production",
              at: "2026-10-14T09:00:00.000Z",
              excerpt: "Bob",
              activity: {
                action: "deploy",
                type: "app",
              },
            },
            {
              id: "Q169",
              title: "Fix auth redirect",
              at: "2026-10-14T08:00:00.000Z",
              excerpt: "Alice",
              link: {
                route: "projectQuest",
                params: { projectSlug: "acme", shortId: "169" },
              },
              activity: {
                action: "complete",
                type: "quest",
                resourceId: "169",
              },
            },
            {
              id: "Q169",
              title: "Fix auth redirect",
              at: "2026-10-14T07:55:00.000Z",
              excerpt: "Alice",
              link: {
                route: "projectQuest",
                params: { projectSlug: "acme", shortId: "169" },
              },
              activity: {
                action: "pull_request",
                type: "quest",
                resourceId: "169",
              },
            },
            {
              id: "Q169",
              title: "Fix auth redirect",
              at: "2026-10-14T07:50:00.000Z",
              excerpt: "Alice",
              link: {
                route: "projectQuest",
                params: { projectSlug: "acme", shortId: "169" },
              },
              activity: {
                action: "update",
                type: "quest",
                resourceId: "169",
                eventCount: 2,
                metadata: { fields: ["objectives"] },
              },
            },
            {
              id: "F7",
              title: "",
              at: "2026-10-14T07:00:00.000Z",
              excerpt: "Alice",
              link: {
                route: "projectFoliosFolio",
                params: { projectSlug: "acme", shortId: "7" },
              },
              activity: {
                action: "update",
                type: "folio",
                resourceId: "7",
              },
            },
          ],
        }),
      );

      const rows = screen.getAllByTestId("tile-row");
      expect(rows).toHaveLength(7);

      const actions = screen
        .getAllByTestId("tile-row-activity-action")
        .map((el) => el.textContent);
      expect(actions).toEqual([
        "capability",
        "capability",
        "deploy",
        "complete",
        "pull_request",
        "update×2",
        "update",
      ]);

      // Capability toggles on the same project are clearly distinguishable.
      expect(rows[0]!.textContent).toContain("turned on");
      expect(rows[0]!.textContent).toContain("Alice");
      expect(rows[1]!.textContent).toContain("turned off");
      expect(rows[0]!.textContent).not.toBe(rows[1]!.textContent);
      expect(rows[0]!.querySelector("button")).toBeNull();

      // Deploy row shows action badge, app/env title, and actor without dangling separator.
      expect(rows[2]!.textContent).toContain("deploy");
      expect(rows[2]!.textContent).toContain("web/production");
      expect(rows[2]!.textContent).toContain("Bob");
      expect(rows[2]!.textContent).not.toContain("·");
      expect(rows[2]!.querySelector("button")).toBeNull();

      // Multiple events on Q169 are distinguishable and clickable.
      expect(rows[3]!.textContent).toContain("complete");
      expect(rows[3]!.textContent).toContain("Q169");
      expect(rows[3]!.querySelector("button")).toBeTruthy();
      expect(rows[4]!.textContent).toContain("pull_request");
      expect(rows[4]!.textContent).toContain("Q169");
      expect(rows[4]!.querySelector("button")).toBeTruthy();
      expect(rows[5]!.textContent).toContain("update×2");
      expect(rows[5]!.textContent).toContain("changed objectives");
      expect(rows[5]!.querySelector("button")).toBeTruthy();

      // Empty title falls back to localized resource label on the client.
      expect(rows[6]!.textContent).toContain("F7");
      expect(rows[6]!.textContent).toContain("Folio");
      expect(rows[6]!.querySelector("button")).toBeTruthy();
    });
  });

  describe("status", () => {
    it("draws one pill per row in its state", async ({ expect }) => {
      await mount(
        "status",
        value({
          rows: [
            { id: "acme/production", title: "acme", state: "ok" },
            { id: "acme/staging", title: "acme", state: "bad" },
          ],
        }),
      );
      const pills = screen.getAllByTestId("tile-status-pill");
      expect(pills.map((it) => it.dataset.state)).toEqual(["ok", "bad"]);
    });
  });

  describe("chart", () => {
    it("draws bars to scale and markers inside the window only", async ({
      expect,
    }) => {
      await mount(
        "chart",
        value({
          series: [
            { at: "2026-10-12T00:00:00.000Z", value: 2 },
            { at: "2026-10-13T00:00:00.000Z", value: 4 },
            { at: "2026-10-14T00:00:00.000Z", value: 0 },
          ],
          markers: [
            { at: "2026-10-13T00:00:00.000Z", kind: "deploy" },
            { at: "2026-09-01T00:00:00.000Z", kind: "deploy" },
          ],
        }),
        { chartStyle: "bars" },
      );
      const bars = screen.getAllByTestId("tile-chart-bar");
      expect(bars.map((it) => it.style.height)).toEqual(["50%", "100%", "2%"]);
      const markers = screen.getAllByTestId("tile-chart-marker");
      expect(markers).toHaveLength(1);
      expect(markers[0]!.style.left).toBe("50%");
    });
  });

  describe("note", () => {
    it("renders the card's own markdown without a resolve", async ({
      expect,
    }) => {
      await mount("note", undefined, { filters: { markdown: "**Read me**" } });
      expect(screen.getByTestId("tile-note").textContent).toContain("Read me");
    });
  });

  describe("vertical scrolling on multi-row tiles (#Q5511)", () => {
    it("makes list and feed rows vertically scrollable without horizontal overflow and omits an empty footer", async ({
      expect,
    }) => {
      const rows = Array.from({ length: 8 }, (_, index) => ({
        id: `job-${index + 1}`,
        title: `Job ${index + 1}`,
        link: {
          route: "projectJob",
          params: { projectSlug: "acme", jobId: `job-${index + 1}` },
        },
      }));

      for (const presentation of ["list", "feed"] as const) {
        const { container } = await mount(presentation, value({ rows }));
        const list = screen.getByTestId("tile-rows");
        expect(list.className).toContain("min-h-0");
        expect(list.className).toContain("flex-1");
        expect(list.className).toContain("overflow-y-auto");
        expect(list.className).toContain("overflow-x-hidden");
        // Empty footer wrapper is omitted so it never takes a gap slot.
        expect(container.children).toHaveLength(1);
        const firstRowButton = list.querySelector("button");
        expect(firstRowButton?.className).not.toContain("-mx-1");
        cleanup();
      }
    });

    it("makes table and status tiles vertically scrollable without horizontal overflow", async ({
      expect,
    }) => {
      await mount(
        "table",
        value({
          detail: {
            columns: ["Name", "State"],
            cells: [
              ["Alpha", "open"],
              ["Beta", "done"],
            ],
          },
          rows: [
            { id: "1", title: "Alpha" },
            { id: "2", title: "Beta" },
          ],
        }),
      );
      const table = screen.getByTestId("tile-table");
      expect(table.className).toContain("min-h-0");
      expect(table.className).toContain("flex-1");
      expect(table.className).toContain("overflow-y-auto");
      expect(table.className).toContain("overflow-x-hidden");
      expect(table.className).toContain("pl-3.5");
      expect(table.className).toContain("pr-[13px]");

      cleanup();

      await mount(
        "status",
        value({
          rows: [
            { id: "acme/prod", title: "acme", state: "ok" },
            { id: "acme/stage", title: "acme", state: "bad" },
          ],
        }),
      );
      const status = screen.getByTestId("tile-status");
      expect(status.className).toContain("min-h-0");
      expect(status.className).toContain("flex-1");
      expect(status.className).toContain("overflow-y-auto");
      expect(status.className).toContain("overflow-x-hidden");
      expect(status.className).toContain("pl-3.5");
      expect(status.className).toContain("pr-[13px]");
    });
  });
});
