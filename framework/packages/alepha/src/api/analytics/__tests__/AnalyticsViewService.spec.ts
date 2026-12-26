import { $inject, Alepha, z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { MemoryDestinationProvider } from "alepha/logger";
import {
  AlephaOrmTestPostgres,
  DatabaseProvider,
  NodeSqliteProvider,
  nodeSqliteOptions,
} from "alepha/orm";
import { BadRequestError } from "alepha/server";
import { describe, expect, it } from "vitest";

import {
  $analytics,
  $eventLog,
  AdminAnalyticsService,
  AnalyticsProvider,
  AnalyticsViewService,
  EventLogProvider,
  OrmAnalyticsProvider,
  OrmEventLogProvider,
} from "../index.ts";
import type { AdminAnalyticsQuery } from "../schemas/adminAnalyticsQuerySchema.ts";
import type { AnalyticsResult } from "../schemas/analyticsQuerySchema.ts";
import type { AdminAnalyticsScope } from "../services/AdminAnalyticsService.ts";

/**
 * A Wednesday, 18:30 UTC.
 */
const NOW = "2026-12-23T18:30:00.000Z";

class Names {
  public asked: string[][] = [];
  public fails = false;

  public monitors(ids: string[]): Record<string, string> {
    this.asked.push(ids);
    if (this.fails) throw new Error("no names today");
    return { m1: "Site", m2: "<b>Shop</b>" };
  }
}

/**
 * Every query a view sends, with what it was answered.
 */
class CountingAdminService extends AdminAnalyticsService {
  public queries: Array<{ query: AdminAnalyticsQuery; rows: number }> = [];

  public override async queryDataset(
    name: string,
    query: AdminAnalyticsQuery,
    scope?: AdminAnalyticsScope,
  ): Promise<AnalyticsResult> {
    const result = await super.queryDataset(name, query, scope);
    this.queries.push({ query, rows: result.rows.length });
    return result;
  }
}

class Datasets {
  protected readonly names = $inject(Names);

  public readonly probes = $analytics({
    name: "uptime_probes",
    index: "monitor",
    dimensions: z.object({ monitor: z.text(), result: z.text() }),
    measures: z.object({
      count: z.number(),
      up: z.number(),
      latency: z.number(),
    }),
    slots: {
      dimensions: ["monitor", "result"],
      measures: ["count", "up", "latency"],
    },
    view: {
      title: "Uptime",
      continuous: true,
      metrics: {
        uptime: {
          label: "Uptime",
          value: "up",
          per: "count",
          format: "percent",
          rank: "lowest",
        },
        latency: {
          label: "Response time",
          value: "latency",
          per: "count",
          format: "ms",
          rank: "highest",
        },
        failed: {
          label: "Failed checks",
          value: { measure: "count", where: { result: "down" } },
        },
        refused: {
          label: "Failed",
          value: { measure: "count", where: { result: "down" } },
          per: "count",
          format: "percent",
          rank: "count",
        },
      },
      dimensions: {
        monitor: {
          label: "Monitor",
          resolve: (ids) => this.names.monitors(ids),
          table: true,
        },
        result: { label: "Result", values: { up: "Up", down: "Down" } },
      },
      alert: { metric: "uptime", by: "monitor", below: 0.5, label: "down" },
    },
  });

  public readonly orders = $analytics({
    name: "orders",
    index: "shop",
    dimensions: z.object({ shop: z.text(), page: z.text() }),
    measures: z.object({ count: z.number() }),
    slots: { dimensions: ["shop", "page"], measures: ["count"] },
  });

  /**
   * Three shares, each of two filters.
   */
  public readonly speeds = $analytics({
    name: "speeds",
    index: "path",
    dimensions: z.object({
      path: z.text(),
      metric: z.text(),
      bucket: z.number(),
    }),
    measures: z.object({ samples: z.number() }),
    slots: {
      dimensions: ["path", "metric", "bucket"],
      measures: ["samples"],
    },
    view: {
      title: "Page speed",
      metrics: Object.fromEntries(
        [
          { metric: "lcp", good: [0, 1] },
          { metric: "inp", good: [0] },
          { metric: "cls", good: [0, 1, 2] },
        ].map(({ metric, good }) => [
          metric,
          {
            label: metric,
            value: {
              measure: "samples",
              where: { metric, bucket: { inArray: good } },
            },
            per: { measure: "samples", where: { metric } },
            format: "percent" as const,
          },
        ]),
      ),
      dimensions: { path: { label: "Page" } },
    },
  });

  public readonly visits = $eventLog({
    name: "visits",
    index: "app",
    schema: z.object({
      app: z.text(),
      session: z.text(),
      country: z.text().nullable().optional(),
      member: z.boolean(),
      views: z.integer(),
    }),
    keep: "90d",
    view: {
      title: "Visitors",
      metrics: {
        visitors: { label: "Visitors", value: "session" },
        views: { label: "Views", value: "views" },
      },
      dimensions: {
        app: { label: "App" },
        country: { label: "Country", format: "country" },
        member: { label: "Member", values: { true: "Yes", false: "No" } },
      },
    },
  });
}

const memory = () => Alepha.create();

const postgres = () =>
  Alepha.create()
    .with(AlephaOrmTestPostgres)
    .with({ provide: AnalyticsProvider, use: OrmAnalyticsProvider })
    .with({ provide: EventLogProvider, use: OrmEventLogProvider });

const sqlite = () => {
  const alepha = Alepha.create()
    .with({ provide: DatabaseProvider, use: NodeSqliteProvider })
    .with({ provide: AnalyticsProvider, use: OrmAnalyticsProvider })
    .with({ provide: EventLogProvider, use: OrmEventLogProvider });
  alepha.store.mut(nodeSqliteOptions, (old) => ({ ...old, path: ":memory:" }));
  return alepha;
};

for (const [backend, create] of [
  ["memory", memory],
  ["postgres", postgres],
  ["sqlite", sqlite],
] as const) {
  const boot = async () => {
    const alepha = create();
    alepha.with({ provide: AdminAnalyticsService, use: CountingAdminService });
    const datasets = alepha.inject(Datasets);
    const service = alepha.inject(AnalyticsViewService);
    const names = alepha.inject(Names);
    const dateTime = alepha.inject(DateTimeProvider);
    await alepha.start();
    dateTime.pause();
    await dateTime.travel(Date.parse(NOW) - dateTime.nowMillis());
    return { alepha, datasets, service, names };
  };

  const at = (day: string, hour = 12) =>
    Date.parse(`2026-${day}T${String(hour).padStart(2, "0")}:10:00.000Z`);

  /**
   * One monitor probed on every day of `from` to `to` (December days, or a
   * month before for a day below 1).
   */
  const days = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, index) =>
      new Date(Date.UTC(2026, 11, from + index)).toISOString().slice(5, 10),
    );

  describe(`AnalyticsViewService: ${backend}`, () => {
    it("divides the two sums of the window, never averages its days", async () => {
      const { datasets, service } = await boot();
      const probe = (day: string, count: number, up: number) => ({
        at: at(day),
        monitor: "m1",
        result: "up",
        count,
        up,
        latency: 0,
      });
      await datasets.probes.recordMany([
        probe("12-20", 100, 100),
        probe("12-21", 10, 0),
      ]);

      const result = await service.read("uptime_probes", {
        range: "7d",
        metrics: ["uptime"],
        series: "uptime",
      });

      expect(result.metrics[0].value).toBeCloseTo(100 / 110);
      expect(result.series?.values).toEqual([
        null,
        null,
        null,
        1,
        0,
        null,
        null,
      ]);
    });

    it("answers nothing recorded without a NaN", async () => {
      const { service } = await boot();
      const result = await service.read("uptime_probes", {
        range: "7d",
        metrics: ["uptime", "failed"],
        series: "failed",
        lists: [{ by: "monitor", metric: "uptime", limit: 8 }],
        alert: true,
      });

      expect(result.metrics).toEqual([
        { key: "uptime", value: null, change: null },
        { key: "failed", value: 0, change: null },
      ]);
      expect(result.compared).toBe(false);
      expect(result.missing).toHaveLength(6);
      expect(result.lists[0]).toMatchObject({ size: 0, rows: [] });
      expect(result.alert).toEqual({ count: 0, values: [] });
    });

    it("compares complete days with the same days of the period before", async () => {
      const { datasets, service } = await boot();
      // Ten a day before, twenty a day now, and a day still filling.
      await datasets.orders.recordMany([
        ...days(9, 16).map((day) => ({
          at: at(day),
          shop: "a",
          page: "/",
          count: 10,
        })),
        ...days(17, 22).map((day) => ({
          at: at(day),
          shop: "a",
          page: "/",
          count: 20,
        })),
        { at: at("12-23"), shop: "a", page: "/", count: 1 },
      ]);

      const result = await service.read("orders", {
        range: "7d",
        metrics: ["count"],
        series: "count",
      });

      expect(result.compared).toBe(true);
      expect(result.metrics[0]).toEqual({
        key: "count",
        value: 121,
        change: 1,
      });
      expect(result.partial).toBe("2026-12-23");
      expect(result.series?.previous).toEqual([10, 10, 10, 10, 10, 10, 10]);
    });

    it("gives no change when the dataset began inside the period before", async () => {
      const { datasets, service } = await boot();
      await datasets.orders.recordMany(
        days(12, 23).map((day) => ({
          at: at(day),
          shop: "a",
          page: "/",
          count: 10,
        })),
      );
      const result = await service.read("orders", {
        range: "7d",
        metrics: ["count"],
        series: "count",
      });

      expect(result.compared).toBe(false);
      expect(result.metrics[0]).toEqual({
        key: "count",
        value: 70,
        change: null,
      });
      expect(result.series?.previous).toBeUndefined();
    });

    it("reports a hole of a continuous dataset, and reads zero on any other", async () => {
      const { datasets, service } = await boot();
      const recorded = days(1, 23).filter(
        (day) => day !== "12-19" && day !== "12-20",
      );
      await datasets.probes.recordMany(
        recorded.map((day) => ({
          at: at(day),
          monitor: "m1",
          result: "up",
          count: 10,
          up: 10,
          latency: 100,
        })),
      );
      await datasets.orders.recordMany(
        recorded.map((day) => ({
          at: at(day),
          shop: "a",
          page: "/",
          count: 5,
        })),
      );

      const probes = await service.read("uptime_probes", {
        range: "7d",
        metrics: ["failed"],
        series: "failed",
      });
      expect(probes.missing).toEqual(["2026-12-19", "2026-12-20"]);
      expect(probes.compared).toBe(false);
      expect(probes.series?.values).toEqual([0, 0, null, null, 0, 0, 0]);

      const orders = await service.read("orders", {
        range: "7d",
        series: "count",
      });
      expect(orders.missing).toEqual([]);
      expect(orders.compared).toBe(true);
      expect(orders.series?.values).toEqual([5, 5, 0, 0, 5, 5, 5]);
    });

    it("reads today by hour, against the same hours of yesterday", async () => {
      const { datasets, service } = await boot();
      await datasets.orders.recordMany([
        { at: at("12-20", 9), shop: "a", page: "/", count: 1 },
        { at: at("12-22", 9), shop: "a", page: "/", count: 10 },
        { at: at("12-22", 20), shop: "a", page: "/", count: 99 },
        { at: at("12-23", 9), shop: "a", page: "/", count: 15 },
        { at: at("12-23", 18), shop: "a", page: "/", count: 3 },
      ]);
      const result = await service.read("orders", {
        range: "today",
        metrics: ["count"],
        series: "count",
      });

      expect(result.buckets).toHaveLength(24);
      expect(result.partial).toBe("2026-12-23T18");
      expect(result.metrics[0]).toEqual({
        key: "count",
        value: 18,
        change: 0.5,
      });
      expect(result.series?.values.slice(17)).toEqual([
        0,
        3,
        null,
        null,
        null,
        null,
        null,
      ]);
      expect(result.series?.previous?.[20]).toBe(99);
    });

    it("names, ranks and measures the values of a list", async () => {
      const { datasets, service } = await boot();
      const probe = (
        monitor: string,
        result: string,
        count: number,
        latency: number,
      ) => ({
        at: at("12-22"),
        monitor,
        result,
        count,
        up: result === "up" ? count : 0,
        latency,
      });
      await datasets.probes.recordMany([
        probe("m1", "up", 90, 900),
        probe("m1", "down", 10, 1000),
        probe("m2", "up", 10, 5000),
        probe("m3", "down", 5, 0),
      ]);

      const { lists } = await service.read("uptime_probes", {
        range: "7d",
        lists: [
          {
            by: "monitor",
            metric: "uptime",
            metrics: ["latency", "failed"],
            trend: true,
            limit: 2,
          },
          { by: "monitor", metric: "latency", limit: 8 },
          { by: "monitor", metric: "refused", limit: 8 },
          { by: "result", metric: "failed", limit: 8 },
        ],
      });

      expect(lists[0]).toMatchObject({ size: 3, more: false });
      expect(lists[0].rows).toEqual([
        {
          key: "m3",
          label: "m3",
          value: 0,
          count: 0,
          per: 5,
          values: { latency: 0, failed: 5 },
          trend: [null, null, null, null, null, 0, null],
        },
        {
          key: "m1",
          label: "Site",
          value: 0.9,
          count: 90,
          per: 100,
          values: { latency: 19, failed: 10 },
          trend: [null, null, null, null, null, 0.9, null],
        },
      ]);
      expect(lists[1].rows.map((row) => [row.label, row.value])).toEqual([
        ["<b>Shop</b>", 500],
        ["Site", 19],
        ["m3", 0],
      ]);
      expect(lists[2].rows.map((row) => [row.key, row.count])).toEqual([
        ["m1", 10],
        ["m3", 5],
      ]);
      expect(lists[3]).toMatchObject({
        total: 15,
        rows: [{ key: "down", label: "Down", value: 15 }],
      });
    });

    it("asks for the names of a dimension once, and survives its failure", async () => {
      const { alepha, datasets, service, names } = await boot();
      await datasets.probes.record({
        at: at("12-22"),
        monitor: "m1",
        result: "up",
        count: 1,
        up: 1,
        latency: 1,
      });
      const ask = () =>
        service.read("uptime_probes", {
          range: "7d",
          where: { monitor: ["m1", "gone"] },
          lists: [
            { by: "monitor", metric: "uptime", limit: 8 },
            { by: "monitor", metric: "latency", limit: 8 },
          ],
        });

      const named = await ask();
      expect(names.asked).toEqual([["m1", "gone"]]);
      expect(named.filters).toEqual([
        { by: "monitor", key: "m1", label: "Site" },
        { by: "monitor", key: "gone", label: "gone" },
      ]);

      names.fails = true;
      const raw = await ask();
      expect(raw.lists[0].rows[0]).toMatchObject({ label: "m1", value: 1 });
      const logs = alepha.inject(MemoryDestinationProvider).logs;
      expect(
        logs.some((log) => log.message.includes("Could not name the values")),
      ).toBe(true);
    });

    it("keeps every value in the list of the dimension filtered on", async () => {
      const { datasets, service } = await boot();
      await datasets.orders.recordMany([
        { at: at("12-22"), shop: "a", page: "/", count: 5 },
        { at: at("12-22"), shop: "a", page: "/buy", count: 1 },
        { at: at("12-22"), shop: "b", page: "/", count: 3 },
      ]);
      const result = await service.read("orders", {
        range: "7d",
        where: { shop: ["b"] },
        metrics: ["count"],
        lists: [
          { by: "shop", metric: "count", limit: 8 },
          { by: "page", metric: "count", limit: 8 },
          { by: "shop", metric: "count", limit: 8, narrow: true },
        ],
      });

      expect(result.metrics[0].value).toBe(3);
      expect(result.lists[2].rows.map((row) => row.key)).toEqual(["b"]);
      expect(result.lists[0].rows.map((row) => [row.key, row.value])).toEqual([
        ["a", 6],
        ["b", 3],
      ]);
      expect(result.lists[0].total).toBe(9);
      expect(result.lists[1].rows.map((row) => [row.key, row.value])).toEqual([
        ["/", 3],
      ]);
    });

    it("alerts on the last two hours, whatever the period and the filters", async () => {
      const { datasets, service } = await boot();
      const probe = (monitor: string, hour: number, up: number) => ({
        at: at("12-23", hour),
        monitor,
        result: up ? "up" : "down",
        count: 10,
        up,
        latency: 0,
      });
      await datasets.probes.recordMany([
        probe("m1", 9, 0),
        probe("m1", 18, 10),
        probe("m2", 18, 1),
        probe("m3", 9, 0),
      ]);
      const { alert } = await service.read("uptime_probes", {
        range: "90d",
        where: { monitor: ["m1"] },
        alert: true,
      });

      expect(alert?.count).toBe(1);
      expect(alert?.values.find((it) => it.key === "m2")).toEqual({
        key: "m2",
        label: "<b>Shop</b>",
        value: 0.1,
        firing: true,
      });
      expect(alert?.values.some((it) => it.key === "m3")).toBe(false);
    });

    it("counts a visitor once over the period, and filters on a boolean", async () => {
      const { datasets, service } = await boot();
      await datasets.visits.append([
        { at: at("12-01"), app: "a", session: "s0", member: false, views: 1 },
        ...days(10, 22).map((day) => ({
          at: at(day),
          app: "a",
          session: "s1",
          country: "FR",
          member: true,
          views: 2,
        })),
        { at: at("12-22"), app: "a", session: "s2", member: false, views: 1 },
      ]);
      const result = await service.read("visits", {
        range: "7d",
        metrics: ["visitors", "views"],
        series: "visitors",
        lists: [
          { by: "country", metric: "visitors", limit: 8 },
          { by: "member", metric: "views", limit: 8 },
        ],
      });

      expect(result.metrics).toEqual([
        { key: "visitors", value: 2, change: 1 },
        { key: "views", value: 13, change: 1 / 12 },
      ]);
      expect(result.series?.values).toEqual([1, 1, 1, 1, 1, 2, 0]);
      expect(
        result.lists[0].rows.map((it) => [it.key, it.label]),
      ).toContainEqual([null, null]);
      expect(result.lists[1].rows.map((it) => it.label)).toEqual(["Yes", "No"]);

      const members = await service.read("visits", {
        range: "7d",
        where: { member: ["true"] },
        metrics: ["visitors"],
      });
      expect(members.metrics[0].value).toBe(1);
    });

    it("reads the filters over the same dimensions in one query, with the same figures", async () => {
      const { alepha, datasets, service } = await boot();
      const rows = ["12-10", "12-14", "12-21", "12-23"].flatMap((day, d) =>
        ["lcp", "inp", "cls", "ttfb"].flatMap((metric, m) =>
          ["/", "/a"].flatMap((path, p) =>
            [0, 1, 2, 3, 4].map((bucket) => ({
              at: at(day),
              path,
              metric,
              bucket,
              samples: 1 + ((d * 7 + m * 5 + p * 3 + bucket * 2) % 9),
            })),
          ),
        ),
      );
      await datasets.speeds.recordMany(rows);
      const share = (metric: string, good: number[], path?: string) => {
        const read = rows.filter(
          (row) =>
            row.at >= at("12-17", 0) &&
            row.metric === metric &&
            (path === undefined || row.path === path),
        );
        const sum = (of: typeof rows) =>
          of.reduce((total, row) => total + row.samples, 0);
        return sum(read.filter((row) => good.includes(row.bucket))) / sum(read);
      };
      const admin = alepha.inject(CountingAdminService);
      admin.queries = [];

      const result = await service.read("speeds", {
        range: "7d",
        metrics: ["lcp", "inp", "cls"],
        series: "lcp",
        lists: [
          { by: "path", metric: "lcp", metrics: ["inp", "cls"], limit: 8 },
        ],
      });

      expect(result.metrics.map((it) => it.value)).toEqual([
        share("lcp", [0, 1]),
        share("inp", [0]),
        share("cls", [0, 1, 2]),
      ]);
      expect(result.series?.values.filter((it) => it !== null)).toHaveLength(2);
      for (const row of result.lists[0].rows) {
        const path = String(row.key);
        expect(row.value).toBe(share("lcp", [0, 1], path));
        expect(row.values).toEqual({
          inp: share("inp", [0], path),
          cls: share("cls", [0, 1, 2], path),
        });
      }
      expect(result.lists[0].rows).toHaveLength(2);
      // What was recorded, then for the figures and for the list one query
      // for the parts and one for the wholes, and the list's ranking. One per
      // filter made fourteen.
      expect(admin.queries).toHaveLength(6);
      expect(
        admin.queries.every(({ query }) => query.coarsened === false),
      ).toBe(true);
    });

    it("never splits a list by a dimension one of its terms leaves free", async () => {
      const { alepha, datasets, service } = await boot();
      await datasets.speeds.recordMany(
        Array.from({ length: 40 }, (_, bucket) => ({
          at: at("12-22"),
          path: "/",
          metric: "lcp",
          bucket,
          samples: 1,
        })),
      );
      const admin = alepha.inject(CountingAdminService);
      admin.queries = [];
      const result = await service.read("speeds", {
        range: "7d",
        lists: [{ by: "path", metric: "lcp", limit: 8 }],
      });

      expect(result.lists[0].rows[0].value).toBe(2 / 40);
      expect(Math.max(...admin.queries.map((it) => it.rows))).toBe(1);
    });

    it("holds the scope's pin, and refuses an unknown name", async () => {
      const { datasets, service } = await boot();
      await datasets.orders.recordMany([
        { at: at("12-22"), shop: "a", page: "/", count: 5 },
        { at: at("12-22"), shop: "b", page: "/", count: 3 },
      ]);
      const scope = { pin: { shop: "b" } };
      const read = (query: object) =>
        service.read("orders", { range: "7d", ...query }, scope);

      const result = await read({
        metrics: ["count"],
        lists: [{ by: "page", metric: "count", limit: 8 }],
      });
      expect(result.metrics[0].value).toBe(3);
      expect(result.lists[0].total).toBe(3);

      await expect(
        read({ metrics: ["count"], where: { shop: ["a"] } }),
      ).rejects.toThrow(BadRequestError);
      await expect(
        read({ lists: [{ by: "shop", metric: "count", limit: 8 }] }),
      ).rejects.toThrow(BadRequestError);
      await expect(read({ metrics: ["nope"] })).rejects.toThrow(
        BadRequestError,
      );
      await expect(
        read({ lists: [{ by: "page", metric: "nope", limit: 8 }] }),
      ).rejects.toThrow(BadRequestError);
    });
  });
}
