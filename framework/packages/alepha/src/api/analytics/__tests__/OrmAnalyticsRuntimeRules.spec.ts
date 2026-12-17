import {
  Alepha,
  RuntimeRulesProvider,
  RuntimeViolationRecorder,
  z,
} from "alepha";
import { AlephaOrm, ormRulesOptions } from "alepha/orm";
import { describe, it } from "vitest";

import { $analytics } from "../primitives/$analytics.ts";
import { $eventLog } from "../primitives/$eventLog.ts";
import { AnalyticsProvider } from "../providers/AnalyticsProvider.ts";
import { EventLogProvider } from "../providers/EventLogProvider.ts";
import { OrmAnalyticsProvider } from "../providers/OrmAnalyticsProvider.ts";
import { OrmEventLogProvider } from "../providers/OrmEventLogProvider.ts";

const makeDataset = (name: string) =>
  $analytics({
    name,
    index: "app",
    dimensions: z.object({ app: z.text() }),
    measures: z.object({ count: z.integer() }),
    slots: { dimensions: ["app"], measures: ["count"] },
    retention: { hot: "60d", rollup: "day", cold: "400d" },
  });

const makeLog = (name: string) =>
  $eventLog({
    name,
    index: "app",
    schema: z.object({ app: z.text(), path: z.text(), views: z.integer() }),
    keep: "90d",
  });

describe("OrmAnalyticsProvider and OrmEventLogProvider runtime rules (#Q5396)", () => {
  class App {
    d1 = makeDataset("ds_one");
    d2 = makeDataset("ds_two");
    d3 = makeDataset("ds_three");
    d4 = makeDataset("ds_four");
    d5 = makeDataset("ds_five");
    d6 = makeDataset("ds_six");
    l1 = makeLog("ev_one");
    l2 = makeLog("ev_two");

    async readDashboard() {
      const q = { since: "2026-08-01", select: { count: "sum" as const } };
      await this.d1.query(q);
      await this.d2.query(q);
      await this.d3.query(q);
      await this.d4.query(q);
      await this.d5.query(q);
      await this.d6.query(q);
      await this.l1.query({
        since: "2026-08-01",
        select: { views: { sum: "views" } },
      });
      await this.l2.query({
        since: "2026-08-01",
        select: { views: { sum: "views" } },
      });
    }

    async callerA(times: number) {
      for (let i = 0; i < times; i++) {
        await this.d1.query({
          since: "2026-08-01",
          where: { app: `a-${i}` },
          select: { count: "sum" },
        });
      }
    }

    async callerB(times: number) {
      for (let i = 0; i < times; i++) {
        await this.d1.query({
          since: "2026-08-01",
          where: { app: `b-${i}` },
          select: { count: "sum" },
        });
      }
    }

    async loopAnalytics(times: number) {
      for (let i = 0; i < times; i++) {
        await this.d1.query({
          since: "2026-08-01",
          where: { app: `app-${i}` },
          select: { count: "sum" },
        });
      }
    }

    async loopEventLog(times: number) {
      for (let i = 0; i < times; i++) {
        await this.l1.query({
          since: "2026-08-01",
          where: { app: `app-${i}` },
          select: { views: { sum: "views" } },
        });
      }
    }
  }

  const setup = async () => {
    const alepha = Alepha.create({
      env: { DATABASE_URL: "sqlite://:memory:", LOG_LEVEL: "error" },
    })
      .with(AlephaOrm)
      .with({ provide: AnalyticsProvider, use: OrmAnalyticsProvider })
      .with({ provide: EventLogProvider, use: OrmEventLogProvider });
    const app = alepha.inject(App);
    const violations = alepha.inject(RuntimeViolationRecorder);
    const runtimeRules = alepha.inject(RuntimeRulesProvider);
    runtimeRules.options.coldStart = false;
    alepha.store.mut(ormRulesOptions, (current) => ({
      ...current,
      "db.repeated-query": { ...current["db.repeated-query"], limit: 10 },
      "db.slow-query": { ...current["db.slow-query"], enabled: false },
      "db.too-many-queries": {
        ...current["db.too-many-queries"],
        enabled: false,
      },
      "db.unbounded-read": { ...current["db.unbounded-read"], enabled: false },
    }));
    await alepha.start();
    return { alepha, app, violations, runtimeRules };
  };

  it("raises no db.repeated-query across >10 distinct $analytics and $eventLog reads", async ({
    expect,
  }) => {
    const { alepha, app, violations, runtimeRules } = await setup();
    try {
      await runtimeRules.runUnit(
        { kind: "request", route: "POST /api/dashboard/values" },
        () => app.readDashboard(),
      );
      violations.expectNone("db.repeated-query");
      violations.expectNone();

      // Two distinct callers querying the same dataset 6 times each (12 > limit 10)
      // must also stay separate and raise no db.repeated-query.
      await runtimeRules.runUnit(
        { kind: "request", route: "POST /api/dashboard/values" },
        async () => {
          await app.callerA(6);
          await app.callerB(6);
        },
      );
      violations.expectNone();
      expect(true).toBe(true);
    } finally {
      await alepha.stop();
    }
  });

  it("attributes a loop on $analytics.query to the dataset tier table and app caller", async ({
    expect,
  }) => {
    const { alepha, app, violations, runtimeRules } = await setup();
    try {
      await runtimeRules.runUnit(
        { kind: "request", route: "POST /api/dashboard/values" },
        () => app.loopAnalytics(11),
      );
      const list = violations.of("db.repeated-query");
      expect(list.length).toBeGreaterThanOrEqual(1);
      for (const violation of list) {
        expect(violation.context.op).toBe("select");
        expect(violation.context.table).toMatch(/^analytics_ds_one_/);
        expect(violation.stack).toContain("loopAnalytics");
        expect(violation.stack).not.toContain("OrmAnalyticsProvider.readOne");
      }
    } finally {
      await alepha.stop();
    }
  });

  it("attributes a loop on $eventLog.query to the event log table and app caller", async ({
    expect,
  }) => {
    const { alepha, app, violations, runtimeRules } = await setup();
    try {
      await runtimeRules.runUnit(
        { kind: "request", route: "POST /api/dashboard/values" },
        () => app.loopEventLog(11),
      );
      const violation = violations.expectOne("db.repeated-query");
      expect(violation.context).toEqual({
        op: "select",
        table: "analytics_ev_one_events",
      });
      expect(violation.stack).toContain("loopEventLog");
      expect(violation.stack).not.toContain("OrmEventLogProvider");
      expect(violation.stack).not.toContain("readEventLog");
    } finally {
      await alepha.stop();
    }
  });
});
