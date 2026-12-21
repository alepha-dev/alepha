import { fireEvent, render, waitFor } from "@testing-library/react";
import { Alepha } from "alepha";
import { AlephaDateTime } from "alepha/datetime";
import { AlephaLogger } from "alepha/logger";
import { AlephaContext, AlephaReact } from "alepha/react";
import { AlephaReactI18n } from "alepha/react/i18n";
import { AlephaReactRouter } from "alepha/react/router";
import { Inbox } from "lucide-react";
import type { ReactNode } from "react";
import { describe, it, vi } from "vitest";

import { I18n } from "../../../../services/I18n.ts";
import { ReportsCsv } from "../../../../services/ReportsCsv.ts";
import ReportsFigureTile from "./ReportsFigureTile.tsx";
import { ReportsFormat } from "./ReportsFormat.ts";
import ReportsRanking from "./ReportsRanking.tsx";
import ReportsTable from "./ReportsTable.tsx";

/**
 * The Reports kit (#Q5972), without its charts: jsdom measures nothing, so
 * recharts draws nothing there.
 */
describe("Reports kit", () => {
  const setup = async () => {
    const alepha = Alepha.create()
      .with(AlephaLogger)
      .with(AlephaDateTime)
      .with(AlephaReact)
      .with(AlephaReactRouter)
      .with(AlephaReactI18n);
    alepha.inject(I18n);
    alepha.inject(ReportsCsv);
    const format = alepha.inject(ReportsFormat);
    await alepha.start();
    const draw = (node: ReactNode) =>
      render(
        <AlephaContext.Provider value={alepha}>{node}</AlephaContext.Provider>,
      );
    return { draw, format };
  };

  it("writes durations, tokens and changes short", async ({ expect }) => {
    const { format } = await setup();

    await waitFor(() => expect(format.duration(0.4)).toBe("<1 min"));
    expect(format.duration(14.2)).toBe("14 min");
    expect(format.duration(114)).toBe("1.9 h");
    expect(format.duration(60 * 23)).toBe("23 h");
    expect(format.duration(1440 * 2)).toBe("2 d");
    expect(format.duration(undefined)).toBe("-");
    expect(format.seconds(0.8)).toBe("48 s");
    expect(format.tokens(1_234_000)).toBe("1.2 M");
    expect(format.tokens(34_100)).toBe("34 k");
    expect(format.delta(150, 100)).toEqual({ direction: 1, text: "+50%" });
    expect(format.delta(2000, 100)?.text).toBe("20 times");
    expect(format.delta(5, 0)).toBeUndefined();
    expect(format.points(91.24, 90.1)?.text).toBe("+1.1 pt");
  });

  it("draws a figure with its change, its line and no wash under it", async ({
    expect,
  }) => {
    const { draw, format } = await setup();

    const view = draw(
      <ReportsFigureTile
        icon={Inbox}
        title="Received"
        figure={{
          value: 114,
          previous: 57,
          series: [
            { date: "2026-06-08", value: 3 },
            { date: "2026-06-09" },
            { date: "2026-06-10", value: 9 },
          ],
        }}
        format={(value) => format.duration(value)}
        footer="85% within 3 h"
      />,
    );

    await waitFor(() =>
      expect(view.getByTestId("report-figure").textContent).toBe("1.9 h"),
    );
    expect(view.getByTestId("report-delta").textContent).toBe("+100%");
    const line = view.getByTestId("dashboard-sparkline");
    expect(line.querySelector("polygon")).toBeNull();
    // The day nothing was measured is skipped, and the next stays on its date.
    expect(line.querySelector("polyline")?.getAttribute("points")).toMatch(
      /^0,.* 100,0$/,
    );
  });

  it("says nothing was measured instead of zero", async ({ expect }) => {
    const { draw, format } = await setup();

    const view = draw(
      <ReportsFigureTile
        icon={Inbox}
        title="Received"
        figure={{}}
        format={(value) => format.duration(value)}
      />,
    );

    expect(view.getByTestId("report-figure").textContent).toBe("-");
    expect(view.queryByTestId("report-delta")).toBeNull();
  });

  it("picks a ranking's row, never the one with no value", async ({
    expect,
  }) => {
    const { draw } = await setup();
    const onPick = vi.fn();

    const view = draw(
      <ReportsRanking
        columns={[{ label: "Quests" }]}
        rows={[
          { key: "core", label: "core", weight: 4, values: ["4"] },
          { key: "", label: "No area", weight: 1, values: ["1"], fixed: true },
        ]}
        onPick={onPick}
      />,
    );
    const [picked, fixed] = view.getAllByTestId("report-ranking-row");
    fireEvent.click(picked!);
    fireEvent.click(fixed!);

    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0]?.[0]).toMatchObject({ key: "core" });
  });

  it("picks a table's row once, by pointer or by its name", async ({
    expect,
  }) => {
    const { draw } = await setup();
    const onPick = vi.fn();

    const view = draw(
      <ReportsTable
        columns={["Release", "Quests"]}
        rows={[{ key: "1.2.0", cells: ["1.2.0", "12"] }]}
        onPick={onPick}
      />,
    );
    fireEvent.click(view.getByRole("button", { name: "1.2.0" }));
    fireEvent.click(view.getByText("12"));

    expect(onPick).toHaveBeenCalledTimes(2);
  });
});
