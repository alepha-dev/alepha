import { ProjectAnalytics } from "@lore/core/api";
import { machines, type Project } from "@lore/core/schemas";
import { DeployAnalytics } from "@lore/ship/api";
import { monitors, sigilErrorGroups, sigils } from "@lore/ship/schemas";
import { Alepha, RuntimeRulesProvider, RuntimeViolationRecorder } from "alepha";
import {
  AdminAnalyticsController,
  AdminAnalyticsService,
  type AdminAnalyticsViewQuery,
  AnalyticsProvider,
  AnalyticsViewService,
  EventLogProvider,
  OrmAnalyticsProvider,
  OrmEventLogProvider,
} from "alepha/api/analytics";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class Repositories {
  machines = $repository(machines);
  monitors = $repository(monitors);
  sigils = $repository(sigils);
  groups = $repository(sigilErrorGroups);
}

/**
 * The admin analytics page over Lore's own datasets (#Q6251): what an admin
 * reads is a name, never the id a dataset is keyed by.
 */
describe("Lore admin analytics views", () => {
  let alepha: Alepha;
  let repos: Repositories;
  let project: Project;
  let violations: RuntimeViolationRecorder;

  beforeEach(async () => {
    alepha = Alepha.create({ env: { DATABASE_URL: ":memory:" } });
    alepha.with(AlephaOrm);
    // The tables production reads; a test reads memory by default.
    alepha.with({ provide: AnalyticsProvider, use: OrmAnalyticsProvider });
    alepha.with({ provide: EventLogProvider, use: OrmEventLogProvider });
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    alepha.inject(TestEntityRepositories);
    violations = alepha.inject(RuntimeViolationRecorder);
    alepha.inject(RuntimeRulesProvider).options.coldStart = false;
    repos = alepha.inject(Repositories);
    await alepha.start();
    project = await createTestProject(alepha, { title: "Acme" });
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const read = async (
    dataset: string,
    by: string,
    query: Partial<AdminAnalyticsViewQuery> & { metric: string },
  ) => {
    const { metric, ...rest } = query;
    const result = await alepha.inject(AnalyticsViewService).read(dataset, {
      range: "today",
      lists: [{ by, metric, limit: 8 }],
      ...rest,
    });
    return {
      ...result,
      rows: result.lists[0].rows.map((row) => [row.label, row.value]),
    };
  };

  it("names a project and a person, and keeps the words and the ids it cannot name", async () => {
    const { activity } = alepha.inject(ProjectAnalytics);
    const row = {
      project: String(project.id),
      type: "quest",
      action: "complete",
      channel: "mcp",
    };
    await activity.recordMany([
      { ...row, actor: "system", count: 3 },
      { ...row, project: "999999", actor: "system", count: 1 },
    ]);

    expect(
      (await read("project_activity", "project", { metric: "completed" })).rows,
    ).toEqual([
      ["Acme", 3],
      ["999999", 1],
    ]);
    expect(
      (await read("project_activity", "actor", { metric: "events" })).rows,
    ).toEqual([["Lore", 4]]);
  });

  it("names a monitor with its project, and says which one is down", async () => {
    const monitor = async (name: string) =>
      await repos.monitors.create({
        projectId: project.id,
        name,
        kind: "http",
        target: "https://acme.example",
        statusSince: "2026-12-01T00:00:00.000Z",
        nextCheckAt: "2026-12-01T00:00:00.000Z",
      });
    const site = await monitor("Site");
    const api = await monitor("API");
    await alepha.inject(DeployAnalytics).probes.recordMany([
      { monitorId: site.id, result: "up", count: 4, up: 4, latencyMs: 400 },
      { monitorId: api.id, result: "timeout", count: 4, up: 0, latencyMs: 0 },
    ]);

    const result = await read("uptime_probes", "monitorId", {
      metric: "uptime",
      metrics: ["uptime", "failed"],
      alert: true,
    });
    expect(result.rows).toEqual([
      ["API (Acme)", 0],
      ["Site (Acme)", 1],
    ]);
    expect(result.metrics.map((it) => it.value)).toEqual([0.5, 4]);
    expect(result.alert?.count).toBe(1);
    expect(
      result.alert?.values.filter((it) => it.firing).map((it) => it.label),
    ).toEqual(["API (Acme)"]);
  });

  it("times a monitor by its passing checks, and has no time for an outage (#Q6557)", async () => {
    const time = alepha.inject(DateTimeProvider);
    const now = Date.parse("2026-12-23T18:30:00.000Z");
    time.pause();
    await time.travel(now - time.nowMillis());
    const monitor = async (name: string) =>
      (
        await repos.monitors.create({
          projectId: project.id,
          name,
          kind: "http",
          target: "https://acme.example",
          statusSince: "2026-12-01T00:00:00.000Z",
          nextCheckAt: "2026-12-01T00:00:00.000Z",
        })
      ).id;
    const site = await monitor("Site");
    const api = await monitor("API");
    const down = await monitor("Down");
    const passed = { result: "up", count: 4, up: 4 };
    const failed = { result: "timeout", count: 4, up: 0, latencyMs: 0 };
    await alepha.inject(DeployAnalytics).probes.recordMany([
      // Up at 14:00, half down at 15:00, down at 16:00.
      { ...passed, hour: "2026-12-23T14", monitorId: site, latencyMs: 400 },
      { ...passed, hour: "2026-12-23T15", monitorId: site, latencyMs: 800 },
      { ...failed, hour: "2026-12-23T15", monitorId: site },
      { ...failed, hour: "2026-12-23T16", monitorId: site },
      { ...passed, hour: "2026-12-23T14", monitorId: api, latencyMs: 480 },
      { ...failed, hour: "2026-12-23T16", monitorId: down },
    ]);

    const result = await read("uptime_probes", "monitorId", {
      metric: "latency",
      metrics: ["latency"],
      series: "latency",
    });
    // Slowest first, and no row for the monitor that never answered.
    expect(result.rows).toEqual([
      ["Site (Acme)", 150],
      ["API (Acme)", 120],
    ]);
    expect(result.metrics[0].value).toBe(140);
    const hour = (at: string) =>
      result.series?.values[result.buckets.indexOf(at)];
    expect(hour("2026-12-23T14")).toBe(110);
    expect(hour("2026-12-23T15")).toBe(200);
    expect(hour("2026-12-23T16")).toBeNull();
  });

  it("counts a slow check as passed, never among the failed ones (#Q6560)", async () => {
    const monitor = await repos.monitors.create({
      projectId: project.id,
      name: "Site",
      kind: "http",
      target: "https://acme.example",
      statusSince: "2026-12-01T00:00:00.000Z",
      nextCheckAt: "2026-12-01T00:00:00.000Z",
    });
    const row = { monitorId: monitor.id };
    await alepha.inject(DeployAnalytics).probes.recordMany([
      { ...row, result: "up", count: 4, up: 4, latencyMs: 400 },
      { ...row, result: "latency", count: 3, up: 3, latencyMs: 9000 },
      { ...row, result: "status", count: 1, up: 0, latencyMs: 0 },
    ]);

    const failed = await read("uptime_probes", "monitorId", {
      metric: "failed",
      metrics: ["uptime", "failed"],
    });
    expect(failed.metrics.map((it) => it.value)).toEqual([7 / 8, 1]);
    expect(failed.rows).toEqual([["Site (Acme)", 1]]);
  });

  it("has no response time for a push monitor, and leaves it out of the others' (#Q6561)", async () => {
    const monitor = async (name: string, kind: "http" | "push") =>
      (
        await repos.monitors.create({
          projectId: project.id,
          name,
          kind,
          target: kind === "http" ? "https://acme.example" : "",
          statusSince: "2026-12-01T00:00:00.000Z",
          nextCheckAt: "2026-12-01T00:00:00.000Z",
        })
      ).id;
    const site = await monitor("Site", "http");
    const backup = await monitor("Backup", "push");
    const passed = { result: "up", count: 4, up: 4 };
    await alepha.inject(DeployAnalytics).probes.recordMany([
      { ...passed, monitorId: site, latencyMs: 400 },
      { ...passed, monitorId: backup, prober: "push", latencyMs: 0 },
      // A push that did not come.
      {
        monitorId: backup,
        prober: "push",
        result: "timeout",
        count: 4,
        up: 0,
        latencyMs: 0,
      },
    ]);

    const slowest = await read("uptime_probes", "monitorId", {
      metric: "latency",
      metrics: ["uptime", "latency", "failed"],
      series: "latency",
    });
    expect(slowest.rows).toEqual([["Site (Acme)", 100]]);
    expect(slowest.metrics.map((it) => it.value)).toEqual([8 / 12, 100, 4]);
    expect(slowest.series?.values.filter((it) => it !== null)).toEqual([100]);

    // Beside its uptime, a push monitor has a row and no time in it.
    const { lists } = await alepha
      .inject(AnalyticsViewService)
      .read("uptime_probes", {
        range: "today",
        lists: [
          {
            by: "monitorId",
            metric: "uptime",
            metrics: ["latency"],
            limit: 8,
          },
        ],
      });
    expect(
      Object.fromEntries(
        lists[0].rows.map((row) => [row.label, row.values?.latency]),
      ),
    ).toEqual({ "Site (Acme)": 100, "Backup (Acme)": null });
  });

  it("names an app and an error, and reads people apart from bots", async () => {
    const sigil = await repos.sigils.create({
      projectId: project.id,
      name: "web/production",
      tokenHash: "hash",
      tokenPrefix: "sg_test",
      kinds: ["errors", "beacon"],
      createdBy: project.createdBy,
    });
    await repos.groups.create({
      sigilId: sigil.id,
      fingerprint: "f1",
      name: "TypeError",
      message: "x is not a function",
      stackSample: "",
      sourceUrl: "",
      firstSeenAt: "2026-12-01T00:00:00.000Z",
      lastSeenAt: "2026-12-01T00:00:00.000Z",
    });
    const ship = alepha.inject(DeployAnalytics);
    await ship.errors.record({
      sigilId: sigil.id,
      origin: "server",
      fingerprint: "f1",
      count: 2,
    });
    const visit = {
      sigilId: sigil.id,
      visitId: crypto.randomUUID(),
      path: "/",
      country: "FR",
      device: "desktop",
      browser: "chrome",
      os: "macos",
      referrer: "direct",
      campaign: "none",
      auth: "anon",
      engaged: 1,
    };
    await ship.pageviews.append([
      { ...visit, sessionId: crypto.randomUUID(), traffic: "human", views: 2 },
      { ...visit, sessionId: crypto.randomUUID(), traffic: "bot", views: 9 },
    ]);

    expect(
      (await read("sigil_errors", "fingerprint", { metric: "errors" })).rows,
    ).toEqual([["TypeError: x is not a function", 2]]);
    const visitors = await read("sigil_pageviews", "sigilId", {
      metric: "visitors",
      metrics: ["visitors", "views", "engaged", "bots"],
    });
    expect(visitors.rows).toEqual([["web/production (Acme)", 1]]);
    expect(visitors.metrics.map((it) => [it.key, it.value])).toEqual([
      ["visitors", 1],
      ["views", 2],
      ["engaged", 0.5],
      ["bots", 9],
    ]);
  });

  it("reads a machine's gauges as percentages, by its label", async () => {
    const machine = await repos.machines.create({
      projectId: project.id,
      createdBy: project.createdBy,
      slug: "box",
      label: "Big box",
    });
    await alepha.inject(ProjectAnalytics).machineGauges.recordMany(
      [90, 96].map((disk) => ({
        machineId: machine.id,
        cpu: 40,
        cpuSamples: 1,
        disk,
        diskSamples: 1,
      })),
    );

    const result = await read("machine_gauges", "machineId", {
      metric: "disk",
      alert: true,
    });
    expect(result.rows).toEqual([["Big box", 0.93]]);
    expect(result.alert).toMatchObject({ count: 1 });
  });

  it("reads the share of page loads and of requests that were fast", async () => {
    const sigilId = (
      await repos.sigils.create({
        projectId: project.id,
        name: "web/production",
        tokenHash: "hash",
        tokenPrefix: "sg_test",
        kinds: ["vitals"],
        createdBy: project.createdBy,
      })
    ).id;
    const ship = alepha.inject(DeployAnalytics);
    await ship.vitals.recordMany([
      { sigilId, metric: "lcp", path: "/", bucket: 2, samples: 3 },
      { sigilId, metric: "lcp", path: "/", bucket: 3, samples: 1 },
      { sigilId, metric: "inp", path: "/", bucket: 6, samples: 8 },
    ]);
    const request = { sigilId, route: "/", method: "GET" };
    await ship.requests.recordMany([
      { ...request, status: "2xx", bucket: 2, samples: 6 },
      { ...request, status: "4xx", bucket: 3, samples: 2 },
    ]);
    await ship.requests.flush();

    const vitals = await read("sigil_vitals", "path", {
      metric: "lcp",
      metrics: ["lcp", "inp", "cls"],
    });
    expect(vitals.metrics.map((it) => it.value)).toEqual([0.75, 0, null]);
    const requests = await read("sigil_requests", "route", {
      metric: "fast",
      metrics: ["requests", "fast", "clientErrors", "serverErrors"],
    });
    expect(requests.metrics.map((it) => it.value)).toEqual([8, 0.75, 0.25, 0]);
  });

  /**
   * The request `AnalyticsTopicView` sends when the page of a dataset opens
   * (#Q6380): Page speed read its tables 17 times, Errors 11, Uptime 10 and a
   * probe. Those three hold to the default limit, the others to the action's:
   * Visitors lists nine dimensions, a query each.
   */
  const recordBothPeriods = async () => {
    const { id: sigilId } = await repos.sigils.create({
      projectId: project.id,
      name: "web/production",
      tokenHash: "hash",
      tokenPrefix: "sg_test",
      kinds: ["errors", "beacon", "vitals"],
      createdBy: project.createdBy,
    });
    const { id: monitorId } = await repos.monitors.create({
      projectId: project.id,
      name: "Site",
      kind: "http",
      target: "https://acme.example",
      statusSince: "2026-12-01T00:00:00.000Z",
      nextCheckAt: "2026-12-01T00:00:00.000Z",
    });
    const ship = alepha.inject(DeployAnalytics);
    // Mid-afternoon: just after midnight UTC, no hour of the day is over yet
    // and "today" compares with nothing.
    const time = alepha.inject(DateTimeProvider);
    const now = Date.parse("2026-12-23T18:30:00.000Z");
    time.pause();
    await time.travel(now - time.nowMillis());
    // Every hour of three days, so no hole keeps the hourly page from
    // comparing, then every day back to before the longest comparison.
    const instants = [
      ...Array.from({ length: 72 }, (_, hour) => now - hour * 3_600_000),
      ...Array.from({ length: 190 }, (_, day) => now - day * 86_400_000),
    ];
    // By bucket: a reading dated past the hot window would be dropped.
    const hours = [
      ...new Set(instants.map((at) => new Date(at).toISOString().slice(0, 13))),
    ];
    await ship.vitals.recordMany(
      hours.map((hour) => ({
        hour,
        sigilId,
        metric: "lcp",
        path: "/",
        bucket: 1,
        samples: 1,
      })),
    );
    await ship.errors.recordMany(
      hours.map((hour) => ({
        hour,
        sigilId,
        origin: "server",
        fingerprint: "f1",
        count: 1,
      })),
    );
    await ship.probes.recordMany(
      hours.map((hour) => ({
        hour,
        monitorId,
        result: "up",
        count: 1,
        up: 1,
        latencyMs: 9,
      })),
    );
    await ship.pageviews.append(
      instants.map((at) => ({
        at,
        sigilId,
        sessionId: crypto.randomUUID(),
        visitId: crypto.randomUUID(),
        path: "/",
        country: "FR",
        device: "desktop",
        browser: "chrome",
        os: "macos",
        referrer: "direct",
        campaign: "none",
        traffic: "human",
        auth: "anon",
        views: 1,
        engaged: 1,
      })),
    );
  };

  it.each(["today", "7d", "30d", "90d"] as const)(
    "opens the page of every dataset with no repeated query: %s",
    async (range) => {
      await recordBothPeriods();
      const rules = alepha.inject(RuntimeRulesProvider);
      const { rules: overrides } = alepha.inject(AdminAnalyticsController)
        .readView.options;
      const strict = ["sigil_vitals", "sigil_errors", "uptime_probes"];
      const opened: string[] = [];
      for (const dataset of alepha
        .inject(AdminAnalyticsService)
        .listDatasets()) {
        const { view } = dataset;
        if (!view) continue;
        const metrics = view.metrics.map((metric) => metric.key);
        for (const charted of metrics) {
          const answer = await rules.runUnit(
            {
              kind: "request",
              route: `POST /view/${dataset.name}`,
              overrides: strict.includes(dataset.name) ? undefined : overrides,
            },
            () =>
              alepha.inject(AnalyticsViewService).read(dataset.name, {
                range,
                metrics,
                series: charted,
                lists: [
                  ...view.dimensions
                    .filter((it) => it.table)
                    .map((it) => ({
                      by: it.key,
                      metric: metrics[0],
                      metrics: metrics.slice(1),
                      trend: true,
                      limit: 100,
                    })),
                  ...view.dimensions
                    .filter((it) => !it.table)
                    .map((it) => ({ by: it.key, metric: charted, limit: 8 })),
                ],
                alert: view.alert !== undefined,
              }),
          );
          if (strict.includes(dataset.name)) {
            expect(answer.compared).toBe(true);
            if (charted === metrics[0]) {
              expect(answer.lists[0].rows).toHaveLength(1);
            }
          }
        }
        opened.push(dataset.name);
      }

      expect(opened).toEqual(expect.arrayContaining(strict));
      violations.expectNone("db.repeated-query");
    },
  );
});
