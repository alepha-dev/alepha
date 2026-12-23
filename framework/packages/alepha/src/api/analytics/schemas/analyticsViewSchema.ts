import type { AdminFold } from "./adminFoldSchema.ts";
import type { AnalyticsFilter } from "./analyticsQuerySchema.ts";

/**
 * What a dataset or an event log says about itself, so the admin analytics
 * page can show it to somebody who has never read its declaration: a title,
 * the figures worth reading, the names of its dimensions, and what counts as
 * a problem.
 *
 * Optional: without one, the page derives a view from the declaration (a
 * readable title, one metric per measure, every dimension).
 *
 * @example
 * ```ts
 * view: {
 *   title: "Uptime",
 *   unit: "up",
 *   metrics: {
 *     uptime: { label: "Uptime", value: "up", per: "checks", format: "percent", rank: "lowest" },
 *     failed: { label: "Failed checks", value: { measure: "checks", where: { result: "down" } } },
 *   },
 *   dimensions: {
 *     monitorId: { label: "Monitor", resolve: (ids) => this.names.monitors(ids), table: true },
 *     result: { label: "Result", values: { up: "Up", down: "Down" } },
 *   },
 *   alert: { metric: "uptime", by: "monitorId", below: 0.5, label: "down", ok: "Up" },
 * }
 * ```
 */
export interface AnalyticsView {
  /**
   * The name of the dataset as a person says it, such as `"Page speed"`.
   */
  title: string;
  /**
   * The word written after the headline figure, such as `"visitors"`.
   */
  unit?: string;
  /**
   * Where the dataset stands among the others, lowest first. A dataset with
   * no order comes after every dataset with one.
   */
  order?: number;
  /**
   * The dataset records something in every bucket, so a bucket with no row
   * is a hole in the recording and is drawn as one. Without it an empty
   * bucket is a zero.
   */
  continuous?: boolean;
  /**
   * The figures, in order. The first one is the headline.
   */
  metrics: Record<string, AnalyticsViewMetric>;
  /**
   * The dimensions shown, in order. One that is not listed stays off the
   * page.
   */
  dimensions: Record<string, AnalyticsViewDimension>;
  /**
   * The dimension whose first values are listed on the dataset's card. The
   * first one listed by default.
   */
  top?: string;
  alert?: AnalyticsViewAlert;
}

/**
 * One figure: a term, or a term divided by another.
 *
 * A quotient is computed from the two totals of the window asked for, never
 * averaged from smaller windows.
 */
export interface AnalyticsViewMetric {
  label: string;
  value: string | AnalyticsViewTerm;
  /**
   * What the value is divided by.
   */
  per?: string | AnalyticsViewTerm;
  /**
   * `percent` shows `0.5` as 50%, `ms` a number of milliseconds.
   */
  format?: AnalyticsViewFormat;
  /**
   * What a list of this metric is ordered by. See
   * {@link AnalyticsViewRank}.
   */
  rank?: AnalyticsViewRank;
  /**
   * Multiplies the figure. A gauge stored from 0 to 100 becomes a percentage
   * with `0.01`.
   */
  scale?: number;
}

/**
 * A measure, its fold, and the rows it counts. A bare measure name is the
 * short form.
 */
export interface AnalyticsViewTerm {
  measure: string;
  /**
   * The measure's first declared fold by default: `sum` for a counter,
   * `distinct` for a text column of an event log, `count` for its `events`.
   */
  fold?: AdminFold;
  where?: AnalyticsFilter;
}

export type AnalyticsViewFormat = "number" | "percent" | "ms";

/**
 * - `volume`, the default: the largest figure, or the largest divisor when
 *   the metric is a quotient.
 * - `count`: the largest value before the division.
 * - `highest`, `lowest`: the figure itself.
 */
export type AnalyticsViewRank = "volume" | "count" | "highest" | "lowest";

export interface AnalyticsViewDimension {
  label: string;
  /**
   * The names of known values.
   */
  values?: Record<string, string>;
  /**
   * Names for values, such as the titles of projects from their ids. Runs on
   * the server, once per answer. A value it leaves out is shown as it is
   * stored, and so is every value when it fails.
   */
  resolve?: (
    values: string[],
  ) => Promise<Record<string, string>> | Record<string, string>;
  /**
   * `country` for ISO 3166 codes, shown as country names in the reader's
   * language.
   */
  format?: "country";
  /**
   * Shows the dimension as a table with every metric, instead of a list of
   * the metric picked.
   */
  table?: boolean;
}

/**
 * What counts as a problem now, whatever the period on the page.
 */
export interface AnalyticsViewAlert {
  metric: string;
  /**
   * Checks each value of this dimension on its own.
   */
  by?: string;
  below?: number;
  above?: number;
  /**
   * What the number of problems is followed by, such as `"down"` in
   * "1 down".
   */
  label: string;
  /**
   * What a value without a problem reads in a table, such as `"Up"`.
   */
  ok?: string;
  /**
   * `recent`, the default, reads the last two hours; `day` reads the current
   * UTC day.
   */
  over?: "recent" | "day";
}
