import { DashboardMetricRegistry } from "@lore/core/api";
import {
  type DashboardCardValue,
  DashboardMetricCatalog,
  type Project,
  hostEvents,
  hostInventories,
  hostProjects,
  hosts,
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
  hosts = $repository(hosts);
  loans = $repository(hostProjects);
  inventories = $repository(hostInventories);
  incidents = $repository(monitorIncidents);
  hostEvents = $repository(hostEvents);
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
 * lists, and what gates it (Ship, its `uptime` option, `host:read`).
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

  it("both are offered in the Add card panel: hosts in core's group, uptime in apps", ({
    expect,
  }) => {
    const catalog = alepha.inject(DashboardMetricCatalog);
    // Hosts are core's since #E166: the card needs no capability.
    expect(catalog.get("hosts")).toMatchObject({
      group: "core",
      boards: ["project"],
      requires: "host:read",
    });
    expect(catalog.get("hosts")?.needs).toBeUndefined();
    expect(catalog.get("uptime")).toMatchObject({
      group: "apps",
      boards: ["project"],
      needs: { capability: "ship", option: "uptime" },
    });
  });

  describe("hosts", () => {
    it("lists the project's own and lent hosts with their state, linking its own Bay console", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const home = await createTestProject(alepha);
      const now = dateTime.nowISOString();
      await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "bay",
        slug: "alpha",
        connectedAt: now,
        lastSeenAt: now,
      });
      await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "bay",
        slug: "beta",
      });
      const lent = await repos.hosts.create({
        projectId: home.id,
        ownerUserId: home.createdBy!,
        type: "bay",
        slug: "gamma",
        connectedAt: now,
        lastSeenAt: now,
      });
      await repos.loans.create({ hostId: lent.id, projectId: project.id });

      const value = await resolve(project, "hosts");

      expect(value.ok).toBe(true);
      expect(value.value).toBe(2);
      expect(
        (value.rows ?? []).map((row) => [row.id, row.badge, row.state]),
      ).toEqual([
        ["alpha", "online", "ok"],
        ["beta", "offline", "bad"],
        ["gamma", "online", "ok"],
      ]);
      expect(value.rows?.[0]?.link).toEqual({
        route: "bay",
        params: { projectSlug: project.slug, hostSlug: "alpha" },
      });
      // A lent host's console is its home project's.
      expect(value.rows?.[2]?.link).toBeUndefined();
      expect(value.link?.route).toBe("projectSettingsHosts");
    });

    it("reads a cloudflare host from its credential status: valid as connected (ok) and invalid as invalid (bad), never offline (#Q4920)", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const now = dateTime.nowISOString();
      await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "cloudflare",
        slug: "cf-valid",
        label: "Cloudflare prod",
        credentialCheckedAt: now,
      });
      await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "cloudflare",
        slug: "cf-invalid",
        credentialCheckedAt: now,
        credentialError: "Invalid API Token",
      });
      await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "bay",
        slug: "vps-1",
        connectedAt: now,
        lastSeenAt: now,
      });

      const value = await resolve(project, "hosts");

      expect(value.ok).toBe(true);
      // Counts both the valid Cloudflare host and the online Bay host.
      expect(value.value).toBe(2);
      expect(
        (value.rows ?? []).map((row) => [row.id, row.badge, row.state, row.at]),
      ).toEqual([
        ["cf-invalid", "invalid", "bad", now],
        ["cf-valid", "connected", "ok", now],
        ["vps-1", "online", "ok", now],
      ]);
      // Neither Cloudflare host links to a Bay console.
      expect(value.rows?.[0]?.link).toBeUndefined();
      expect(value.rows?.[1]?.link).toBeUndefined();
    });

    it("lists a host homed and lent here once, as a home host (#Q3821)", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const now = dateTime.nowISOString();
      const host = await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "bay",
        slug: "home-server",
        connectedAt: now,
        lastSeenAt: now,
      });
      // Its home project is also granted it, which makes it a deploy target.
      await repos.loans.create({ hostId: host.id, projectId: project.id });

      const value = await resolve(project, "hosts");

      expect((value.rows ?? []).map((row) => row.id)).toEqual(["home-server"]);
      expect(value.value).toBe(1);
      expect(value.detail).toEqual({ hosts: 1 });
      expect(value.rows?.[0]?.link).toEqual({
        route: "bay",
        params: { projectSlug: project.slug, hostSlug: "home-server" },
      });
    });

    it("answers noData with no host", async ({ expect }) => {
      const project = await createTestProject(alepha);
      expect((await resolve(project, "hosts")).empty).toBe("noData");
    });

    it("answers noAccess to a member without host:read", async ({ expect }) => {
      const project = await createTestProject(alepha);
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
    const seed = async () => {
      const project = await createTestProject(alepha);
      const now = dateTime.nowISOString();
      const host = await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "bay",
        slug: "api-box",
        connectedAt: now,
        lastSeenAt: now,
        cpuPercent: 12.5,
        memoryPercent: 48,
        watchUnits: ["api.service", "caddy.service"],
      });
      await repos.inventories.create({
        hostId: host.id,
        at: now,
        reportedAt: now,
        machine: {
          diskTotalBytes: 200,
          diskUsedBytes: 112,
          load1: 0.4,
          units: [
            { name: "api.service", activeState: "activating", since: now },
            { name: "caddy.service", activeState: "active" },
          ],
        },
        apps: [],
        appCount: 0,
      });
      return project;
    };

    it("hostStats reads the gauge for CPU and the inventory for disk, as a percent", async ({
      expect,
    }) => {
      const project = await seed();
      const cpu = await resolve(project, "hostStats");
      expect(cpu).toMatchObject({ ok: true, value: 12.5, unit: "percent" });
      expect(cpu.detail).toMatchObject({
        host: "api-box",
        measure: "cpu",
        subtitle: "cpu",
      });
      const disk = await resolve(project, "hostStats", undefined, {
        measure: "disk",
      });
      expect(disk.value).toBe(56);
      const load = await resolve(project, "hostStats", undefined, {
        measure: "load",
      });
      expect(load.value).toBe(0.4);
      expect(load.unit).toBeUndefined();
    });

    it("hostUnits lists every watched unit with its state", async ({
      expect,
    }) => {
      const project = await seed();
      const value = await resolve(project, "hostUnits");
      expect(value.ok).toBe(true);
      expect(value.value).toBe(1);
      expect(
        (value.rows ?? []).map((row) => [row.title, row.meta, row.state]),
      ).toEqual([
        ["api.service", "activating", "warn"],
        ["caddy.service", "active", "ok"],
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

    it("certExpiry also lists the certificates a Bay reports from its store (#Q4441)", async ({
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
      const host = await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "bay",
        slug: "edge",
        connectedAt: now,
        lastSeenAt: now,
      });
      await repos.inventories.create({
        hostId: host.id,
        at: now,
        reportedAt: now,
        machine: {
          certificates: [
            {
              domain: "shop.example.test",
              notAfter: inDays(70),
              issuer: "R11",
            },
            { domain: "old.example.test", notAfter: inDays(-2) },
            { domain: "soon.example.test", notAfter: inDays(10) },
          ],
        },
        apps: [],
        appCount: 0,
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
      // A Bay's row opens its host page.
      expect(value.rows?.[0]?.link).toEqual({
        route: "bay",
        params: { projectSlug: project.slug, hostSlug: "edge" },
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
      const host = await repos.hosts.create({
        projectId: project.id,
        ownerUserId: project.createdBy!,
        type: "bay",
        slug: "api-box",
      });
      await repos.hostEvents.create({
        hostId: host.id,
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

  describe("machines (#Q5091)", () => {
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

    it("hosts lists the project's own and lent machines, linking its own machine's console", async ({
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
      const lent = await machine(home, { slug: "beta" });
      await repos.machineLoans.create({
        machineId: lent.id,
        projectId: project.id,
      });
      const value = await resolve(project, "hosts");
      expect(value.value).toBe(1);
      expect(value.rows).toEqual([
        {
          id: `machine:${own.id}`,
          title: "alpha",
          badge: "online",
          state: "ok",
          at: now,
          link: {
            route: "machine",
            params: { projectSlug: project.slug, machineSlug: own.slug },
          },
        },
        {
          id: `machine:${lent.id}`,
          title: "beta",
          badge: "offline",
          state: "bad",
        },
      ]);
    });

    it("hostStats reads a machine's last gauges and their daily means", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const box = await machine(project, { slug: "alpha" });
      const now = dateTime.nowMillis();
      const at = (hoursAgo: number) =>
        new Date(now - hoursAgo * 3600_000).toISOString();
      await repos.machineStats.create({
        machineId: box.id,
        at: at(2),
        gauges: { "cpu.percent": 20, "disk.percent": 40 },
      });
      await repos.machineStats.create({
        machineId: box.id,
        at: at(1),
        gauges: { "cpu.percent": 40, "disk.percent": 42.5 },
      });
      const cpu = await resolve(project, "hostStats", undefined, {
        host: "alpha",
      });
      expect(cpu).toMatchObject({
        value: 40,
        unit: "percent",
        detail: { host: "alpha", measure: "cpu", collecting: true },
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
    });

    it("hostUnits lists the units a machine watches, in their last reported state", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha);
      const box = await machine(project, {
        config: { metrics: { units: ["docker.service", "caddy.service"] } },
      });
      await repos.machineEvents.create({
        machineId: box.id,
        eventId: "e1",
        kind: "unit.changed",
        at: dateTime.nowISOString(),
        data: { unit: "docker.service", from: "activating", to: "active" },
      });
      const value = await resolve(project, "hostUnits");
      expect(value.value).toBe(1);
      expect(value.rows?.map((row) => [row.id, row.meta, row.state])).toEqual([
        ["docker.service", "active", "ok"],
        ["caddy.service", "unknown", "warn"],
      ]);
    });

    it("certExpiry lists the certificates Caddy holds on the project's machines", async ({
      expect,
    }) => {
      const project = await createTestProject(alepha, {
        capabilities: [
          { key: "plan" },
          { key: "ship", options: { track: true, uptime: true } },
        ],
      });
      const box = await machine(project, { slug: "alpha" });
      const in10 = new Date(
        dateTime.nowMillis() + 10.5 * 24 * 3600_000,
      ).toISOString();
      await repos.machineInventories.create({
        machineId: box.id,
        at: dateTime.nowISOString(),
        data: {
          ingress: {
            mode: "caddy",
            certs: [{ domain: "shop.example.test", notAfter: in10 }],
          },
        },
      });
      const value = await resolve(project, "certExpiry");
      expect(value.rows).toEqual([
        {
          id: "alpha:shop.example.test",
          title: "shop.example.test",
          value: 10,
          meta: "10 d",
          state: "warn",
          link: {
            route: "machine",
            params: { projectSlug: project.slug, machineSlug: "alpha" },
          },
        },
      ]);
    });
  });
});
