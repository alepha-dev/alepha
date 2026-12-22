import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import type {
  ReportsFigure,
  ReportsPeriodResource,
  ReportsPoint,
} from "../schemas/reportsFigureSchema.ts";
import type { ReportsQuery } from "../schemas/reportsQuerySchema.ts";
import { type ReportsGrain, ReportStatistics } from "./ReportStatistics.ts";

/**
 * The period a report is read over, and the figures folded from rows inside it
 * (#Q5972).
 *
 * One place decides the bounds, the buckets of the axis and the previous
 * period, so every tab compares the same way: the previous period is the same
 * number of whole days, right before this one, and its line is shifted onto
 * this one's dates.
 */
export class ReportsPeriods {
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly stats = $inject(ReportStatistics);
  protected readonly dayMs = 86_400_000;

  protected readonly count = (rows: readonly unknown[]): number => rows.length;

  protected readonly sum = (days: readonly ReportsDayCount[]): number =>
    days.reduce((total, row) => total + Number(row.count), 0);

  /**
   * `earliest` is where "all time" starts: the first row the tab has. A period
   * with no `from` has nothing before it to compare with.
   */
  resolve(query: ReportsQuery, earliest?: string): ReportsPeriod {
    const to = query.to ?? this.dt.nowISOString();
    const fallback = this.dt.now().subtract(29, "day").toISOString();
    const asked = query.from ?? earliest ?? fallback;
    // A period is whole days: its first one is read, and compared, entire.
    const from = `${(asked <= to ? asked : to).slice(0, 10)}T00:00:00.000Z`;
    const days = Math.max(
      Math.ceil((Date.parse(to) - Date.parse(from)) / this.dayMs),
      1,
    );
    const axis = this.stats.between(from, to);
    const grain = query.grain ?? this.stats.grainFor(axis.length);
    return {
      from,
      to,
      days,
      grain,
      dates: [...new Set(axis.map((day) => this.stats.bucket(day, grain)))],
      ...(query.compare && query.from
        ? {
            previous: {
              from: new Date(
                Date.parse(from) - days * this.dayMs,
              ).toISOString(),
              to: new Date(Date.parse(from) - 1).toISOString(),
            },
          }
        : {}),
    };
  }

  /**
   * The instant a day counted by the database stands at in a period: its
   * start, which is inside whichever period holds any of it.
   */
  dayAt(date: string): string {
    return `${date.slice(0, 10)}T00:00:00.000Z`;
  }

  /**
   * What travels of a period.
   */
  resource(period: ReportsPeriod): ReportsPeriodResource {
    const { from, to, grain, days } = period;
    return { from, to, grain, days };
  }

  /**
   * The earliest instant a tab has to read: the previous period's start when
   * it compares.
   */
  since(period: ReportsPeriod): string {
    return period.previous?.from ?? period.from;
  }

  isNow(period: ReportsPeriod, at?: string): at is string {
    return this.inside(period, at);
  }

  isBefore(period: ReportsPeriod, at?: string): at is string {
    return !!period.previous && this.inside(period.previous, at);
  }

  /**
   * One value per bucket of the axis. `fold` is handed the rows of a bucket
   * and answers `undefined` for a bucket it cannot measure; without one, rows
   * are counted.
   */
  series<T>(
    period: ReportsPeriod,
    rows: readonly T[],
    at: ReportsRowDate<T>,
    fold: ReportsFold<T> = this.count,
  ): ReportsPoint[] {
    return this.line(period, rows, at, fold, 0);
  }

  /**
   * The previous period's rows on this period's dates.
   */
  before<T>(
    period: ReportsPeriod,
    rows: readonly T[],
    at: ReportsRowDate<T>,
    fold: ReportsFold<T> = this.count,
  ): ReportsPoint[] | undefined {
    return period.previous
      ? this.line(period, rows, at, fold, period.days * this.dayMs)
      : undefined;
  }

  /**
   * A figure whole: the period's value, the previous one's and both lines.
   * `rows` may hold rows of neither period; they are left out.
   */
  figure<T>(
    period: ReportsPeriod,
    rows: readonly T[],
    at: ReportsRowDate<T>,
    fold: ReportsFold<T> = this.count,
  ): ReportsFigure {
    const value = fold(rows.filter((row) => this.isNow(period, at(row))));
    if (!period.previous) {
      return this.defined({
        value,
        series: this.series(period, rows, at, fold),
      });
    }
    return this.defined({
      value,
      previous: fold(rows.filter((row) => this.isBefore(period, at(row)))),
      series: this.series(period, rows, at, fold),
      before: this.before(period, rows, at, fold),
    });
  }

  /**
   * Rows the database counted by day, summed on the axis.
   */
  days(
    period: ReportsPeriod,
    days: readonly ReportsDayCount[],
  ): ReportsPoint[] {
    return this.series(period, days, (row) => this.dayAt(row.date), this.sum);
  }

