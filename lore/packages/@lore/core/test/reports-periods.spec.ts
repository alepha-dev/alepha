import { Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { describe, it } from "vitest";

import { ReportsPeriods } from "../src/api/services/ReportsPeriods.ts";

const at = (row: { at?: string }) => row.at;
const on = (...days: string[]) =>
  days.map((day) => ({ at: `${day}T10:00:00.000Z` }));

/**
 * The period every Reports tab is read over (#Q5972).
 */
describe("ReportsPeriods", () => {
  const setup = () => {
    const alepha = Alepha.create();
    return {
      periods: alepha.inject(ReportsPeriods),
      now: alepha.inject(DateTimeProvider),
    };
  };
  const week = {
    from: "2026-06-08T00:00:00.000Z",
    to: "2026-06-14T18:00:00.000Z",
  };

  it("covers whole days, and compares with as many right before", ({
    expect,
  }) => {
    const period = setup().periods.resolve({ ...week, compare: true });

    expect(period.days).toBe(7);
    expect(period.grain).toBe("day");
    expect(period.dates).toHaveLength(7);
    expect(period.dates[0]).toBe("2026-06-08");
    expect(period.previous).toEqual({
      from: "2026-06-01T00:00:00.000Z",
      to: "2026-06-07T23:59:59.999Z",
    });
  });

  it("starts all time at the first row, with nothing before it", ({
    expect,
  }) => {
    const period = setup().periods.resolve(
      { to: week.to, compare: true },
      "2026-06-10T09:00:00.000Z",
    );

    expect(period.dates).toEqual([
      "2026-06-10",
      "2026-06-11",
      "2026-06-12",
      "2026-06-13",
      "2026-06-14",
    ]);
    expect(period.previous).toBeUndefined();
  });

  it("answers thirty days for a project with no row at all", ({ expect }) => {
    const { periods, now } = setup();

    const period = periods.resolve({});

    expect(period.days).toBe(30);
    expect(Date.parse(period.to)).toBeLessThanOrEqual(now.nowMillis());
  });

  it("widens the buckets with the period", ({ expect }) => {
    const { periods } = setup();

    expect(
      periods.resolve({ from: "2026-01-01T00:00:00.000Z", to: week.to }).grain,
    ).toBe("week");
    expect(
      periods.resolve({ from: "2024-01-01T00:00:00.000Z", to: week.to }).grain,
    ).toBe("month");
  });

  it("folds a figure, its previous one, and lays both lines on the same dates", ({
    expect,
  }) => {
    const { periods } = setup();
    const period = periods.resolve({ ...week, compare: true });
    const rows = on(
      "2026-05-31",
      "2026-06-01",
      "2026-06-08",
      "2026-06-08",
      "2026-06-14",
      "2026-06-20",
    );

    const figure = periods.figure(period, rows, at);

    expect(figure.value).toBe(3);
    expect(figure.previous).toBe(1);
    expect(figure.series?.map((it) => it.value)).toEqual([2, 0, 0, 0, 0, 0, 1]);
    expect(figure.before?.[0]).toEqual({ date: "2026-06-08", value: 1 });
  });

  it("leaves out what was not measured rather than call it zero", ({
    expect,
  }) => {
    const { periods } = setup();
    const period = periods.resolve(week);

    const figure = periods.figure(period, on("2026-06-09"), at, (rows) =>
      periods.median(rows.map(() => 12)),
    );

    expect(figure.value).toBe(12);
    expect(figure).not.toHaveProperty("previous");
    expect(figure.series?.[0]).toEqual({ date: "2026-06-08" });
    expect(figure.series?.[1]).toEqual({ date: "2026-06-09", value: 12 });
    expect(periods.median([])).toBeUndefined();
  });

  it("spreads values over their edges, the last one open", ({ expect }) => {
    expect(
      setup().periods.spread(
        [
          ["short", 5],
          ["long", 60],
          ["longer", Number.POSITIVE_INFINITY],
        ],
        [1, 5, 59, 60, 900],
      ),
    ).toEqual([
      { key: "short", count: 1 },
      { key: "long", count: 2 },
      { key: "longer", count: 2 },
    ]);
  });

  it("counts what was standing at the end of each day", ({ expect }) => {
    const { periods } = setup();
    const period = periods.resolve(week);

    const line = periods.standing(
      period,
      [
        { date: "2026-05-01", count: 9 },
        { date: "2026-06-08", count: 1 },
        { date: "2026-06-10", count: 1 },
      ],
      [
        { date: "2026-06-07", count: 4 },
        { date: "2026-06-10", count: 2 },
      ],
    );

    expect(line.map((it) => it.value)).toEqual([6, 6, 5, 5, 5, 5, 5]);
  });

  it("groups by every key of a row, largest first", ({ expect }) => {
    const groups = setup().periods.groups(
      [{ tags: ["a"] }, { tags: ["b", "a"] }, { tags: [] }],
      (row) => row.tags,
    );

    expect(groups.map((it) => [it.key, it.rows.length])).toEqual([
      ["a", 2],
      ["b", 1],
    ]);
  });
});
