import type {
  AdminAnalyticsQuery,
  AdminAnalyticsResult,
  AdminAnalyticsViewQuery,
  AdminAnalyticsViewResult,
  AdminDatasetDescriptor,
} from "alepha/api/analytics";

/**
 * One declared dataset and a generator that answers any query against it.
 *
 * ⚠️ `dimensions` and `measures` are JSON Schema objects on the wire, not zod
 * schemas: the admin explorer rebuilds form schemas from them with
 * `jsonSchemaToZod`. Handing it a zod schema here produces a control panel with
 * no controls.
 *
 * The rows are COMPUTED from the query rather than canned, because the explorer
 * lets a reader change the grouping, the window and the measures. A fixed row
 * set would answer every question with the same table, which is worse than an
 * empty one: it looks like the controls do nothing.
 */
export class ShowcaseAnalytics {
  public datasets(): AdminDatasetDescriptor[] {
    return [
      {
        name: "pageviews",
        index: "showcase_pageviews",
        dimensions: {
          type: "object",
          properties: {
            path: { type: "string", title: "Path" },
            country: { type: "string", title: "Country" },
            device: { type: "string", title: "Device" },
          },
        },
        measures: {
          type: "object",
          properties: {
            views: { type: "number", title: "Views" },
            visitors: { type: "number", title: "Visitors" },
          },
        },
        folds: { views: ["sum"], visitors: ["sum"] },
        resolution: "1h",
        retention: [
          { resolution: "1h", keep: "30d" },
          { resolution: "1d", keep: "1825d" },
        ],
        view: {
          title: "Page views",
          unit: "views",
          metrics: [
            {
              key: "views",
              label: "Views",
              format: "number",
              rank: "volume",
              rate: false,
            },
            {
              key: "visitors",
              label: "Visitors",
              format: "number",
              rank: "volume",
              rate: false,
            },
            {
              key: "engaged",
              label: "Engaged",
              format: "percent",
              rank: "volume",
              rate: true,
            },
          ],
          dimensions: [
            { key: "path", label: "Path", table: false },
            {
              key: "country",
              label: "Country",
              format: "country",
              table: false,
            },
            { key: "device", label: "Device", table: false },
          ],
          top: "path",
        },
      },
      {
        name: "device_metrics",
        index: "deviceId",
        dimensions: {
          type: "object",
          properties: {
            deviceId: { type: "string", title: "Device" },
            line: { type: "string", title: "Line" },
          },
        },
        measures: {
          type: "object",
          properties: {
            validations: { type: "number", title: "Validations" },
            temperature: { type: "number", title: "Temperature" },
          },
        },
        folds: {
          validations: ["sum"],
          temperature: ["min", "max", "last"],
        },
        resolution: "1m",
        retention: [
          { resolution: "1m", keep: "48h" },
          { resolution: "1h", keep: "30d" },
          { resolution: "1d", keep: "400d" },
        ],
        view: {
          title: "Devices",
          unit: "online",
          metrics: [
            {
              key: "online",
              label: "Online",
              format: "percent",
              rank: "lowest",
              rate: true,
            },
            {
              key: "latency",
              label: "Response time",
              format: "ms",
              rank: "highest",
              rate: true,
            },
            {
              key: "validations",
              label: "Validations",
              format: "number",
              rank: "volume",
              rate: false,
            },
          ],
          dimensions: [
            { key: "deviceId", label: "Device", table: true },
            { key: "line", label: "Line", table: false },
          ],
          top: "deviceId",
          alert: { by: "deviceId", label: "down", ok: "Up" },
        },
      },
    ];
  }

