import { ProjectAnalytics } from "@lore/core/api";
import { machines, type Project } from "@lore/core/schemas";
import { DeployAnalytics } from "@lore/ship/api";
import { monitors, sigilErrorGroups, sigils } from "@lore/ship/schemas";
import { Alepha } from "alepha";
import {
  type AdminAnalyticsViewQuery,
  AnalyticsViewService,
} from "alepha/api/analytics";
import { AlephaApiUsers } from "alepha/api/users";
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

  beforeEach(async () => {
    alepha = Alepha.create({ env: { DATABASE_URL: ":memory:" } });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    alepha.inject(TestEntityRepositories);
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
});
