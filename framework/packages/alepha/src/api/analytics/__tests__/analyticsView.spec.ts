import { Alepha, AlephaError, z } from "alepha";
import { NotFoundError } from "alepha/server";
import { describe, expect, it } from "vitest";

import {
  $analytics,
  $eventLog,
  AdminAnalyticsService,
  type AnalyticsView,
} from "../index.ts";

const uptimeView: AnalyticsView = {
  title: "Uptime",
  unit: "up",
  metrics: {
    uptime: {
      label: "Uptime",
      value: "up",
      per: "count",
      format: "percent",
      rank: "lowest",
    },
    failed: {
      label: "Failed checks",
      value: { measure: "count", where: { result: { inArray: ["down"] } } },
    },
  },
  dimensions: {
    monitor: { label: "Monitor", resolve: () => ({ m1: "Site" }), table: true },
    result: { label: "Result", values: { up: "Up" } },
  },
  alert: { metric: "uptime", by: "monitor", below: 0.5, label: "down" },
};

const uptime = (view?: AnalyticsView | false) => {
  class Uptime {
    public readonly probes = $analytics({
      name: "uptime_probes",
      index: "monitor",
      dimensions: z.object({ monitor: z.text(), result: z.text() }),
      measures: z.object({ count: z.number(), up: z.number() }),
      slots: {
        dimensions: ["monitor", "result"],
        measures: ["count", "up"],
      },
      view,
    });
  }
  return Uptime;
};

const service = async (...declarations: Array<new () => object>) => {
  const alepha = Alepha.create();
  for (const declaration of declarations) alepha.inject(declaration);
  const admin = alepha.inject(AdminAnalyticsService);
  await alepha.start();
  return admin;
};

const boot = (view: AnalyticsView) => () =>
  Alepha.create().inject(uptime(view));

describe("analytics view", () => {
  it("publishes a declared view, without its functions and filters", async () => {
    const admin = await service(uptime(uptimeView));

    expect(admin.listDatasets()[0].view).toEqual({
      title: "Uptime",
      unit: "up",
      order: undefined,
      metrics: [
        {
          key: "uptime",
          label: "Uptime",
          format: "percent",
          rank: "lowest",
          rate: true,
        },
        {
          key: "failed",
          label: "Failed checks",
          format: "number",
          rank: "volume",
          rate: false,
        },
      ],
      dimensions: [
        { key: "monitor", label: "Monitor", format: undefined, table: true },
        { key: "result", label: "Result", format: undefined, table: false },
      ],
      top: "monitor",
      alert: { by: "monitor", label: "down", ok: undefined },
    });
  });

  it("derives a view when the dataset declares none", async () => {
    class Doors {
      public readonly gauges = $analytics({
        name: "door_gauges",
        index: "doorId",
        dimensions: z.object({ doorId: z.text(), openedBy: z.text() }),
        measures: z.object({ openings: z.number(), temperature: z.number() }),
        folds: { temperature: ["min", "max"] },
        slots: {
          dimensions: ["doorId", "openedBy"],
          measures: ["openings", "temperature"],
        },
      });
    }
    const view = (await service(Doors)).listDatasets()[0].view;

    expect(view?.title).toBe("Door gauges");
    expect(view?.metrics.map((it) => [it.key, it.label])).toEqual([
      ["openings", "Openings"],
      ["temperature_min", "Temperature (min)"],
      ["temperature_max", "Temperature (max)"],
    ]);
    expect(view?.dimensions.map((it) => it.label)).toEqual([
      "Door id",
      "Opened by",
    ]);
    expect(view?.top).toBe("doorId");
  });

  it("derives a view for an event log: its rows, sums and distinct values", async () => {
    class Traffic {
      public readonly pageviews = $eventLog({
        name: "pageviews",
        index: "app",
        schema: z.object({
          app: z.text(),
          sessionId: z.text(),
          views: z.integer(),
        }),
        keep: "90d",
      });
    }
    const view = (await service(Traffic)).listDatasets()[0].view;

    expect(view?.metrics.map((it) => it.label)).toEqual([
      "Events",
      "App (distinct)",
      "Session id (distinct)",
      "Views",
    ]);
  });

  it("keeps a dataset with view: false off the page, and answers its queries", async () => {
    const admin = await service(uptime(false));

    expect(admin.listDatasets()[0].view).toBeNull();
    expect(() => admin.viewOf("uptime_probes")).toThrow(NotFoundError);
    await expect(
      admin.queryDataset("uptime_probes", {
        since: "2026-01-01",
        select: { count: "sum" },
      }),
    ).resolves.toMatchObject({ rows: [] });
  });

  it("refuses at boot a view naming what the dataset does not declare", () => {
    const { metrics, dimensions } = uptimeView;
    const bad = { label: "Bad", value: "nope" };

    expect(boot({ ...uptimeView, metrics: { ...metrics, bad } })).toThrow(
      "The view of 'uptime_probes' reads 'nope' in 'bad'",
    );
    expect(
      boot({
        ...uptimeView,
        metrics: {
          ...metrics,
          bad: { label: "Bad", value: { measure: "up", fold: "max" } },
        },
      }),
    ).toThrow("asks for 'max' of 'up'");
    expect(
      boot({
        ...uptimeView,
        metrics: {
          ...metrics,
          bad: { label: "Bad", value: { measure: "up", where: { who: "x" } } },
        },
      }),
    ).toThrow("filters 'bad' on 'who'");
    expect(
      boot({
        ...uptimeView,
        dimensions: { ...dimensions, nope: { label: "Nope" } },
      }),
    ).toThrow("names 'nope'");
    expect(boot({ ...uptimeView, top: "nope" })).toThrow("takes its top from");
    expect(boot({ ...uptimeView, metrics: {} })).toThrow("declares no metric");
    expect(
      boot({
        ...uptimeView,
        alert: { metric: "nope", below: 1, label: "down" },
      }),
    ).toThrow("alerts on 'nope'");
    expect(
      boot({
        ...uptimeView,
        alert: { metric: "uptime", label: "down" },
      }),
    ).toThrow("neither 'below' nor 'above'");
    expect(boot({ ...uptimeView, metrics: { "a b": bad } })).toThrow(
      AlephaError,
    );
  });

  it("refuses a view on an unknown column of an event log", () => {
    class Traffic {
      public readonly pageviews = $eventLog({
        name: "pageviews",
        index: "app",
        schema: z.object({ app: z.text() }),
        keep: "90d",
        view: {
          title: "Visitors",
          metrics: { visitors: { label: "Visitors", value: "sessionId" } },
          dimensions: { app: { label: "App" } },
        },
      });
    }
    expect(() => Alepha.create().inject(Traffic)).toThrow(
      "The view of 'pageviews' reads 'sessionId'",
    );
  });

  it("leaves a pinned dimension out of the view, with what depends on it", async () => {
    const admin = await service(uptime(uptimeView));

    const byMonitor = admin.listDatasets({ pin: { monitor: "m1" } })[0].view;
    expect(byMonitor?.dimensions.map((it) => it.key)).toEqual(["result"]);
    expect(byMonitor?.top).toBe("result");
    expect(byMonitor?.alert).toBeUndefined();

    const byResult = admin.listDatasets({ pin: { result: "up" } })[0].view;
    expect(byResult?.metrics.map((it) => it.key)).toEqual(["uptime"]);
  });

  it("answers a dataset the pin cannot narrow as unknown", async () => {
    const admin = await service(uptime(uptimeView));

    expect(() => admin.viewOf("uptime_probes", { pin: { app: "a" } })).toThrow(
      NotFoundError,
    );
  });
});
