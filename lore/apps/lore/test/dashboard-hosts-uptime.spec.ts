import { DashboardMetricRegistry, MachineService } from "@lore/core/api";
import {
  type DashboardCardValue,
  DashboardMetricCatalog,
  type Project,
  machineEvents,
  machineInventories,
  machineProjects,
  machines,
  machineStats,
} from "@lore/core/schemas";
import { DeployAnalytics } from "@lore/ship/api";
import { monitorIncidents, monitors } from "@lore/ship/schemas";
import { Alepha } from "alepha";
import { RankService } from "alepha/api/organizations";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { bootLore } from "./fixtures/bootLore.ts";
import {
  createTestMemberByProjectId,
  createTestProject,
  TestEntityRepositories,
} from "./fixtures/entities.ts";

class ShipRepositories {
  incidents = $repository(monitorIncidents);
  monitors = $repository(monitors);
  machines = $repository(machines);
  machineLoans = $repository(machineProjects);
  machineStats = $repository(machineStats);
  machineInventories = $repository(machineInventories);
  machineEvents = $repository(machineEvents);
}

const token = (id: string): UserAccountToken => ({ id, roles: ["user"] });

/**
 * The Hosts and Uptime cards of the Add card panel (#Q3781): what each
 * lists, and what gates it (Ship, its `uptime` option, `machine:read`).
 */