  /**
   * Answers by cross-producting the requested `groupBy` values and summing a
   * deterministic pseudo-random measure. Deterministic on purpose: a moving
   * dataset would make every prerender differ and leave the e2e suite nothing
   * stable to assert.
   */
  public query(query: AdminAnalyticsQuery): AdminAnalyticsResult {
    const groupBy = query.groupBy ?? [];
    // One key per measure, or `<measure>_<fold>` per fold of an array select,
    // as the real service answers.
    const keys = Object.entries(query.select ?? {}).flatMap(
      ([measure, folds]) =>
        Array.isArray(folds)
          ? folds.map((fold) => ({ key: `${measure}_${fold}`, fold }))
          : [{ key: measure, fold: folds }],
    );
    const limit = query.limit ?? 50;

    const values: Record<string, string[]> = {
      path: ["/", "/blocks/select", "/blocks/table", "/blocks/controls"],
      country: ["FR", "GB", "US", "NL"],
      device: ["desktop", "mobile", "tablet"],
      deviceId: ["tvm-001", "tvm-002", "tvm-003", "tvm-004", "tvm-005"],
      line: ["L1", "L2"],
      day: ["2026-10-14", "2026-10-15", "2026-10-16", "2026-10-17"],
      hour: Array.from(
        { length: 12 },
        (_, i) => `2026-10-17T${String(i + 8).padStart(2, "0")}`,
      ),
      minute: Array.from(
        { length: 15 },
        (_, i) => `2026-10-17T10:${String(i).padStart(2, "0")}`,
      ),
    };

    let combos: Record<string, string>[] = [{}];
    for (const key of groupBy) {
      const options = values[key] ?? ["unknown"];
      combos = combos.flatMap((base) =>
        options.map((v) => ({ ...base, [key]: v })),
      );
    }

    const rows = combos.slice(0, limit).map((combo, i) => {
      const row: Record<string, string | number> = { ...combo };
      for (const [m, { key, fold }] of keys.entries()) {
        // A gauge reads as a temperature: min, then last, then max, apart.
        const base = 18 + (this.pseudo(i, 0) % 8);
        row[key] =
          fold === "min"
            ? base
            : fold === "max"
              ? base + 6
              : fold === "last"
                ? base + 3
                : this.pseudo(i, m);
      }
      return row;
    });

    if (query.orderBy) {
      const { key, direction } = query.orderBy;
      rows.sort((a, b) => {
        const left = a[key];
        const right = b[key];
        const cmp =
          typeof left === "number" && typeof right === "number"
            ? left - right
            : String(left).localeCompare(String(right));
        return direction === "desc" ? -cmp : cmp;
      });
    }

    return {
      rows,
      // Honest about not being a sample: the real service sets this when it
      // had to estimate, and a fixture claiming estimation would misrepresent
      // what the field means.
      estimated: false,
    };
  }

  /**
   * Answers the page of one dataset, computed from the request for the same
   * reason: each period, metric and filter gives figures of its own.
   */
  public view(
    name: string,
    query: AdminAnalyticsViewQuery,
  ): AdminAnalyticsViewResult {
    const view = this.datasets().find((it) => it.name === name)?.view;
    const buckets = this.buckets(query.range);
    const partial = query.range === "today" ? 14 : buckets.length - 1;
    // Three days with no measure, on the dataset that records continuously.
    const missing =
      view?.alert && query.range !== "today" && query.range !== "7d"
        ? buckets.slice(-14, -11)
        : [];
    const filtered = Object.entries(query.where ?? {})
      .map(([by, keys]) => `${by}=${keys.join()}`)
      .join();
    const values = (metric: string, of: string) =>
      buckets.map((bucket, index) =>
        missing.includes(bucket) || index > partial
          ? null
          : this.figure(metric, `${of}:${bucket}`) *
            (index === partial && !this.isRate(metric) ? 0.6 : 1),
      );
    const over = (metric: string, of: string) => {
      const known = values(metric, of).filter((it) => it !== null);
      const sum = known.reduce((total, it) => total + it, 0);
      return this.isRate(metric) ? sum / known.length : Math.round(sum);
    };
    const compared = missing.length === 0 && query.range !== "90d";

    return {
      buckets,
      partial: buckets[partial],
      missing,
      compared,
      estimated: false,
      metrics: (query.metrics ?? []).map((metric) => ({
        key: metric,
        value: over(metric, filtered),
        change: compared
          ? (this.unit(`${metric}:${filtered}:${query.range}`) - 0.4) *
            (this.isRate(metric) ? 0.05 : 0.5)
          : null,
      })),
      series: query.series
        ? {
            metric: query.series,
            values: values(query.series, filtered),
            previous: compared
              ? buckets.map((bucket) =>
                  this.figure(
                    query.series ?? "",
                    `${filtered}:before:${bucket}`,
                  ),
                )
              : undefined,
          }
        : undefined,
      lists: (query.lists ?? []).map((list) => {
        const rank = view?.metrics.find((it) => it.key === list.metric)?.rank;
        const rows = (ShowcaseAnalytics.VALUES[list.by] ?? [])
          .map((key) => {
            const of = `${filtered}:${list.by}=${key}`;
            return {
              key,
              label: key,
              value: over(list.metric, of),
              count: this.isRate(list.metric) ? over("views", of) : undefined,
              per: this.isRate(list.metric) ? over("visitors", of) : undefined,
              values: Object.fromEntries(
                (list.metrics ?? []).map((it) => [it, over(it, of)]),
              ),
              trend: list.trend ? values(list.metric, of) : undefined,
            };
          })
          .sort((a, b) =>
            rank === "lowest" ? a.value - b.value : b.value - a.value,
          );
        return {
          by: list.by,
          metric: list.metric,
          size: rows.length,
          more: false,
          total: this.isRate(list.metric)
            ? undefined
            : rows.reduce((total, row) => total + row.value, 0),
          rows: rows.slice(0, list.limit),
        };
      }),
      filters: Object.entries(query.where ?? {}).flatMap(([by, keys]) =>
        keys.map((key) => ({ by, key, label: String(key) })),
      ),
      alert:
        query.alert && view?.alert
          ? {
              count: 1,
              values: ShowcaseAnalytics.VALUES.deviceId.map((key, index) => ({
                key,
                label: key,
                value: index === 3 ? 0 : 1,
                firing: index === 3,
              })),
            }
          : undefined,
    };
  }

