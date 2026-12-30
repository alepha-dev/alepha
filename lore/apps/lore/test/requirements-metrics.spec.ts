import { ProjectCapabilityController } from "@lore/core/api";
import {
  RequirementController,
  RequirementMetricService,
} from "@lore/plan-requirements/api";
import { requirements } from "@lore/plan-requirements/schemas";
import { DeployAnalytics } from "@lore/ship/api";
import { appInstances, monitors, sigils } from "@lore/ship/schemas";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { afterEach, describe, it } from "vitest";

import {
  type RequirementsProject,
  requirementsProject,
} from "./fixtures/requirementsProject.ts";

/**
 * Requirements verified by a metric (#E153, #Q3773): evaluated from Ship's
 * telemetry on save and by the hourly job, the result stored on the
 * requirement with its day row; no data without the Ship option or a point.
 */
class MetricProbe {
  sigils = $repository(sigils);
  copies = $repository(appInstances);
  monitors = $repository(monitors);
  requirements = $repository(requirements);
}

describe("metric requirements", () => {
  let ctx: RequirementsProject;

  afterEach(async () => {
    await ctx.alepha.stop();
  });

  const setup = async (ship: { track: boolean; uptime: boolean }) => {
    ctx = await requirementsProject({ probes: [MetricProbe] });
    const as = ctx.as(ctx.owner);
    await ctx.alepha.inject(ProjectCapabilityController).setCapability.fetch(
      {
        params: { projectId: ctx.projectId, key: "ship" },
        body: { enabled: true, options: ship },
      },
      as,
    );
    const probe = ctx.alepha.inject(MetricProbe);
    const sigil = await probe.sigils.create({
      projectId: ctx.projectId,
      name: "acme",
      tokenHash: "hash",
      tokenPrefix: "lore_sig",
    } as never);
    const copy = await probe.copies.create({
      projectId: ctx.projectId,
      app: "acme",
      env: "production",
      sigilId: sigil.id,
    } as never);
    const monitor = await probe.monitors.create({
      projectId: ctx.projectId,
      appInstanceId: copy.id,
      name: "acme api",
      kind: "http",
      target: "https://acme.example/health",
      statusSince: new Date().toISOString(),
      nextCheckAt: new Date().toISOString(),
    } as never);
    const analytics = ctx.alepha.inject(DeployAnalytics);
    const api = ctx.alepha.inject(RequirementController);
    const create = async (metric: Record<string, unknown>) =>
      (
        await api.createRequirement.fetch(
          {
            params: { projectId: ctx.projectId },
            body: {
              statement: "Fast enough",
              type: "non_functional",
              metric,
            } as never,
          },
          as,
        )
      ).data;
    const read = async (number: number) =>
      (
        await api.getRequirementByNumber.fetch(
          { params: { projectId: ctx.projectId, number } },
          as,
        )
      ).data;
    return { sigil, copy, monitor, analytics, create, read, as, api };
  };

  it("verifies a web vital at its percentile on save, for a path pattern", async ({
    expect,
  }) => {
    const t = await setup({ track: true, uptime: false });
    // LCP buckets: 1000, 1800, 2500, ...: eight fast samples, two at 2500.
    await t.analytics.vitals.recordMany([
      {
        sigilId: t.sigil.id,
        metric: "lcp",
        path: "/checkout/pay",
        bucket: 0,
        samples: 8,
      },
      {
        sigilId: t.sigil.id,
        metric: "lcp",
        path: "/checkout/pay",
        bucket: 2,
        samples: 2,
      },
      {
        sigilId: t.sigil.id,
        metric: "lcp",
        path: "/blog",
        bucket: 5,
        samples: 50,
      },
    ] as never);

    const req = await t.create({
      kind: "vital",
      vital: "lcp",
      path: "/checkout/*",
      percentile: 95,
      threshold: 2000,
    });
    expect(req.metricValue).toBe(2500);
    expect(req.status).toBe("failing");
    expect(req.metricStatusSince).toBeTruthy();
    expect(req.metricDays).toHaveLength(1);

    const p75 = (
      await t.api.updateRequirement.fetch(
        {
          params: { id: req.id },
          body: {
            metric: { ...req.metric, percentile: 75 } as never,
          },
        },
        t.as,
      )
    ).data;
    expect(p75.metricValue).toBe(1000);
    expect(p75.status).toBe("verified");
  });

  it("verifies an API latency from the server's request histogram (#Q3777)", async ({
    expect,
  }) => {
    const t = await setup({ track: true, uptime: false });
    // REQUEST_BUCKETS: 25, 50, 100, 200, 400, ...
    const line = (
      route: string,
      method: string,
      status: string,
      bucket: number,
      samples: number,
    ) => ({ sigilId: t.sigil.id, route, method, status, bucket, samples });
    await t.analytics.requests.recordMany([
      // The orders API: 90 answers within 100 ms, 10 within 400 ms.
      line("/api/orders/:id", "GET", "2xx", 2, 90),
      line("/api/orders/:id", "GET", "2xx", 4, 10),
      // Fast failures, which must not pull the percentile down.
      line("/api/orders/:id", "GET", "5xx", 0, 1000),
      // A slow write on the same routes, and another route entirely.
      line("/api/orders", "POST", "2xx", 6, 50),
      line("/api/users", "GET", "2xx", 8, 500),
    ] as never);
    await t.analytics.requests.flush();

    const reads = await t.create({
      kind: "api",
      path: "/api/orders/*",
      method: "get",
      percentile: 95,
      threshold: 300,
    });
    expect(reads.metricValue).toBe(400);
    expect(reads.status).toBe("failing");

    const p90 = (
      await t.api.updateRequirement.fetch(
        {
          params: { id: reads.id },
          body: { metric: { ...reads.metric, percentile: 90 } as never },
        },
        t.as,
      )
    ).data;
    expect(p90.metricValue).toBe(100);
    expect(p90.status).toBe("verified");

    // Every method on the orders routes: the slow POSTs come in.
    const all = await t.create({
      kind: "api",
      path: "/api/orders*",
      threshold: 1000,
    });
    expect(all.metricValue).toBe(1600);
    expect(all.status).toBe("failing");
  });

  it("weighs a monitor's hours by their passing checks, and shows no data for an outage (#Q6556)", async ({
    expect,
  }) => {
    const t = await setup({ track: false, uptime: true });
    const now = Date.now();
    const checks = (hoursAgo: number, up: number, down: number, ms: number) => [
      {
        at: now - hoursAgo * 3600_000,
        monitorId: t.monitor.id,
        result: "up",
        prober: "local",
        count: up,
        up,
        latencyMs: up * ms,
      },
      {
        at: now - hoursAgo * 3600_000,
        monitorId: t.monitor.id,
        result: "down",
        prober: "local",
        count: down,
        up: 0,
        latencyMs: 0,
      },
    ];
    const latency = (percentile: number) =>
      t.create({
        kind: "latency",
        monitorId: t.monitor.id,
        percentile,
        threshold: 300,
      });

    // Down for the whole window: no latency, rather than 0 ms that holds.
    await t.analytics.probes.recordMany(checks(1, 0, 60, 0) as never);
    const outage = await latency(95);
    expect(outage.metricValue).toBeUndefined();
    expect(outage.status).toBe("no_data");

    // Ten passing checks at 100 ms, then an hour with one slow check among
    // twenty failures: the outage hour is left out, the slow one weighs one.
    await t.analytics.probes.recordMany([
      ...checks(2, 10, 0, 100),
      ...checks(3, 1, 20, 500),
    ] as never);
    expect((await latency(50)).metricValue).toBe(100);
    expect((await latency(90)).metricValue).toBe(100);
    const p95 = await latency(95);
    expect(p95.metricValue).toBe(500);
    expect(p95.status).toBe("failing");
  });

  it("reads a monitor's availability and latency, and the hourly job stores them", async ({
    expect,
  }) => {
    const t = await setup({ track: false, uptime: true });
    await t.analytics.probes.recordMany([
      {
        monitorId: t.monitor.id,
        result: "up",
        prober: "local",
        count: 9,
        up: 9,
        latencyMs: 900,
      },
      {
        monitorId: t.monitor.id,
        result: "down",
        prober: "local",
        count: 1,
        up: 0,
        latencyMs: 0,
      },
    ] as never);
    const availability = await t.create({
      kind: "availability",
      threshold: 99,
    });
    expect(availability.metricValue).toBe(90);
    expect(availability.status).toBe("failing");
    const latency = await t.create({
      kind: "latency",
      monitorId: t.monitor.id,
      threshold: 300,
    });
    // 9 passing checks in 900 ms: the failed one does not lower the mean.
    expect(latency.metricValue).toBe(100);
    expect(latency.status).toBe("verified");

    const service = ctx.alepha.inject(RequirementMetricService);
    expect(await service.evaluateAll()).toBe(2);
    expect((await t.read(availability.number)).metricEvaluatedAt).toBeTruthy();
  });

  describe("a push monitor (#Q6555)", () => {
    const setupPush = async () => {
      const t = await setup({ track: false, uptime: true });
      const probe = ctx.alepha.inject(MetricProbe);
      const push = await probe.monitors.create({
        projectId: ctx.projectId,
        appInstanceId: t.copy.id,
        name: "acme nightly",
        kind: "push",
        target: "",
        statusSince: new Date().toISOString(),
        nextCheckAt: new Date().toISOString(),
      } as never);
      // What the prober records of a push monitor: up, in 0 ms.
      await t.analytics.probes.recordMany([
        {
          monitorId: push.id,
          result: "up",
          prober: "local",
          count: 10,
          up: 10,
          latencyMs: 0,
        },
      ] as never);
      return { ...t, probe, push };
    };

    it("verifies a requirement by its availability", async ({ expect }) => {
      const t = await setupPush();
      const req = await t.create({
        kind: "availability",
        monitorId: t.push.id,
        threshold: 99,
      });
      expect(req.metricValue).toBe(100);
      expect(req.status).toBe("verified");
    });

    it("is refused for a latency, on create and on update, saying why", async ({
      expect,
    }) => {
      const t = await setupPush();
      const latency = {
        kind: "latency",
        monitorId: t.push.id,
        threshold: 300,
      };
      await expect(t.create(latency)).rejects.toThrow(
        /"acme nightly" is a push monitor.*has no latency/,
      );
      const req = await t.create({
        kind: "availability",
        monitorId: t.push.id,
        threshold: 99,
      });
      await expect(
        t.api.updateRequirement.fetch(
          { params: { id: req.id }, body: { metric: latency as never } },
          t.as,
        ),
      ).rejects.toThrow(/has no latency/);
      expect((await t.read(req.number)).metric?.kind).toBe("availability");
    });

    it("reads no data for a latency saved before it was refused", async ({
      expect,
    }) => {
      const t = await setupPush();
      const req = await t.create({
        kind: "latency",
        monitorId: t.monitor.id,
        threshold: 300,
      });
      await t.probe.requirements.updateById(req.id, {
        metric: { ...req.metric, monitorId: t.push.id },
        metricStatus: "verified",
        metricValue: 0,
      } as never);

      await ctx.alepha.inject(RequirementMetricService).evaluateAll();

      const after = await t.read(req.number);
      expect(after.status).toBe("no_data");
      expect(after.metricValue).toBeUndefined();
    });

    it("is passed over by a latency that names no monitor, and no data when the copy has only that one", async ({
      expect,
    }) => {
      const t = await setupPush();
      await t.analytics.probes.recordMany([
        {
          monitorId: t.monitor.id,
          result: "up",
          prober: "local",
          count: 10,
          up: 10,
          latencyMs: 900,
        },
      ] as never);
      // The push monitor is the copy's first: the other one is made again.
      const [http] = await t.probe.monitors.findMany({
        where: { id: { eq: t.monitor.id } },
      });
      await t.probe.monitors.deleteById(http.id);
      const alone = await t.create({ kind: "latency", threshold: 300 });
      expect(alone.status).toBe("no_data");

      await t.probe.monitors.create(http as never);
      const both = await t.create({ kind: "latency", threshold: 300 });
      expect(both.metricValue).toBe(90);
      expect(both.status).toBe("verified");
    });
  });

  it("reads no data from a monitor of another project", async ({ expect }) => {
    const t = await setup({ track: false, uptime: true });
    const foreign = "7d0f3c52-5a0e-4b8e-9a53-0d6f2b1c4e11";
    await t.analytics.probes.recordMany([
      {
        monitorId: foreign,
        result: "up",
        prober: "local",
        count: 10,
        up: 10,
        latencyMs: 900,
      },
    ] as never);
    const req = await t.create({
      kind: "availability",
      monitorId: foreign,
      threshold: 99,
    });
    expect(req.status).toBe("no_data");
  });

  describe("the since date over a period with no data (#Q6559)", () => {
    const HOUR = 3_600_000;

    /**
     * A latency requirement held by a monitor since a first check, on a clock
     * the test drives, in a one-day window.
     */
    const setupGap = async () => {
      const t = await setup({ track: false, uptime: true });
      const probe = ctx.alepha.inject(MetricProbe);
      const service = ctx.alepha.inject(RequirementMetricService);
      const time = ctx.alepha.inject(DateTimeProvider);
      // Travelling fires the uptime job, whose own checks are not wanted.
      await probe.monitors.updateById(t.monitor.id, { active: false });
      time.pause();
      // Early in a day, so a few hours later is still the same one.
      const start = Date.parse(`${time.nowISOString().slice(0, 10)}T02:30:00Z`);
      await time.travel(start + 24 * HOUR - time.nowMillis());
      const check = async (latencyMs: number, monitorId = t.monitor.id) =>
        await t.analytics.probes.recordMany([
          {
            at: time.nowMillis(),
            monitorId,
            result: "up",
            prober: "local",
            count: 1,
            up: 1,
            latencyMs,
          },
        ] as never);
      /**
       * What the hourly job stores `hours` later, after a check when
       * `latencyMs` is given.
       */
      const after = async (hours: number, latencyMs?: number) => {
        await time.travel(hours * HOUR);
        if (latencyMs !== undefined) await check(latencyMs);
        const row = await probe.requirements.getById(req.id);
        return await service.evaluateOne(row);
      };
      const metric = {
        kind: "latency",
        monitorId: t.monitor.id,
        threshold: 300,
        windowDays: 1,
      };
      const save = async (changes: Record<string, unknown>) =>
        (
          await t.api.updateRequirement.fetch(
            {
              params: { id: req.id },
              body: { metric: { ...metric, ...changes } as never },
            },
            t.as,
          )
        ).data;
      await check(100);
      const req = await t.create(metric);
      return { ...t, time, check, after, save, req, probe };
    };

    it("keeps it when the requirement holds before and after", async ({
      expect,
    }) => {
      const t = await setupGap();
      expect(t.req.status).toBe("verified");
      expect(t.req.metricStatusSince).toBeTruthy();
      for (const _day of [1, 2]) {
        const gap = await t.after(48);
        expect(gap.metricStatus).toBe("no_data");
        expect(gap.metricStatusSince).toBe(t.req.metricStatusSince);
      }
      const back = await t.after(1, 100);
      expect(back.metricStatus).toBe("verified");
      expect(back.metricStatusSince).toBe(t.req.metricStatusSince);
    });

    it("takes the new date when the status differs after", async ({
      expect,
    }) => {
      const t = await setupGap();
      await t.after(48);
      const back = await t.after(1, 900);
      expect(back.metricStatus).toBe("failing");
      expect(back.metricStatusSince).toBe(t.time.nowISOString());

      // And that date is kept over a second gap, against the last status.
      await t.after(48);
      const again = await t.after(1, 900);
      expect(again.metricStatusSince).toBe(back.metricStatusSince);
    });

    it("compares with a status of the same day, which no data does not erase", async ({
      expect,
    }) => {
      const t = await setupGap();
      const failing = await t.after(48, 900);
      expect(failing.metricStatus).toBe("failing");
      // The option off for an hour: no data, on the day it started failing.
      const uptime = async (on: boolean) =>
        await ctx.alepha
          .inject(ProjectCapabilityController)
          .setCapability.fetch(
            {
              params: { projectId: ctx.projectId, key: "ship" },
              body: { enabled: true, options: { track: false, uptime: on } },
            },
            t.as,
          );
      await uptime(false);
      expect((await t.after(1)).metricStatus).toBe("no_data");
      const days = (await t.read(t.req.number)).metricDays;
      expect(days.at(-1)).toMatchObject({ status: "failing", value: 900 });

      await uptime(true);
      const back = await t.after(1);
      expect(back.metricStatus).toBe("failing");
      expect(back.metricStatusSince).toBe(failing.metricStatusSince);
    });

    it("keeps it over a new threshold, and starts over with another measure", async ({
      expect,
    }) => {
      const t = await setupGap();
      await t.after(48);
      // The default percentile, spelled out as the form does: no other measure.
      const threshold = await t.save({ threshold: 200, percentile: 95 });
      expect(threshold.metricStatusSince).toBe(t.req.metricStatusSince);
      expect((await t.after(1, 100)).metricStatusSince).toBe(
        t.req.metricStatusSince,
      );

      const other = await t.probe.monitors.create({
        projectId: ctx.projectId,
        appInstanceId: t.copy.id,
        name: "acme site",
        kind: "http",
        active: false,
        target: "https://acme.example",
        statusSince: t.time.nowISOString(),
        nextCheckAt: t.time.nowISOString(),
      } as never);
      const changed = await t.save({ monitorId: other.id });
      expect(changed.status).toBe("no_data");
      expect(changed.metricStatusSince).toBeUndefined();

      await t.time.travel(HOUR);
      await t.check(100, other.id);
      const measured = await t.after(0);
      expect(measured.metricStatus).toBe("verified");
      expect(measured.metricStatusSince).toBe(t.time.nowISOString());

      // Back to the first monitor, which has data at the save: same rule.
      await t.time.travel(HOUR);
      const back = await t.save({});
      expect(back.status).toBe("verified");
      expect(back.metricStatusSince).toBe(t.time.nowISOString());
    });
  });

  it("shows no data without the Ship option, and never moves statusSince for it", async ({
    expect,
  }) => {
    const t = await setup({ track: false, uptime: false });
    const req = await t.create({ kind: "vital", vital: "inp", threshold: 200 });
    expect(req.status).toBe("no_data");
    expect(req.metricValue).toBeUndefined();
    expect(req.metricStatusSince).toBeUndefined();
    expect(req.metricDays[0]?.status).toBe("no_data");

    const cleared = (
      await t.api.updateRequirement.fetch(
        { params: { id: req.id }, body: { metric: null } },
        t.as,
      )
    ).data;
    expect(cleared.metric).toBeUndefined();
    expect(cleared.status).toBe("not_covered");
  });
});