  /**
   * {@link figure}, of rows the database counted by day.
   */
  dayFigure(
    period: ReportsPeriod,
    days: readonly ReportsDayCount[],
  ): ReportsFigure {
    return this.figure(period, days, (row) => this.dayAt(row.date), this.sum);
  }

  /**
   * How many there were at the end of each point: everything opened before it,
   * less everything closed. Both lists start at the very first day.
   */
  standing(
    period: ReportsPeriod,
    opened: readonly ReportsDayCount[],
    closed: readonly ReportsDayCount[],
  ): ReportsPoint[] {
    const start = period.from.slice(0, 10);
    const early = (days: readonly ReportsDayCount[]) =>
      this.sum(days.filter((row) => row.date < start));
    const outOf = this.days(period, closed);
    let standing = early(opened) - early(closed);
    return this.days(period, opened).map((point, index) => {
      standing += (point.value ?? 0) - (outOf[index]?.value ?? 0);
      return { date: point.date, value: standing };
    });
  }

  /**
   * Rows grouped by every key `keysOf` gives one, largest group first. A row
   * with several keys (tags) counts in each.
   */
  groups<T, K extends string | number>(
    rows: readonly T[],
    keysOf: (row: T) => K | readonly K[] | undefined,
  ): Array<{ key: K; rows: T[] }> {
    const groups = new Map<K, T[]>();
    for (const row of rows) {
      const keys = keysOf(row);
      const list = Array.isArray(keys)
        ? keys
        : keys === undefined
          ? []
          : [keys];
      for (const key of list as K[]) {
        const group = groups.get(key);
        if (group) {
          group.push(row);
        } else {
          groups.set(key, [row]);
        }
      }
    }
    return [...groups.entries()]
      .map(([key, group]) => ({ key, rows: group }))
      .toSorted((a, b) => b.rows.length - a.rows.length);
  }

  /**
   * The median, or nothing for no values: a tile then shows "no data" rather
   * than a zero nobody measured.
   */
  median(values: readonly number[]): number | undefined {
    return values.length ? this.stats.median(values) : undefined;
  }

  p85(values: readonly number[]): number | undefined {
    return values.length ? this.stats.percentile(values, 85) : undefined;
  }

  /**
   * How many values fall in each bucket of a distribution, by its upper edge.
   * The last edge is open.
   */
  spread<K extends string>(
    edges: ReadonlyArray<readonly [key: K, under: number]>,
    values: readonly number[],
  ): Array<{ key: K; count: number }> {
    const counts = new Map<K, number>(edges.map(([key]) => [key, 0]));
    for (const value of values) {
      const edge = edges.find(([, under]) => value < under) ?? edges.at(-1);
      if (edge) {
        counts.set(edge[0], (counts.get(edge[0]) ?? 0) + 1);
      }
    }
    return [...counts.entries()].map(([key, count]) => ({ key, count }));
  }

  /**
   * Minutes between two instants, never negative.
   */
  minutes(from: string, to: string): number {
    return Math.max(Date.parse(to) - Date.parse(from), 0) / 60_000;
  }

  protected line<T>(
    period: ReportsPeriod,
    rows: readonly T[],
    at: ReportsRowDate<T>,
    fold: ReportsFold<T>,
    shift: number,
  ): ReportsPoint[] {
    const buckets = new Map<string, T[]>(period.dates.map((it) => [it, []]));
    const bounds = shift ? period.previous : period;
    for (const row of rows) {
      const instant = at(row);
      if (!instant || !bounds || !this.inside(bounds, instant)) {
        continue;
      }
      const day = new Date(Date.parse(instant) + shift)
        .toISOString()
        .slice(0, 10);
      buckets.get(this.stats.bucket(day, period.grain))?.push(row);
    }
    return [...buckets.entries()].map(([date, group]) => {
      const value = fold(group);
      return value === undefined ? { date } : { date, value };
    });
  }

  protected inside(bounds: { from: string; to: string }, at?: string): boolean {
    if (!at) {
      return false;
    }
    const time = Date.parse(at);
    return time >= Date.parse(bounds.from) && time <= Date.parse(bounds.to);
  }

  protected defined(figure: ReportsFigure): ReportsFigure {
    return Object.fromEntries(
      Object.entries(figure).filter(([, value]) => value !== undefined),
    ) as ReportsFigure;
  }
}

/**
 * How many rows a UTC day holds, as `GROUP BY` answers it.
 */
export interface ReportsDayCount {
  date: string;
  count: number;
}

export type ReportsRowDate<T> = (row: T) => string | undefined;

export type ReportsFold<T> = (rows: T[]) => number | undefined;

export interface ReportsPeriod extends ReportsPeriodResource {
  grain: ReportsGrain;
  /**
   * The buckets of the axis, each by its first day.
   */
  dates: string[];
  /**
   * The same number of days right before, when the query compares.
   */
  previous?: { from: string; to: string };
}