  protected static readonly VALUES: Record<string, string[]> = {
    path: [
      "/",
      "/blocks/select",
      "/blocks/table",
      "/blocks/controls",
      "/blocks/dialog",
      "/pages/login",
      "/pages/account",
      "/pages/settings",
      "/themes",
      "/changelog",
    ],
    country: ["FR", "GB", "US", "NL", "DE"],
    device: ["desktop", "mobile", "tablet"],
    deviceId: ["tvm-001", "tvm-002", "tvm-003", "tvm-004", "tvm-005"],
    line: ["L1", "L2"],
  };

  protected buckets(range: AdminAnalyticsViewQuery["range"]): string[] {
    if (range === "today") {
      return Array.from(
        { length: 24 },
        (_, hour) => `2026-10-17T${String(hour).padStart(2, "0")}`,
      );
    }
    const days = Number.parseInt(range, 10);
    return Array.from({ length: days }, (_, index) =>
      new Date(Date.UTC(2026, 9, 17 - days + 1 + index))
        .toISOString()
        .slice(0, 10),
    );
  }

  protected isRate(metric: string): boolean {
    return ["engaged", "online", "latency"].includes(metric);
  }

  protected figure(metric: string, of: string): number {
    const unit = this.unit(`${metric}:${of}`);
    if (metric === "online") return 0.94 + unit * 0.06;
    if (metric === "engaged") return 0.3 + unit * 0.3;
    if (metric === "latency") return 90 + unit * 180;
    // A value of a dimension is a part of the whole.
    return Math.round((40 + unit * 400) * (of.includes("=") ? 0.1 : 1));
  }

  /**
   * A number from 0 to 1 that is always the same for one name.
   */
  protected unit(name: string): number {
    let hash = 2166136261;
    for (const char of name) {
      hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619);
    }
    // Names that differ by their last character only must not land together.
    hash = Math.imul(hash ^ (hash >>> 16), 2246822507);
    hash = Math.imul(hash ^ (hash >>> 13), 3266489909);
    return ((hash ^ (hash >>> 16)) >>> 0) / 2 ** 32;
  }

  /**
   * A stable, spread-out integer. Not `Math.random`: the numbers have to be
   * the same on every render and every build.
   */
  protected pseudo(row: number, measure: number): number {
    const seed = (row + 1) * 2654435761 + (measure + 1) * 40503;
    return 40 + (Math.abs(seed >> 7) % 4200);
  }
}
