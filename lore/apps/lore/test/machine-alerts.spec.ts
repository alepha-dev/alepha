import {
  MachineAlertJobs,
  MachineAlerts,
  MachineService,
  projectEvents,
} from "@lore/core/api";
import { machines } from "@lore/core/schemas";
import { LoreShipApi } from "@lore/ship/api";
import { createTestProject, DeployTestEntities } from "@lore/ship/testing";
import { Alepha } from "alepha";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import { AlephaSecurity } from "alepha/security";
import { AlephaServer } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

class Repos {
  machines = $repository(machines);
  events = $repository(projectEvents);
}

/**
 * What a machine's frames and the machine sweeps raise (#Q4947): a watched
 * unit's failure and recovery, a disk or memory threshold crossed and left,
 * an outage past the grace period and the return, and a time to live run
 * out. The sweeps are called directly, never through `travel()`.
 */
describe("machine alerts", () => {
  let alepha: Alepha;
  let repos: Repos;
  let dateTime: DateTimeProvider;
  let alerts: MachineAlerts;
  let jobs: MachineAlertJobs;
  let service: MachineService;

  beforeEach(async () => {
    alepha = Alepha.create({
      env: {
        DATABASE_URL: ":memory:",
        APP_SECRET: "machine-alerts-spec-secret",
      },
    });
    alepha.with(AlephaOrm);
    alepha.with(AlephaServer);
    alepha.with(AlephaSecurity);
    alepha.with(AlephaEmail);
    alepha.with(AlephaApiUsers);
    alepha.with(LoreShipApi);
    alepha.inject(DeployTestEntities);
    repos = alepha.inject(Repos);
    await alepha.start();
    dateTime = alepha.inject(DateTimeProvider);
    dateTime.pause();
    alerts = alepha.inject(MachineAlerts);
    jobs = alepha.inject(MachineAlertJobs);
    service = alepha.inject(MachineService);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const ago = (minutes: number) =>
    new Date(dateTime.nowMillis() - minutes * 60_000).toISOString();

  const machine = async (slug = "box") => {
    const project = await createTestProject(alepha);
    const { machine } = await service.create({ projectId: project.id, slug });
    return machine;
  };

  const reload = (id: string) => repos.machines.getById(id);

  const names = async () =>
    (await repos.events.findMany({ orderBy: "occurredAt" }))
      .map((it) => it.name)
      .filter((it) => it.startsWith("machine."));

  let seq = 0;
  const unitChanged = async (
    id: string,
    unit: string,
    from: string,
    to: string,
  ) => {
    const frame = {
      type: "event" as const,
      id: `evt-${++seq}`,
      kind: "unit.changed",
      at: new Date(dateTime.nowMillis() + seq).toISOString(),
      data: { unit, from, to },
    };
    const row = await reload(id);
    if (await service.recordEvent(row, frame)) {
      await alerts.unitChanged(row, frame);
    }
    return frame;
  };

  it("raises a unit failure, then a recovery, and nothing for a plain restart or a replay", async ({
    expect,
  }) => {
    const box = await machine();
    await unitChanged(box.id, "app.service", "active", "inactive");
    await unitChanged(box.id, "app.service", "inactive", "active");
    expect(await names()).toEqual([]);

    const failed = await unitChanged(box.id, "app.service", "active", "failed");
    // The same frame again, spooled twice by the machine: recorded once.
    const row = await reload(box.id);
    expect(await service.recordEvent(row, failed)).toBe(false);
    await unitChanged(box.id, "app.service", "failed", "active");
    await unitChanged(box.id, "other.service", "unknown", "not-found");
    expect(await names()).toEqual([
      "machine.unit_failed",
      "machine.unit_recovered",
      "machine.unit_failed",
    ]);
    const [event] = await repos.events.findMany({
      where: { name: { eq: "machine.unit_failed" } },
      limit: 1,
    });
    expect(event?.fields).toMatchObject({
      machine: "box",
      machine_id: box.id,
      unit: "app.service",
      state: "failed",
    });
  });

  it("raises a threshold once, and its end only past the hysteresis", async ({
    expect,
  }) => {
    const box = await machine();
    await repos.machines.updateById(box.id, { alertDiskPercent: 80 });
    const stats = async (disk: number) =>
      alerts.stats(await reload(box.id), {
        type: "stats",
        at: dateTime.nowISOString(),
        gauges: { "disk.percent": disk, "memory.percent": 99 },
      });

    await stats(79);
    await stats(85);
    await stats(90);
    expect(await names()).toEqual(["machine.resource_high"]);
    expect((await reload(box.id)).resourceAlerts?.disk).toBeDefined();
    // Under the limit but within the hysteresis: still raised.
    await stats(77);
    expect(await names()).toEqual(["machine.resource_high"]);
    await stats(70);
    expect(await names()).toEqual([
      "machine.resource_high",
      "machine.resource_ok",
    ]);
    expect((await reload(box.id)).resourceAlerts?.disk).toBeUndefined();
  });

  it("raises machine.offline once past the grace period, and machine.online once it is back", async ({
    expect,
  }) => {
    const box = await machine();
    // A restart: closed two minutes ago, inside the grace period.
    await repos.machines.updateById(box.id, {
      connectedAt: ago(60),
      disconnectedAt: ago(2),
    });
    expect(await jobs.sweepOffline()).toEqual({ offline: 0, online: 0 });

    await repos.machines.updateById(box.id, { disconnectedAt: ago(6) });
    expect(await jobs.sweepOffline()).toEqual({ offline: 1, online: 0 });
    expect(await jobs.sweepOffline()).toEqual({ offline: 0, online: 0 });
    expect((await reload(box.id)).offlineSince).toBe(ago(6));

    // The link reopens; the connect clears offlineSince, as the socket does.
    await repos.machines.updateById(box.id, {
      connectedAt: dateTime.nowISOString(),
      disconnectedAt: null,
    });
    expect(await jobs.sweepOffline()).toEqual({ offline: 0, online: 1 });
    expect(await jobs.sweepOffline()).toEqual({ offline: 0, online: 0 });
    expect(await names()).toEqual(["machine.offline", "machine.online"]);
  });

  it("raises machine.expired once, and does not also report it offline", async ({
    expect,
  }) => {
    const box = await machine();
    await repos.machines.updateById(box.id, {
      connectedAt: ago(60),
      disconnectedAt: ago(30),
      expiresAt: ago(40),
    });
    expect(await jobs.sweepExpired()).toBe(1);
    expect(await jobs.sweepExpired()).toBe(0);
    expect(await jobs.sweepOffline()).toEqual({ offline: 0, online: 0 });
    expect(await names()).toEqual(["machine.expired"]);
  });
});