describe("dashboard hosts and uptime cards", () => {
  let alepha: Alepha;
  let repos: ShipRepositories;
  let entities: TestEntityRepositories;
  let dateTime: DateTimeProvider;

  beforeEach(async () => {
    alepha = Alepha.create({ env: { DATABASE_URL: ":memory:" } });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    bootLore(alepha);
    entities = alepha.inject(TestEntityRepositories);
    repos = alepha.inject(ShipRepositories);
    await alepha.start();
    dateTime = alepha.inject(DateTimeProvider);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const resolve = async (
    project: Project,
    metric: string,
    user: UserAccountToken = token(project.createdBy!),
    filters: Record<string, unknown> = {},
  ): Promise<DashboardCardValue> =>
    (
      await alepha.inject(DashboardMetricRegistry).resolveForProject(
        [
          {
            id: 1,
            metric,
            scope: { kind: "projects", projectIds: [project.id] },
            filters,
            size: 1,
            position: 0,
          },
        ],
        user,
        project,
      )
    )[0]!;

  const machine = async (
    project: Project,
    over: Record<string, unknown> = {},
  ) =>
    await repos.machines.create({
      projectId: project.id,
      createdBy: project.createdBy!,
      slug: `box-${crypto.randomUUID().slice(0, 6)}`,
      ...over,
    });

  it("both are offered in the Add card panel: hosts in core's group, uptime in apps", ({
    expect,
  }) => {
    const catalog = alepha.inject(DashboardMetricCatalog);
    // Hosts are core's since #E166: the card needs no capability.
    expect(catalog.get("hosts")).toMatchObject({
      group: "core",
      boards: ["project"],
      requires: "machine:read",
    });
    expect(catalog.get("hosts")?.needs).toBeUndefined();
    expect(catalog.get("uptime")).toMatchObject({
      group: "apps",
      boards: ["project"],
      needs: { capability: "ship", option: "uptime" },
    });
  });

  describe("hosts", () => {
    it("lists the project's own and lent machines with their state, linking its own machine's console", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const home = await createTestProject(alepha);
      const now = dateTime.nowISOString();
      const own = await machine(project, {
        slug: "alpha",
        connectedAt: now,
        lastSeenAt: now,
      });
      const offline = await machine(project, { slug: "beta" });
      const lent = await machine(home, {
        slug: "gamma",
        connectedAt: now,
        lastSeenAt: now,
      });
      await repos.machineLoans.create({
        machineId: lent.id,
        projectId: project.id,
      });

      const value = await resolve(project, "hosts");

      expect(value.ok).toBe(true);
      expect(value.value).toBe(2);
      expect(value.rows).toEqual([
        {
          id: `machine:${own.id}`,
          title: "alpha",
          badge: "online",
          state: "ok",
          at: now,
          link: {
            route: "machine",
            params: { projectSlug: project.slug, machineSlug: "alpha" },
          },
        },
        {
          id: `machine:${offline.id}`,
          title: "beta",
          badge: "offline",
          state: "bad",
          link: {
            route: "machine",
            params: { projectSlug: project.slug, machineSlug: "beta" },
          },
        },
        // A lent machine's console is its home project's.
        {
          id: `machine:${lent.id}`,
          title: "gamma",
          badge: "online",
          state: "ok",
          at: now,
        },
      ]);
      expect(value.link?.route).toBe("projectSettingsMachines");
    });

    it("lists a machine homed and lent here once, as a home machine (#Q3821)", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const now = dateTime.nowISOString();
      const own = await machine(project, {
        slug: "home-server",
        connectedAt: now,
        lastSeenAt: now,
      });
      // Its home project is also lent it.
      await repos.machineLoans.create({
        machineId: own.id,
        projectId: project.id,
      });

      const value = await resolve(project, "hosts");

      expect((value.rows ?? []).map((row) => row.title)).toEqual([
        "home-server",
      ]);
      expect(value.value).toBe(1);
      expect(value.detail).toEqual({ hosts: 1 });
      expect(value.rows?.[0]?.link).toEqual({
        route: "machine",
        params: { projectSlug: project.slug, machineSlug: "home-server" },
      });
    });

    it("answers noData with no machine", async ({ expect }) => {
      const project = await createTestProject(alepha);
      expect((await resolve(project, "hosts")).empty).toBe("noData");
    });

    it("answers noAccess to a member without machine:read", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      await machine(project, { slug: "alpha" });
      const reader = token(crypto.randomUUID());
      await entities.users.create({ id: reader.id });
      await alepha.context.run(() =>
        alepha.inject(RankService).save(
          project.organizationId!,
          {
            key: "no-hosts",
            name: "No hosts",
            permissions: ["project:read", "app:read"],
          },
          token(project.createdBy!),
        ),
      );
      await createTestMemberByProjectId(alepha, project.id, reader.id, {
        rank: "no-hosts",
      });

      const value = await resolve(project, "hosts", reader);

      expect(value.empty).toBe("noAccess");
      expect(value.rows).toBeUndefined();
    });
  });

  describe("uptime", () => {
    const monitor = (project: Project, name: string, status: string) =>
      repos.monitors.create({
        projectId: project.id,
        name,
        kind: "http",
        target: "https://example.test/health",
        status: status as "up",
        statusSince: dateTime.nowISOString(),
        nextCheckAt: dateTime.nowISOString(),
      });

    it("lists each monitor with its state, down first, linking its monitor", async ({
      expect,
    }) => {
      // `uptime` is off unless turned on, so the spec turns it on.
      const project = await createTestProject(alepha, {
        capabilities: [
          { key: "plan" },
          { key: "ship", options: { track: true, uptime: true } },
        ],
      });
      const site = await monitor(project, "Site", "up");
      await monitor(project, "Api", "down");

      const value = await resolve(project, "uptime");

      expect(value).toMatchObject({ ok: true, value: 1 });
      expect(
        (value.rows ?? []).map((row) => [row.title, row.badge, row.state]),
      ).toEqual([
        ["Api", "down", "bad"],
        ["Site", "up", "ok"],
      ]);
      expect(value.rows?.[1]?.link).toEqual({
        route: "projectMonitor",
        params: { projectSlug: project.slug, monitorId: site.id },
      });
      // Nothing measured yet: no bar rather than an empty one reading 0%.
      expect(value.rows?.[1]?.progress).toBeUndefined();
    });

    it("answers noData once Ship's uptime option is off", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha, {
        capabilities: [
          { key: "plan" },
          { key: "ship", options: { uptime: false } },
        ],
      });
      await monitor(project, "Site", "up");

      const value = await resolve(project, "uptime");

      expect(value.empty).toBe("noData");
      expect(value.rows).toBeUndefined();
    });
  });
  describe("host usage and watched units (#Q4425)", () => {
    it("hostStats reads a machine's last gauges and their daily means, as a percent but for the load", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const box = await machine(project, { slug: "alpha" });
      const now = dateTime.nowMillis();
      const at = (hoursAgo: number) =>
        new Date(now - hoursAgo * 3600_000).toISOString();
      const service = alepha.inject(MachineService);
      await service.recordStats(box, {
        type: "stats",
        at: at(2),
        gauges: { "cpu.percent": 20, "disk.percent": 40, "load.1": 0.2 },
      });
      await service.recordStats(box, {
        type: "stats",
        at: at(1),
        gauges: { "cpu.percent": 40, "disk.percent": 42.5, "load.1": 0.4 },
      });

      const cpu = await resolve(project, "hostStats", undefined, {
        host: "alpha",
      });
      expect(cpu).toMatchObject({
        ok: true,
        value: 40,
        unit: "percent",
        detail: {
          host: "alpha",
          measure: "cpu",
          subtitle: "cpu",
          collecting: true,
        },
        link: {
          route: "machine",
          params: { projectSlug: project.slug, machineSlug: "alpha" },
        },
      });
      expect(cpu.series?.at(-1)?.value).toBeGreaterThan(0);
      const disk = await resolve(project, "hostStats", undefined, {
        host: "alpha",
        measure: "disk",
      });
      expect(disk.value).toBe(42.5);
      const load = await resolve(project, "hostStats", undefined, {
        measure: "load",
      });
      expect(load.value).toBe(0.4);
      expect(load.unit).toBeUndefined();
    });

    it("hostStats draws a daily mean for every day the hourly roll-up holds, past the raw frames Lore keeps (#Q5303)", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const box = await machine(project, { slug: "alpha" });
      const service = alepha.inject(MachineService);
      const now = dateTime.nowMillis();
      // Three days at one frame every two minutes: 2160 frames, more than
      // the 1440 raw ones kept. Each frame's CPU is its UTC day of month, so
      // a day's mean is that day.
      const frames = (3 * 24 * 60) / 2;
      expect(frames).toBeGreaterThan(MachineService.KEEP_STATS);
      for (let i = frames; i >= 1; i--) {
        const at = new Date(now - i * 120_000).toISOString();
        await service.recordStats(box, {
          type: "stats",
          at,
          gauges: { "cpu.percent": Number(at.slice(8, 10)) },
        });
      }
      expect(await repos.machineStats.count({})).toBe(
        MachineService.KEEP_STATS,
      );

      const cpu = await resolve(project, "hostStats", undefined, {
        host: "alpha",
      });

      const days = [
        ...new Set(
          Array.from({ length: frames }, (_, k) =>
            new Date(now - (frames - k) * 120_000).toISOString().slice(0, 10),
          ),
        ),
      ];
      expect(days.length).toBeGreaterThanOrEqual(3);
      expect(cpu.series).toEqual(
        days.map((day) => ({ at: day, value: Number(day.slice(8, 10)) })),
      );
    });

    it("hostUnits lists the units a machine watches, in their last reported state", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const box = await machine(project, {
        config: {
          metrics: {
            units: ["api.service", "docker.service", "caddy.service"],
          },
        },
      });
      for (const [eventId, unit, from, to] of [
        ["e1", "api.service", "active", "activating"],
        ["e2", "docker.service", "activating", "active"],
      ] as const)
        await repos.machineEvents.create({
          machineId: box.id,
          eventId,
          kind: "unit.changed",
          at: dateTime.nowISOString(),
          data: { unit, from, to },
        });

      const value = await resolve(project, "hostUnits");

      expect(value.ok).toBe(true);
      expect(value.value).toBe(1);
      expect(value.rows?.map((row) => [row.id, row.meta, row.state])).toEqual([
        ["api.service", "activating", "warn"],
        ["docker.service", "active", "ok"],
        ["caddy.service", "unknown", "warn"],
      ]);
    });
  });

  describe("certificates and incidents (#Q4426)", () => {
    const uptimeProject = () =>
      createTestProject(alepha, {
        capabilities: [
          { key: "plan" },
          { key: "ship", options: { track: true, uptime: true } },
        ],
      });

    it("certExpiry lists days left, amber inside the warning window", async ({
      expect,
    }) => {
      const project = await uptimeProject();
      const inDays = (days: number) =>
        new Date(
          dateTime.nowMillis() + days * 24 * 3600_000 + 60_000,
        ).toISOString();
      for (const [name, days] of [
        ["Api cert", 60],
        ["Old cert", 5],
      ] as const)
        await repos.monitors.create({
          projectId: project.id,
          name,
          kind: "cert",
          target: "example.test:443",
          statusSince: dateTime.nowISOString(),
          nextCheckAt: dateTime.nowISOString(),
          certExpiresAt: inDays(days),
        });
      const value = await resolve(project, "certExpiry");
      expect(value.value).toBe(5);
      expect(
        (value.rows ?? []).map((row) => [row.title, row.value, row.state]),
      ).toEqual([
        ["Old cert", 5, "warn"],
        ["Api cert", 60, "ok"],
      ]);
    });

    it("certExpiry also lists the certificates Caddy holds on the project's machines (#Q4441)", async ({
      expect,
    }) => {
      const project = await uptimeProject();
      const inDays = (days: number) =>
        new Date(
          dateTime.nowMillis() + days * 24 * 3600_000 + 60_000,
        ).toISOString();
      const now = dateTime.nowISOString();
      await repos.monitors.create({
        projectId: project.id,
        name: "Api cert",
        kind: "cert",
        target: "example.test:443",
        statusSince: now,
        nextCheckAt: now,
        certExpiresAt: inDays(30),
      });
      const box = await machine(project, { slug: "edge" });
      await repos.machineInventories.create({
        machineId: box.id,
        at: now,
        data: {
          ingress: {
            mode: "caddy",
            certs: [
              {
                domain: "shop.example.test",
                notAfter: inDays(70),
                issuer: "R11",
              },
              { domain: "old.example.test", notAfter: inDays(-2) },
              { domain: "soon.example.test", notAfter: inDays(10) },
            ],
          },
        },
      });

      const value = await resolve(project, "certExpiry");

      expect(value.value).toBe(-2);
      expect(
        (value.rows ?? []).map((row) => [row.title, row.value, row.state]),
      ).toEqual([
        ["old.example.test", -2, "bad"],
        ["soon.example.test", 10, "warn"],
        ["Api cert", 30, "ok"],
        ["shop.example.test", 70, "ok"],
      ]);
      // A machine's row opens its console.
      expect(value.rows?.[0]?.link).toEqual({
        route: "machine",
        params: { projectSlug: project.slug, machineSlug: "edge" },
      });
      expect(value.detail).toMatchObject({ certificates: 4 });
    });

    it("uptimeLatency charts the mean of passing checks per day, the last check as its value", async ({
      expect,
    }) => {
      const project = await uptimeProject();
      const api = await repos.monitors.create({
        projectId: project.id,
        name: "Api",
        kind: "http",
        target: "https://example.test",
        statusSince: dateTime.nowISOString(),
        nextCheckAt: dateTime.nowISOString(),
        lastLatencyMs: 31,
      });
      await alepha.inject(DeployAnalytics).probes.recordMany([
        {
          monitorId: api.id,
          result: "up",
          prober: "local",
          count: 1,
          up: 1,
          latencyMs: 20,
        },
        {
          monitorId: api.id,
          result: "up",
          prober: "local",
          count: 1,
          up: 1,
          latencyMs: 40,
        },
        // A failed check adds no latency and no `up`: it cannot drag the mean.
        {
          monitorId: api.id,
          result: "timeout",
          prober: "local",
          count: 1,
          up: 0,
          latencyMs: 0,
        },
      ]);
      const value = await resolve(project, "uptimeLatency");
      expect(value.value).toBe(31);
      expect(value.series?.map((point) => point.value)).toEqual([30]);
    });

    it("incidents merges outages and unit changes, newest first", async ({
      expect,
    }) => {
      const project = await uptimeProject();
      const ago = (minutes: number) =>
        new Date(dateTime.nowMillis() - minutes * 60_000).toISOString();
      const api = await repos.monitors.create({
        projectId: project.id,
        name: "Api",
        kind: "http",
        target: "https://example.test",
        statusSince: ago(0),
        nextCheckAt: ago(0),
      });
      await repos.incidents.create({
        monitorId: api.id,
        startedAt: ago(120),
        endedAt: ago(106),
        cause: "timeout",
      });
      const box = await machine(project, { slug: "api-box" });
      await repos.machineEvents.create({
        machineId: box.id,
        eventId: "evt-1",
        kind: "unit.changed",
        at: ago(30),
        data: { unit: "api.service", from: "active", to: "activating" },
      });

      const value = await resolve(project, "incidents");
      expect(value.value).toBe(1);
      expect(
        (value.rows ?? []).map((row) => [row.title, row.excerpt, row.state]),
      ).toEqual([
        ["api.service: active to activating", "api-box", "neutral"],
        ["Api down", "14 min, timeout", "warn"],
      ]);
      // No id chip: a row id is a reference (#Q12), never a uuid.
      expect((value.rows ?? []).every((row) => row.id === undefined)).toBe(
        true,
      );
    });
  });

  describe("machines lent to the project (#Q5109)", () => {
    it("hostStats, hostUnits and certExpiry read a machine lent to the project, its own first", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha, {
        capabilities: [
          { key: "plan" },
          { key: "ship", options: { track: true, uptime: true } },
        ],
      });
      const home = await createTestProject(alepha);
      const now = dateTime.nowISOString();
      const in30 = new Date(
        dateTime.nowMillis() + 30.5 * 24 * 3600_000,
      ).toISOString();
      const box = await machine(home, {
        slug: "lent-box",
        config: { metrics: { units: ["docker.service"] } },
      });
      await repos.machineLoans.create({
        machineId: box.id,
        projectId: project.id,
      });
      await repos.machineStats.create({
        machineId: box.id,
        at: now,
        gauges: { "cpu.percent": 40 },
      });
      await repos.machineEvents.create({
        machineId: box.id,
        eventId: "e1",
        kind: "unit.changed",
        at: now,
        data: { unit: "docker.service", from: "activating", to: "active" },
      });
      await repos.machineInventories.create({
        machineId: box.id,
        at: now,
        data: {
          ingress: {
            mode: "caddy",
            certs: [{ domain: "box.example.test", notAfter: in30 }],
          },
        },
      });

      // With no machine of its own, the lent one is the tiles' machine.
      for (const filters of [{}, { host: "lent-box" }]) {
        const stats = await resolve(project, "hostStats", undefined, filters);
        expect(stats).toMatchObject({
          value: 40,
          detail: { host: "lent-box" },
          link: {
            route: "machine",
            params: { projectSlug: project.slug, machineSlug: "lent-box" },
          },
        });
        const units = await resolve(project, "hostUnits", undefined, filters);
        expect(units.rows?.map((row) => [row.id, row.state])).toEqual([
          ["docker.service", "ok"],
        ]);
      }
      expect(
        (await resolve(project, "certExpiry")).rows?.map((row) => [
          row.id,
          row.link,
        ]),
      ).toEqual([
        [
          "lent-box:box.example.test",
          {
            route: "machine",
            params: { projectSlug: project.slug, machineSlug: "lent-box" },
          },
        ],
      ]);

      // An own machine comes first when no slug is named; a slug still
      // reaches the lent one.
      const own = await machine(project, { slug: "own-box" });
      await repos.machineStats.create({
        machineId: own.id,
        at: now,
        gauges: { "cpu.percent": 10 },
      });
      expect((await resolve(project, "hostStats")).value).toBe(10);
      expect(
        (await resolve(project, "hostStats", undefined, { host: "lent-box" }))
          .value,
      ).toBe(40);
      expect(
        (await resolve(project, "hostStats", undefined, { host: "nope" }))
          .empty,
      ).toBe("noData");
    });
  });
});
