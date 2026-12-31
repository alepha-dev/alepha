import {
  BayReleaseTarget,
  HostJobs,
  HostJobService,
  MachineCommandService,
  MachineConsoleService,
  MachineGaugeSeries,
  MachineService,
  ProjectAnalytics,
  ProjectMachineController,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  hostJobs,
  machineCommands,
  machineInventories,
  machineProjects,
  machines,
  projects,
} from "@lore/core/schemas";
import {
  createTestMemberByProjectId,
  createTestProject,
} from "@lore/core/testing";
import { setTestRunners } from "@lore/core/testing/machines";
import { LoreShipApi } from "@lore/ship/api";
import { appInstances } from "@lore/ship/schemas";
import { DeployTestEntities } from "@lore/ship/testing";
import { Alepha } from "alepha";
import {
  AnalyticsBuckets,
  AnalyticsFolds,
  AnalyticsProvider,
} from "alepha/api/analytics";
import { RankService } from "alepha/api/organizations";
import { AlephaApiUsers } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { AlephaEmail } from "alepha/email";
import { $repository, AlephaOrm } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { AlephaSecurity } from "alepha/security";
import {
  AlephaServer,
  BadRequestError,
  ConflictError,
  ForbiddenError,
} from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

/**
 * A project's machines from the member's side (#Q4951): enrol, list, rename,
 * upgrade (one and all), configure with its secrets kept, set the ingress,
 * lend, delete, and the `machine:*` ranks in front of each.
 */
class FixedReleaseTarget extends BayReleaseTarget {
  override version() {
    return "1.4.0";
  }
}

class Repos {
  machines = $repository(machines);
  loans = $repository(machineProjects);
  commands = $repository(machineCommands);
  inventories = $repository(machineInventories);
  instances = $repository(appInstances);
  jobs = $repository(hostJobs);
  projects = $repository(projects);
}

interface Ctx {
  alepha: Alepha;
  api: ProjectMachineController;
  repos: Repos;
  entities: DeployTestEntities;
}

const setup = async (): Promise<Ctx> => {
  const alepha = Alepha.create({
    env: {
      LOG_LEVEL: "error",
      DATABASE_URL: ":memory:",
      APP_SECRET: "a-strong-and-unique-app-secret-for-tests",
    },
  });
  alepha.with(AlephaOrm);
  alepha.with(AlephaServer);
  alepha.with(AlephaSecurity);
  alepha.with(AlephaEmail);
  alepha.with(AlephaApiUsers);
  alepha.with({ provide: BayReleaseTarget, use: FixedReleaseTarget });
  alepha.with(LoreShipApi);
  const entities = alepha.inject(DeployTestEntities);
  const repos = alepha.inject(Repos);
  await alepha.start();
  return {
    alepha,
    api: alepha.inject(ProjectMachineController),
    repos,
    entities,
  };
};

const user = async (ctx: Ctx, username: string): Promise<UserAccountToken> => {
  const row = await ctx.entities.users.create({ username });
  return { id: row.id, roles: ["user"] };
};

const online = (ctx: Ctx, id: string, version: string) =>
  ctx.repos.machines.updateById(id, {
    secretHash: `hash-${id}`,
    connectedAt: new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    version,
    modules: ["metrics", "apps"],
  });

describe("ProjectMachineController", () => {
  let ctx: Ctx;
  beforeEach(async () => {
    ctx = await setup();
  });
  afterEach(async () => {
    await ctx.alepha.stop();
  });

  it("enrols a machine once per slug and lists it with what it may be upgraded to", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: project.id };

    const minted = await ctx.api.createMachine(
      { params, body: { slug: "OVH-2", label: "the big one" } },
      { user: ada },
    );
    expect(minted.machine.slug).toBe("ovh-2");
    expect(minted.enrolmentToken.startsWith("mch_enr_")).toBe(true);
    expect(minted.machine.enrolled).toBe(false);
    await expect(
      ctx.api.createMachine({ params, body: { slug: "ovh-2" } }, { user: ada }),
    ).rejects.toThrow(ConflictError);
    await expect(
      ctx.api.createMachine(
        { params, body: { slug: "not a slug" } },
        { user: ada },
      ),
    ).rejects.toThrow(BadRequestError);

    await online(ctx, minted.machine.id, "1.3.0");
    const { items } = await ctx.api.listMachines({ params }, { user: ada });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      slug: "ovh-2",
      online: true,
      enrolled: true,
      version: "1.3.0",
      targetVersion: "1.4.0",
      upgradable: true,
      modules: ["metrics", "apps"],
      can: { update: true, delete: true, lend: true },
    });
    expect(items[0]).not.toHaveProperty("secretHash");
  });

  it("upgrades one machine, and every one that can be, naming the rest", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: project.id };
    const old = await ctx.api.createMachine(
      { params, body: { slug: "old" } },
      { user: ada },
    );
    const fresh = await ctx.api.createMachine(
      { params, body: { slug: "fresh" } },
      { user: ada },
    );
    await ctx.api.createMachine(
      { params, body: { slug: "away" } },
      { user: ada },
    );
    await online(ctx, old.machine.id, "1.3.0");
    await online(ctx, fresh.machine.id, "1.4.0");

    const all = await ctx.api.upgradeAllMachines(
      { params, body: {} },
      { user: ada },
    );
    expect(all.queued).toEqual([{ slug: "old", version: "1.4.0" }]);
    expect(all.skipped.map((it) => it.slug)).toEqual(["away", "fresh"]);
    expect(all.skipped[0]!.reason).toMatch(/not connected/);
    expect(all.skipped[1]!.reason).toMatch(/already runs Bay 1.4.0/);

    const [command] = await ctx.repos.commands.findMany({
      where: { machineId: { eq: old.machine.id } },
    });
    expect(command).toMatchObject({ kind: "upgrade" });
    expect(command!.payload.version).toBe("1.4.0");

    await expect(
      ctx.api.upgradeMachine(
        { params: { ...params, machine: "old" }, body: { version: "1.2.0" } },
        { user: ada },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("offers a machine on a pre-release Bay the release of its x.y.z and above, never a pre-release (#Q5296)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: project.id };
    for (const slug of ["older", "same", "newer", "built"]) {
      await ctx.api.createMachine({ params, body: { slug } }, { user: ada });
    }
    const id = async (slug: string) =>
      (await ctx.repos.machines.getOne({ where: { slug: { eq: slug } } })).id;
    // This Lore installs 1.4.0.
    await online(ctx, await id("older"), "1.3.0-q5218");
    await online(ctx, await id("same"), "1.4.0-rc.1");
    await online(ctx, await id("newer"), "1.5.0-q1");
    await online(ctx, await id("built"), "1.3.0-12-g4ad66a8");

    const { items } = await ctx.api.listMachines({ params }, { user: ada });
    const upgradable = Object.fromEntries(
      items.map((it) => [it.slug, it.upgradable]),
    );
    expect(upgradable).toEqual({
      older: true,
      same: true,
      newer: false,
      built: false,
    });
    expect(items.find((it) => it.slug === "older")!.summary?.version).toBe(
      "custom",
    );

    const all = await ctx.api.upgradeAllMachines(
      { params, body: {} },
      { user: ada },
    );
    expect(all.queued).toEqual([
      { slug: "older", version: "1.4.0" },
      { slug: "same", version: "1.4.0" },
    ]);
    expect(
      Object.fromEntries(all.skipped.map((it) => [it.slug, it.reason])),
    ).toEqual({
      built: expect.stringMatching(/no release version/),
      newer: expect.stringMatching(/does not take a machine back/),
    });
    await expect(
      ctx.api.upgradeMachine(
        {
          params: { ...params, machine: "older" },
          body: { version: "1.4.1-rc.1" },
        },
        { user: ada },
      ),
    ).rejects.toThrow(/not a version/);
  });

  it("records a deferred pending upgrade while write jobs run, drains to 0, holds new jobs, supports offline/cancel/replace/upgradeAll, and reopens on ack (#Q5687)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: project.id, machine: "box" };
    const minted = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );
    const id = minted.machine.id;
    await online(ctx, id, "1.3.0");
    await ctx.repos.inventories.create({
      machineId: id,
      at: new Date().toISOString(),
      data: {
        runners: {
          user: "bay",
          asSelf: false,
          running: [],
          lanes: { write: 2, read: 2, chat: 2 },
          tools: [
            { kind: "agent", name: "claude", found: true, signedIn: true },
          ],
        },
      },
    });
    const hostJobs = ctx.alepha.inject(HostJobService);
    const createJob = (
      lane: "write" | "read" | "chat",
      status: "running" | "queued" = "running",
      workspace = "w",
    ) =>
      ctx.repos.jobs.create({
        projectId: project.id,
        machineId: id,
        kind: "agent",
        status,
        queuedAt: new Date().toISOString(),
        input: {
          agent: "claude",
          hostLogin: true,
          workspace,
          prompt: "p",
          timeoutSeconds: 60,
          lane,
        },
      });

    // 1. Running write job -> upgrade recorded as pending, not refused.
    const writer = await createJob("write", "running", "w1");
    const pendingRes = await ctx.api.upgradeMachine(
      { params, body: {} },
      { user: ada },
    );
    expect(pendingRes).toEqual({ version: "1.4.0", pending: true });
    expect(
      await ctx.repos.commands.findMany({
        where: { machineId: { eq: id }, kind: { eq: "upgrade" } },
      }),
    ).toHaveLength(0);

    // Detail & list expose pendingUpgradeVersion.
    const detailPending = await ctx.api.getMachine({ params }, { user: ada });
    expect(detailPending.pendingUpgradeVersion).toBe("1.4.0");

    // 2. Replace target version while pending -> updates version, never queues two.
    const replaced = await ctx.api.upgradeMachine(
      { params, body: { version: "1.4.1" } },
      { user: ada },
    );
    expect(replaced).toEqual({ version: "1.4.1", pending: true });
    expect(
      (await ctx.api.getMachine({ params }, { user: ada }))
        .pendingUpgradeVersion,
    ).toBe("1.4.1");

    // 3. New queued top-level job is held while upgrade is pending, whereas
    // a child job whose parent is already running still dispatches (no deadlock).
    const waitingJob = await createJob("write", "queued", "w2");
    await ctx.repos.jobs.updateById(writer.id, {
      commandId: "00000000-0000-4000-8000-000000000001",
    });
    const childJob = await ctx.repos.jobs.create({
      projectId: project.id,
      machineId: id,
      kind: "agent",
      status: "queued",
      parentJobId: writer.id,
      queuedAt: new Date(
        ctx.alepha.inject(DateTimeProvider).nowMillis(),
      ).toISOString(),
      input: {
        agent: "claude",
        hostLogin: true,
        workspace: "w1",
        prompt: "child",
        timeoutSeconds: 60,
        lane: "write",
      },
    });
    await hostJobs.pump(id);
    expect((await ctx.repos.jobs.getById(waitingJob.id)).status).toBe("queued");
    const dispatchedChild = await ctx.repos.jobs.getById(childJob.id);
    expect(dispatchedChild.status).toBe("running");
    await ctx.alepha.inject(MachineCommandService).ack(id, {
      type: "ack",
      id: dispatchedChild.commandId!,
      status: "done",
    });
    await ctx.repos.jobs.updateById(writer.id, { commandId: null as never });

    // 4. upgradeAll reports pending (not skipped) and can cancel all pending.
    const allPending = await ctx.api.upgradeAllMachines(
      { params: { projectId: project.id }, body: {} },
      { user: ada },
    );
    expect(allPending.pending).toEqual([{ slug: "box", version: "1.4.0" }]);
    expect(allPending.skipped).toEqual([]);

    const allCancelled = await ctx.api.upgradeAllMachines(
      { params: { projectId: project.id }, body: { cancel: true } },
      { user: ada },
    );
    expect(allCancelled.cancelled).toEqual([{ slug: "box", version: "1.4.0" }]);
    expect(
      (await ctx.api.getMachine({ params }, { user: ada }))
        .pendingUpgradeVersion,
    ).toBeUndefined();
    // Cancelling reopened the queue immediately so waitingJob dispatched!
    expect((await ctx.repos.jobs.getById(waitingJob.id)).status).toBe(
      "running",
    );

    // 5. Re-pend upgrade, cancel via single machine endpoint, then re-pend and drain offline.
    await ctx.api.upgradeMachine({ params, body: {} }, { user: ada });
    const cancelledOne = await ctx.api.upgradeMachine(
      { params, body: { cancel: true } },
      { user: ada },
    );
    expect(cancelledOne).toEqual({ cancelled: true, version: "1.4.0" });

    // Re-pend while two write jobs run, then take machine offline before they finish.
    await ctx.api.upgradeMachine({ params, body: {} }, { user: ada });
    const queuedAfter = await createJob("write", "queued", "w3");
    const dt = ctx.alepha.inject(DateTimeProvider);
    const offlineAt = new Date(dt.nowMillis() + 1_000).toISOString();
    await ctx.repos.machines.updateById(id, {
      disconnectedAt: offlineAt,
      offlineSince: offlineAt,
    });
    const endJob = async (jobId: string) => {
      const row = await ctx.repos.jobs.getById(jobId);
      if (row.commandId) {
        await ctx.alepha
          .inject(MachineCommandService)
          .ack(id, { type: "ack", id: row.commandId, status: "done" });
      } else {
        await hostJobs.cancel(jobId);
      }
    };
    await endJob(writer.id);
    await endJob(waitingJob.id);
    // Still offline -> pendingUpgradeVersion preserved, no command sent yet.
    expect((await ctx.repos.machines.getById(id)).pendingUpgradeVersion).toBe(
      "1.4.0",
    );
    expect(
      await ctx.repos.commands.findMany({
        where: { machineId: { eq: id }, kind: { eq: "upgrade" } },
      }),
    ).toHaveLength(0);
    expect((await ctx.repos.jobs.getById(queuedAfter.id)).status).toBe(
      "queued",
    );

    // 6. Machine reconnects (online + machine:hello) -> upgrade sent once idle!
    const backAt = new Date(dt.nowMillis() + 2_000).toISOString();
    await ctx.repos.machines.updateById(id, {
      connectedAt: backAt,
      lastSeenAt: backAt,
      offlineSince: null as never,
      version: "1.3.0",
    });
    await ctx.alepha.events.emit("machine:hello", { machineId: id });
    const upgradeCmds = await ctx.repos.commands.findMany({
      where: { machineId: { eq: id }, kind: { eq: "upgrade" } },
    });
    expect(upgradeCmds).toHaveLength(1);
    expect(upgradeCmds[0]!.payload.version).toBe("1.4.0");
    expect(
      (await ctx.repos.machines.getById(id)).pendingUpgradeVersion,
    ).toBeUndefined();
    // AgentHostRef marks machine stopping while the upgrade command is open,
    // so CI scheduler does not claim queued runs onto it during upgrade.
    const hostJobsPort = ctx.alepha.inject(HostJobs);
    const hostsWhileUpgrading = await hostJobsPort.agentHosts(project.id);
    expect(hostsWhileUpgrading.find((h) => h.id === id)?.stopping).toBe(true);
    // Queued job is still held while upgrade command is open.
    await hostJobs.pump(id);
    expect((await ctx.repos.jobs.getById(queuedAfter.id)).status).toBe(
      "queued",
    );

    // 7. New Bay acks upgrade done -> queue reopens, stopping clears, and
    // machine:inventory wakes external schedulers (CI).
    const inventoryEvents: string[] = [];
    ctx.alepha.events.on("machine:inventory", ({ machineId }) => {
      inventoryEvents.push(machineId);
    });
    await ctx.alepha
      .inject(MachineCommandService)
      .ack(id, { type: "ack", id: upgradeCmds[0]!.id, status: "done" });
    expect((await ctx.repos.jobs.getById(queuedAfter.id)).status).toBe(
      "running",
    );
    expect(inventoryEvents).toContain(id);
    const hostsAfterAck = await hostJobsPort.agentHosts(project.id);
    expect(hostsAfterAck.find((h) => h.id === id)?.stopping).toBeUndefined();

    // 8. Drain to 0 while online -> last write job ending sends upgrade immediately!
    await endJob(queuedAfter.id);
    await ctx.repos.machines.updateById(id, { version: "1.3.0" });
    const onlineWriter = await createJob("write", "running", "w-online");
    const onlinePending = await ctx.api.upgradeMachine(
      { params, body: {} },
      { user: ada },
    );
    expect(onlinePending).toEqual({ version: "1.4.0", pending: true });
    await endJob(onlineWriter.id);
    const afterOnlineDrain = await ctx.repos.commands.findMany({
      where: { machineId: { eq: id }, kind: { eq: "upgrade" } },
    });
    expect(afterOnlineDrain).toHaveLength(2);
    await ctx.alepha
      .inject(MachineCommandService)
      .ack(id, { type: "ack", id: afterOnlineDrain[1]!.id, status: "done" });

    // 9. Read/chat jobs do NOT defer an upgrade: sent immediately when 0 write jobs run.
    await ctx.repos.machines.updateById(id, { version: "1.3.0" });
    await createJob("read", "running", "r1");
    await createJob("chat", "running", "c1");
    const immediate = await ctx.api.upgradeMachine(
      { params, body: {} },
      { user: ada },
    );
    expect(immediate.pending).toBe(false);
    expect(immediate.commandId).toBeTruthy();
    expect(immediate.version).toBe("1.4.0");
  });

  it("closes deferred-upgrade TOCTOU drain, busy/pulling requeue, sweep, and cancel-resurrection races (#Q5729)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: project.id, machine: "race-box" };
    const minted = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "race-box" } },
      { user: ada },
    );
    const id = minted.machine.id;
    const dt = ctx.alepha.inject(DateTimeProvider);
    const hostJobs = ctx.alepha.inject(HostJobService);
    const commands = ctx.alepha.inject(MachineCommandService);
    const consoleSvc = ctx.alepha.inject(MachineConsoleService);

    await online(ctx, id, "1.3.0");
    await setTestRunners(ctx.alepha, id, {
      lanes: { write: 1, read: 2, chat: 1 },
    });

    const createRunningWriteJob = async (name: string) => {
      const job = await ctx.repos.jobs.create({
        projectId: project.id,
        machineId: id,
        kind: "agent",
        status: "running",
        input: {
          agent: "claude",
          hostLogin: true,
          workspace: name,
          prompt: "p",
          timeoutSeconds: 60,
          lane: "write",
        },
        queuedAt: dt.nowISOString(),
        startedAt: dt.nowISOString(),
      });
      const cmd = await commands.enqueue(
        await ctx.repos.machines.getById(id),
        {
          kind: "job-run",
          payload: { app: "", environment: "", jobId: job.id },
        },
        ada.id,
      );
      await ctx.repos.jobs.updateById(job.id, { commandId: cmd.id });
      return { job, cmd };
    };

    // (a) TOCTOU: last running write job finishes right between
    // runningWriteJobsCount() and writing pendingUpgradeVersion in upgrade().
    const { job: toctouJob } = await createRunningWriteJob("toctou-1");
    let endDuringUpgrade = true;
    ctx.alepha.events.on("repository:update:before", async ({ tableName }) => {
      if (endDuringUpgrade && tableName === "machines") {
        endDuringUpgrade = false;
        await ctx.repos.jobs.updateById(toctouJob.id, {
          status: "succeeded",
          endedAt: dt.nowISOString(),
        });
      }
    });

    const toctouRes = await ctx.api.upgradeMachine(
      { params, body: {} },
      { user: ada },
    );
    expect(toctouRes.pending).toBe(false);
    expect(toctouRes.commandId).toBeTruthy();
    expect(
      (await ctx.repos.machines.getById(id)).pendingUpgradeVersion,
    ).toBeUndefined();
    await commands.ack(id, {
      type: "ack",
      id: toctouRes.commandId!,
      status: "done",
    });

    // (b) Sole running write job acks STEP_BUSY -> requeued and pending upgrade flushes immediately!
    await ctx.repos.machines.updateById(id, { version: "1.3.0" });
    const { job: busyJob, cmd: busyCmd } =
      await createRunningWriteJob("busy-1");
    const pendingBusy = await ctx.api.upgradeMachine(
      { params, body: {} },
      { user: ada },
    );
    expect(pendingBusy.pending).toBe(true);

    await commands.ack(id, {
      type: "ack",
      id: busyCmd.id,
      status: "failed",
      step: "busy",
      reason: "write slot full",
    });

    expect((await ctx.repos.jobs.getById(busyJob.id)).status).toBe("queued");
    expect(
      (await ctx.repos.machines.getById(id)).pendingUpgradeVersion,
    ).toBeUndefined();
    const afterBusyCmds = await ctx.repos.commands.findMany({
      where: {
        machineId: { eq: id },
        kind: { eq: "upgrade" },
        status: { inArray: ["pending", "sent", "running"] },
      },
    });
    expect(afterBusyCmds).toHaveLength(1);
    // Cancel the queued busyJob BEFORE finishing the upgrade so pump() doesn't restart it.
    await hostJobs.cancel(busyJob.id);
    await commands.ack(id, {
      type: "ack",
      id: afterBusyCmds[0]!.id,
      status: "done",
    });

    // (b2) Sole running write job fails at step: "pulling" (requeued once) -> flushes pending upgrade!
    await ctx.repos.machines.updateById(id, { version: "1.3.0" });
    const { job: pullJob, cmd: pullCmd } =
      await createRunningWriteJob("pull-1");
    expect(
      (await ctx.api.upgradeMachine({ params, body: {} }, { user: ada }))
        .pending,
    ).toBe(true);

    await commands.ack(id, {
      type: "ack",
      id: pullCmd.id,
      status: "failed",
      step: "pulling",
      reason: "transient 502",
    });
    expect((await ctx.repos.jobs.getById(pullJob.id)).status).toBe("queued");
    expect(
      (await ctx.repos.machines.getById(id)).pendingUpgradeVersion,
    ).toBeUndefined();
    const afterPullCmds = await ctx.repos.commands.findMany({
      where: {
        machineId: { eq: id },
        kind: { eq: "upgrade" },
        status: { inArray: ["pending", "sent", "running"] },
      },
    });
    expect(afterPullCmds).toHaveLength(1);
    await hostJobs.cancel(pullJob.id);
    await commands.ack(id, {
      type: "ack",
      id: afterPullCmds[0]!.id,
      status: "done",
    });

    // (b3) Sweep recovery: machine stuck with pendingUpgradeVersion and 0 running write jobs.
    await ctx.repos.machines.updateById(id, {
      version: "1.3.0",
      pendingUpgradeVersion: "1.4.0",
      pendingUpgradeBy: ada.id,
      pendingUpgradeAt: dt.nowISOString(),
    });
    await hostJobs.sweep();
    expect(
      (await ctx.repos.machines.getById(id)).pendingUpgradeVersion,
    ).toBeUndefined();
    const afterSweepCmds = await ctx.repos.commands.findMany({
      where: {
        machineId: { eq: id },
        kind: { eq: "upgrade" },
        status: { inArray: ["pending", "sent", "running"] },
      },
    });
    expect(afterSweepCmds).toHaveLength(1);
    await commands.ack(id, {
      type: "ack",
      id: afterSweepCmds[0]!.id,
      status: "done",
    });

    // (c) Atomic transaction rollback + concurrent cancelPendingUpgrade never resurrects pending upgrade.
    await ctx.repos.machines.updateById(id, {
      version: "1.3.0",
      pendingUpgradeVersion: "1.4.0",
      pendingUpgradeBy: ada.id,
      pendingUpgradeAt: dt.nowISOString(),
    });

    let failCreate = true;
    ctx.alepha.events.on("repository:create:before", ({ tableName }) => {
      if (failCreate && tableName === "machine_commands") {
        throw new Error("simulated command insert failure");
      }
    });
    await expect(consoleSvc.tryFlushPendingUpgrade(id)).rejects.toThrow(
      "simulated command insert failure",
    );
    failCreate = false;
    // Transaction rolled back cleanly -> pendingUpgradeVersion preserved, 0 open upgrade commands.
    expect((await ctx.repos.machines.getById(id)).pendingUpgradeVersion).toBe(
      "1.4.0",
    );

    // Now cancel concurrently before flush runs -> flush sees cancelled state and never resurrects.
    await consoleSvc.cancelPendingUpgrade(await ctx.repos.machines.getById(id));
    expect(await consoleSvc.tryFlushPendingUpgrade(id)).toBe(false);
    expect(
      (await ctx.repos.machines.getById(id)).pendingUpgradeVersion,
    ).toBeUndefined();
    const openUpgrades = await ctx.repos.commands.findMany({
      where: {
        machineId: { eq: id },
        kind: { eq: "upgrade" },
        status: { inArray: ["pending", "sent", "running"] },
      },
    });
    expect(openUpgrades).toHaveLength(0);
  });

  it("queues a Bay restart, refused offline and under a running job, and reads an older Bay's refusal as needing an upgrade (#Q5284)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: project.id, machine: "box" };
    const minted = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );
    const id = minted.machine.id;

    await expect(
      ctx.api.restartMachine({ params }, { user: ada }),
    ).rejects.toThrow(/not connected/);

    await online(ctx, id, "1.4.0");
    const job = await ctx.repos.jobs.create({
      projectId: project.id,
      machineId: id,
      kind: "agent",
      status: "running",
      queuedAt: new Date().toISOString(),
      input: { workspace: "w", prompt: "p", timeoutSeconds: 60 },
    });
    await expect(
      ctx.api.restartMachine({ params }, { user: ada }),
    ).rejects.toThrow(ConflictError);
    await ctx.repos.jobs.updateById(job.id, { status: "succeeded" });

    const commands = ctx.alepha.inject(MachineCommandService);
    const first = await ctx.api.restartMachine({ params }, { user: ada });
    const row = (id: string) =>
      ctx.repos.commands.getOne({ where: { id: { eq: id } } });
    expect(await row(first.commandId)).toMatchObject({
      kind: "bay-restart",
      timeoutSeconds: 120,
    });
    // Bay acks running, restarts, and the new process acks done.
    await commands.ack(id, {
      type: "ack",
      id: first.commandId,
      status: "running",
      step: "restarting",
    });
    await commands.ack(id, {
      type: "ack",
      id: first.commandId,
      status: "done",
    });
    expect((await row(first.commandId)).status).toBe("done");

    // A Bay that predates the kind.
    const second = await ctx.api.restartMachine({ params }, { user: ada });
    await commands.ack(id, {
      type: "ack",
      id: second.commandId,
      status: "failed",
      reason: 'This Bay does not run "bay-restart"',
    });
    expect(await row(second.commandId)).toMatchObject({
      status: "failed",
      reason: MachineCommandService.NEEDS_UPGRADE,
    });
  });

  it("queues a scale of an app the machine lists, and refuses one it does not or a machine offline", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const minted = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );
    const params = { projectId: project.id, machine: "box" };
    const scale = (app: string, replicas = 3) =>
      ctx.api.scaleMachineApp(
        { params, body: { app, environment: "next", replicas } },
        { user: ada },
      );

    await expect(scale("shop.web")).rejects.toThrow(BadRequestError);

    await online(ctx, minted.machine.id, "1.4.0");
    await ctx.repos.inventories.create({
      machineId: minted.machine.id,
      at: new Date().toISOString(),
      data: { apps: { list: [{ name: "shop.web", env: "next" }] } },
    });
    await expect(scale("shop.api")).rejects.toThrow(
      /runs no app shop.api\/next/,
    );

    const { commandId } = await scale("shop.web");
    const command = await ctx.repos.commands.findById(commandId);
    expect(command).toMatchObject({ kind: "scale" });
    expect(command!.payload).toMatchObject({
      app: "shop.web",
      environment: "next",
      replicas: 3,
    });
  });

  it("lists a machine's commands narrowed by kind, status, day and reason, a page at a time (#Q5214)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const { machine } = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );
    const add = (
      kind: "deploy" | "upgrade" | "job-run",
      status: "pending" | "running" | "done" | "failed",
      createdAt: string,
      reason?: string,
    ) =>
      ctx.repos.commands.create({
        machineId: machine.id,
        kind,
        status,
        payload: { app: "", environment: "" },
        timeoutSeconds: 60,
        createdAt,
        ...(reason ? { reason } : {}),
      });
    await add("deploy", "done", "2026-12-01T10:00:00.000Z");
    await add(
      "deploy",
      "failed",
      "2026-12-02T10:00:00.000Z",
      "image pull refused",
    );
    await add("upgrade", "done", "2026-12-03T10:00:00.000Z");
    await add("job-run", "running", "2026-12-04T10:00:00.000Z");
    await add("job-run", "failed", "2026-12-05T10:00:00.000Z", "disk full");
    const list = (query: Record<string, unknown>) =>
      ctx.api.listMachineCommands(
        { params: { projectId: project.id, machine: "box" }, query },
        { user: ada },
      );
    const kinds = (items: { kind: string; status: string }[]) =>
      items.map((it) => `${it.kind}:${it.status}`);

    const all = await list({});
    expect(all.total).toBe(5);
    expect(kinds(all.items)).toEqual([
      "job-run:failed",
      "job-run:running",
      "upgrade:done",
      "deploy:failed",
      "deploy:done",
    ]);

    const deploysAndUpgrades = await list({ kind: "deploy,upgrade" });
    expect(deploysAndUpgrades.total).toBe(3);

    const failed = await list({ status: "failed" });
    expect(kinds(failed.items)).toEqual(["job-run:failed", "deploy:failed"]);

    const days = await list({ createdAt: ["2026-12-02", "2026-12-03"] });
    expect(kinds(days.items)).toEqual(["upgrade:done", "deploy:failed"]);

    const pulled = await list({ search: "pull" });
    expect(kinds(pulled.items)).toEqual(["deploy:failed"]);

    // Paging: the total counts past the page, the offset moves through it.
    const first = await list({ limit: 2 });
    const second = await list({ limit: 2, offset: 2 });
    expect(first.total).toBe(5);
    expect(kinds(first.items)).toEqual(["job-run:failed", "job-run:running"]);
    expect(kinds(second.items)).toEqual(["upgrade:done", "deploy:failed"]);
  });

  it("clears a command's running step once it ends with no step of its own (#Q5214)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const { machine } = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );
    const command = await ctx.repos.commands.create({
      machineId: machine.id,
      kind: "deploy",
      status: "sent",
      payload: { app: "web", environment: "production" },
      timeoutSeconds: 60,
    });
    const acks = ctx.alepha.inject(MachineCommandService);
    await acks.ack(machine.id, {
      type: "ack",
      id: command.id,
      status: "running",
      step: "running",
    });
    expect((await ctx.repos.commands.findById(command.id))?.step).toBe(
      "running",
    );
    await acks.ack(machine.id, { type: "ack", id: command.id, status: "done" });
    const done = await ctx.repos.commands.findById(command.id);
    expect(done?.status).toBe("done");
    expect(done?.step).toBeUndefined();

    // One acked before the fix keeps its row, and the list hides the step.
    await ctx.repos.commands.updateById(command.id, { step: "running" });
    const { items } = await ctx.api.listMachineCommands(
      { params: { projectId: project.id, machine: "box" }, query: {} },
      { user: ada },
    );
    expect(items[0].step).toBeUndefined();

    // A failure keeps the stage it reached: where it failed is the point.
    const deploying = await ctx.repos.commands.create({
      machineId: machine.id,
      kind: "deploy",
      status: "sent",
      payload: { app: "web", environment: "production" },
      timeoutSeconds: 60,
    });
    await acks.ack(machine.id, {
      type: "ack",
      id: deploying.id,
      status: "running",
      step: "downloading",
    });
    await acks.ack(machine.id, {
      type: "ack",
      id: deploying.id,
      status: "failed",
      reason: "image pull refused",
    });
    expect((await ctx.repos.commands.findById(deploying.id))?.step).toBe(
      "downloading",
    );
  });

  it("keeps the configuration secrets a new tree leaves out, and sets the ingress", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const minted = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );
    const at = { projectId: project.id, machine: "box" };

    await ctx.api.configureMachine(
      {
        params: at,
        body: {
          config: {
            apps: {
              enabled: true,
              backup: { bucket: "b", secretAccessKey: "s3-secret" },
            },
          },
        },
      },
      { user: ada },
    );
    const second = await ctx.api.configureMachine(
      {
        params: at,
        body: { config: { apps: { enabled: true, backup: { bucket: "b2" } } } },
      },
      { user: ada },
    );
    expect(second.revision).toBe(2);
    const service = ctx.alepha.inject(MachineService);
    const row = (await ctx.repos.machines.findById(minted.machine.id))!;
    expect(await service.openSecrets(row)).toEqual({
      "apps:backup:secretAccessKey": "s3-secret",
    });
    expect(JSON.stringify(row.config)).not.toContain("s3-secret");

    await expect(
      ctx.api.setMachineIngress(
        { params: at, body: { mode: "caddy" } },
        { user: ada },
      ),
    ).rejects.toThrow(/ACME email/);
    const ingress = await ctx.api.setMachineIngress(
      { params: at, body: { mode: "cloudflare", tunnelToken: "eyJ-token" } },
      { user: ada },
    );
    expect(ingress).toMatchObject({ mode: "cloudflare", tunnelTokenSet: true });
    expect(JSON.stringify(ingress)).not.toContain("eyJ-token");
    const detail = await ctx.api.getMachine({ params: at }, { user: ada });
    expect(detail.configSecretKeys).toEqual([
      "apps:ingress:cloudflare:tunnelToken",
      "apps:backup:secretAccessKey",
    ]);
    expect(detail.ingress).toBe("cloudflare");
    expect(detail.config?.apps?.backup?.bucket).toBe("b2");

    // A whole tree Bay would refuse is refused before it is stored, naming
    // the key (#Q5299).
    await expect(
      ctx.api.configureMachine(
        {
          params: at,
          body: { config: { runners: { idleTimeout: "30" } } },
        },
        { user: ada },
      ),
    ).rejects.toThrow(/runners:idleTimeout/);
  });

  it("patches some config keys and keeps the rest, refusing a stale revision and the keys it does not own (#Q5283)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const minted = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );
    const at = { projectId: project.id, machine: "box" };
    await ctx.api.configureMachine(
      {
        params: at,
        body: {
          config: {
            apps: { enabled: true, backup: { secretAccessKey: "s3-secret" } },
            runners: { enabled: true, concurrency: { write: 1, read: 3 } },
          },
        },
      },
      { user: ada },
    );

    const patched = await ctx.api.patchMachineConfig(
      {
        params: at,
        body: {
          set: {
            "runners:concurrency:write": 2,
            "runners:memoryMax": "85%",
          },
          expectedRevision: 1,
        },
      },
      { user: ada },
    );
    expect(patched.revision).toBe(2);
    const row = (await ctx.repos.machines.findById(minted.machine.id))!;
    // Untouched keys stay, the secret included.
    expect(row.config).toEqual({
      apps: { enabled: true, backup: {} },
      runners: {
        enabled: true,
        concurrency: { write: 2, read: 3 },
        memoryMax: "85%",
      },
    });
    expect(await ctx.alepha.inject(MachineService).openSecrets(row)).toEqual({
      "apps:backup:secretAccessKey": "s3-secret",
    });

    // null removes a key; with no expectedRevision it applies to the latest.
    await ctx.api.patchMachineConfig(
      { params: at, body: { set: { "runners:memoryMax": null } } },
      { user: ada },
    );
    const after = (await ctx.repos.machines.findById(minted.machine.id))!;
    expect(after.configRevision).toBe(3);
    expect(
      (after.config as { runners: Record<string, unknown> }).runners,
    ).not.toHaveProperty("memoryMax");

    // A revision read before the last write is refused, and writes nothing.
    await expect(
      ctx.api.patchMachineConfig(
        {
          params: at,
          body: { set: { "runners:enabled": false }, expectedRevision: 2 },
        },
        { user: ada },
      ),
    ).rejects.toThrow(ConflictError);
    for (const key of [
      "runners:path",
      "runners:user",
      "runners",
      "lore:url",
      "apps:ingress:cloudflare:tunnelId",
      // Under a key the machine owns, and into an object's prototype.
      "runners:path:x",
      "__proto__:polluted",
      "runners:__proto__:polluted",
      "apps:constructor:prototype",
      "not a key",
    ]) {
      await expect(
        ctx.api.patchMachineConfig(
          { params: at, body: { set: { [key]: "x" } } },
          { user: ada },
        ),
        key,
      ).rejects.toThrow(BadRequestError);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    // A value Bay would refuse is refused here, before it is stored.
    for (const set of [
      { "runners:memoryMax": "10M" },
      { "runners:memoryMax": "150%" },
      { "runners:concurrency:write": -1 },
      { "runners:concurrency:read": "two" },
      // Checked against Bay's own schema, shared through @lore/core/machine
      // (#Q5299): a duration needs its unit, an enum its values.
      { "metrics:interval": "60" },
      { "apps:backup:target": "ftp" },
      { "apps:backup:endpoint": "not a url" },
    ]) {
      await expect(
        ctx.api.patchMachineConfig(
          { params: at, body: { set } },
          { user: ada },
        ),
        JSON.stringify(set),
      ).rejects.toThrow(BadRequestError);
    }
    // A write based on a revision another write moved past lands nowhere:
    // the patch it carries is refused rather than dropping the other's keys.
    expect(
      await ctx.alepha
        .inject(MachineService)
        .setConfig(minted.machine.id, { runners: { enabled: false } }, 2),
    ).toBeUndefined();
    expect(
      (await ctx.repos.machines.findById(minted.machine.id))!.configRevision,
    ).toBe(3);

    // A copy stored before the check (#Q5299) does not block an unrelated
    // save, and a save that repairs it goes through.
    await ctx.repos.machines.updateById(minted.machine.id, {
      config: { metrics: { interval: "60" }, runners: { enabled: true } },
    });
    await ctx.api.patchMachineConfig(
      { params: at, body: { set: { "runners:concurrency:write": 3 } } },
      { user: ada },
    );
    await ctx.api.patchMachineConfig(
      { params: at, body: { set: { "metrics:interval": "2m" } } },
      { user: ada },
    );
    expect(
      (await ctx.repos.machines.findById(minted.machine.id))!.config,
    ).toMatchObject({
      metrics: { interval: "2m" },
      runners: { enabled: true, concurrency: { write: 3 } },
    });
  });

  it("gates every act on machine:* in the home project, and reading on machine:read", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const grace = await user(ctx, "grace");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    await createTestMemberByProjectId(ctx.alepha, project.id, grace.id);
    const params = { projectId: project.id };
    await ctx.api.createMachine(
      { params, body: { slug: "box" } },
      { user: ada },
    );

    // A member reads, and is told they may do nothing else.
    const { items } = await ctx.api.listMachines({ params }, { user: grace });
    expect(items[0]!.can).toEqual({
      update: false,
      delete: false,
      lend: false,
    });
    await expect(
      ctx.api.createMachine(
        { params, body: { slug: "mine" } },
        { user: grace },
      ),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      ctx.api.upgradeAllMachines({ params, body: {} }, { user: grace }),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      ctx.api.deleteMachine(
        { params: { ...params, machine: "box" } },
        { user: grace },
      ),
    ).rejects.toThrow(ForbiddenError);

    // A rank carrying machine:update does it.
    await ctx.alepha.inject(RankService).save(
      await ctx.alepha
        .inject(ProjectSecurityService)
        .organizationIdOf(project.id),
      {
        key: "ops",
        name: "Ops",
        permissions: ["project:read", "machine:read", "machine:update"],
      },
      ada,
    );
    await createTestMemberByProjectId(ctx.alepha, project.id, grace.id, {
      rank: "ops",
    });
    const renamed = await ctx.api.updateMachine(
      { params: { ...params, machine: "box" }, body: { slug: "box-2" } },
      { user: grace },
    );
    expect(renamed.slug).toBe("box-2");
  });

  it("sets and clears a machine's disk and memory thresholds (#Q5289)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const at = { projectId: project.id, machine: "box" };
    await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );

    const set = await ctx.api.updateMachine(
      { params: at, body: { alertDiskPercent: 85, alertMemoryPercent: 90 } },
      { user: ada },
    );
    expect(set).toMatchObject({ alertDiskPercent: 85, alertMemoryPercent: 90 });

    // null turns one off and leaves the other alone.
    const cleared = await ctx.api.updateMachine(
      { params: at, body: { alertDiskPercent: null } },
      { user: ada },
    );
    expect(cleared.alertDiskPercent).toBeUndefined();
    expect(cleared.alertMemoryPercent).toBe(90);

    // A moved threshold drops the alert raised against the old line, so the
    // next reading over the new one raises again; the other alert stays.
    const row = (await ctx.repos.machines.findById(set.id))!;
    await ctx.repos.machines.updateById(row.id, {
      resourceAlerts: {
        memory: "2026-12-16T10:00:00.000Z",
        disk: "2026-12-16T10:00:00.000Z",
      },
    });
    await ctx.api.updateMachine(
      { params: at, body: { alertMemoryPercent: 95 } },
      { user: ada },
    );
    expect((await ctx.repos.machines.findById(row.id))!.resourceAlerts).toEqual(
      {
        disk: "2026-12-16T10:00:00.000Z",
      },
    );

    await expect(
      ctx.api.updateMachine(
        { params: at, body: { alertMemoryPercent: 101 } },
        { user: ada },
      ),
    ).rejects.toThrow();
  });

  it("lends with machine:lend in both projects, and never deletes one an app uses", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const grace = await user(ctx, "grace");
    const home = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const theirs = await createTestProject(ctx.alepha, {
      createdBy: grace.id,
    });
    const minted = await ctx.api.createMachine(
      { params: { projectId: home.id }, body: { slug: "box" } },
      { user: ada },
    );
    const at = { projectId: home.id, machine: "box" };

    // Ada is not in Grace's project: the loan is refused there.
    await expect(
      ctx.api.lendMachine(
        { params: at, body: { projectId: theirs.id } },
        { user: ada },
      ),
    ).rejects.toThrow(ForbiddenError);
    await createTestMemberByProjectId(ctx.alepha, theirs.id, ada.id, {
      rank: "admin",
    });
    const lent = await ctx.api.lendMachine(
      { params: at, body: { projectId: theirs.id } },
      { user: ada },
    );
    expect(lent.projectIds.toSorted((a, b) => a - b)).toEqual(
      [home.id, theirs.id].toSorted((a, b) => a - b),
    );

    // The borrower sees it, cannot manage it.
    const borrowed = await ctx.api.listMachines(
      { params: { projectId: theirs.id } },
      { user: grace },
    );
    expect(borrowed.items[0]).toMatchObject({ slug: "box", home: false });
    await expect(
      ctx.api.updateMachine(
        {
          params: { projectId: theirs.id, machine: "box" },
          body: { label: "mine now" },
        },
        { user: grace },
      ),
    ).rejects.toThrow(/belongs to another project/);

    await ctx.repos.instances.create({
      projectId: home.id,
      app: "crm",
      env: "production",
      machineId: minted.machine.id,
    } as never);
    await expect(
      ctx.api.deleteMachine({ params: at }, { user: ada }),
    ).rejects.toThrow(/app crm\/production/);
    await ctx.repos.instances.deleteMany({ app: { eq: "crm" } });
    await ctx.api.deleteMachine({ params: at }, { user: ada });
    expect(await ctx.repos.machines.count()).toBe(0);
  });

  it("sets the project's default machine, held or borrowed, only one that runs jobs (#Q5266)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const grace = await user(ctx, "grace");
    const home = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const theirs = await createTestProject(ctx.alepha, {
      createdBy: grace.id,
    });
    await createTestMemberByProjectId(ctx.alepha, theirs.id, ada.id, {
      rank: "admin",
    });
    const mint = (slug: string) =>
      ctx.api.createMachine(
        { params: { projectId: home.id }, body: { slug } },
        { user: ada },
      );
    const box = await mint("box");
    const rig = await mint("rig");
    const zed = await mint("zed");
    // `box` runs no jobs; `rig` was added before `zed`.
    await ctx.repos.machines.updateById(rig.machine.id, {
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await setTestRunners(ctx.alepha, rig.machine.id, {});
    await setTestRunners(ctx.alepha, zed.machine.id, {});
    const defaults = async (projectId: number, as = ada) =>
      (
        await ctx.api.listMachines({ params: { projectId } }, { user: as })
      ).items
        .filter((it) => it.default)
        .map((it) => it.slug);

    // Nothing set: the oldest machine that runs jobs stands in.
    expect(await defaults(home.id)).toEqual(["rig"]);

    const set = await ctx.api.setDefaultMachine(
      { params: { projectId: home.id, machine: "zed" } },
      { user: ada },
    );
    expect(set).toMatchObject({ slug: "zed", default: true });
    expect(await defaults(home.id)).toEqual(["zed"]);
    expect((await ctx.repos.projects.findById(home.id))?.defaultMachineId).toBe(
      zed.machine.id,
    );

    // One that runs no jobs is refused, and the default stays.
    await expect(
      ctx.api.setDefaultMachine(
        { params: { projectId: home.id, machine: "box" } },
        { user: ada },
      ),
    ).rejects.toThrow(BadRequestError);
    expect(box.machine.default).toBeUndefined();
    expect(await defaults(home.id)).toEqual(["zed"]);

    // A borrower makes a lent machine its own default, which leaves the
    // home's untouched.
    await ctx.api.lendMachine(
      {
        params: { projectId: home.id, machine: "rig" },
        body: { projectId: theirs.id },
      },
      { user: ada },
    );
    await ctx.api.lendMachine(
      {
        params: { projectId: home.id, machine: "zed" },
        body: { projectId: theirs.id },
      },
      { user: ada },
    );
    await ctx.api.setDefaultMachine(
      { params: { projectId: theirs.id, machine: "rig" } },
      { user: grace },
    );
    expect(await defaults(theirs.id, grace)).toEqual(["rig"]);
    expect(await defaults(home.id)).toEqual(["zed"]);

    // A plain member reads the default and cannot set it.
    const linus = await user(ctx, "linus");
    await createTestMemberByProjectId(ctx.alepha, home.id, linus.id);
    await expect(
      ctx.api.setDefaultMachine(
        { params: { projectId: home.id, machine: "rig" } },
        { user: linus },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("sets a machine's New runs value per project, with machine:update in that project, and a default makes the others Spare (#Q6749)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const grace = await user(ctx, "grace");
    const home = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const theirs = await createTestProject(ctx.alepha, {
      createdBy: grace.id,
    });
    await createTestMemberByProjectId(ctx.alepha, theirs.id, ada.id, {
      rank: "admin",
    });
    const mint = (slug: string) =>
      ctx.api.createMachine(
        { params: { projectId: home.id }, body: { slug } },
        { user: ada },
      );
    await mint("box");
    const rig = await mint("rig");
    const zed = await mint("zed");
    await setTestRunners(ctx.alepha, rig.machine.id, {});
    await setTestRunners(ctx.alepha, zed.machine.id, {});
    const values = async (projectId: number, as = ada) =>
      Object.fromEntries(
        (
          await ctx.api.listMachines({ params: { projectId } }, { user: as })
        ).items.map((it) => [it.slug, it.newRuns]),
      );

    // A machine created starts on Auto.
    expect(await values(home.id)).toEqual({
      box: "auto",
      rig: "auto",
      zed: "auto",
    });

    // Set by slug or id; one that runs no jobs keeps the value for later.
    const set = await ctx.api.setMachineNewRuns(
      {
        params: { projectId: home.id, machine: "box" },
        body: { newRuns: "named" },
      },
      { user: ada },
    );
    expect(set).toMatchObject({ slug: "box", newRuns: "named" });
    await ctx.api.setMachineNewRuns(
      {
        params: { projectId: home.id, machine: rig.machine.id },
        body: { newRuns: "spare" },
      },
      { user: ada },
    );
    expect(await values(home.id)).toEqual({
      box: "named",
      rig: "spare",
      zed: "auto",
    });

    // The default makes that machine Auto and the other Auto ones Spare; a
    // By name machine stays By name.
    await ctx.api.setDefaultMachine(
      { params: { projectId: home.id, machine: "rig" } },
      { user: ada },
    );
    expect(await values(home.id)).toEqual({
      box: "named",
      rig: "auto",
      zed: "spare",
    });
    // The readers that have not moved yet still read the default.
    expect((await ctx.repos.projects.findById(home.id))?.defaultMachineId).toBe(
      rig.machine.id,
    );

    // Lent, a machine starts on Auto there, and its value there is the
    // borrower's to set, with machine:update in the borrower.
    await ctx.api.lendMachine(
      {
        params: { projectId: home.id, machine: "zed" },
        body: { projectId: theirs.id },
      },
      { user: ada },
    );
    expect(await values(theirs.id, grace)).toEqual({ zed: "auto" });
    await ctx.api.setMachineNewRuns(
      {
        params: { projectId: theirs.id, machine: "zed" },
        body: { newRuns: "named" },
      },
      { user: grace },
    );
    expect(await values(theirs.id, grace)).toEqual({ zed: "named" });
    expect((await values(home.id)).zed).toBe("spare");

    // A plain member reads the value and cannot set it.
    const linus = await user(ctx, "linus");
    await createTestMemberByProjectId(ctx.alepha, home.id, linus.id);
    expect((await values(home.id, linus)).rig).toBe("auto");
    await expect(
      ctx.api.setMachineNewRuns(
        {
          params: { projectId: home.id, machine: "zed" },
          body: { newRuns: "auto" },
        },
        { user: linus },
      ),
    ).rejects.toThrow(ForbiddenError);
  });

  it("sets the default CI machine by slug or id, and marks it apart from the default (#Q6644)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const home = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: home.id };
    const mint = async (slug: string) =>
      (await ctx.api.createMachine({ params, body: { slug } }, { user: ada }))
        .machine;
    await mint("box");
    const rig = await mint("rig");
    const zed = await mint("zed");
    await ctx.repos.machines.updateById(rig.id, {
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await setTestRunners(ctx.alepha, rig.id, {});
    await setTestRunners(ctx.alepha, zed.id, {});
    const setCi = (machineId: string | null) =>
      ctx.api.setDefaultCiMachine(
        { params, body: { machineId } },
        { user: ada },
      );
    const marks = async () =>
      (await ctx.api.listMachines({ params }, { user: ada })).items
        .filter((it) => it.default || it.defaultCi)
        .map((it) => [it.slug, it.default ?? false, it.defaultCi ?? false])
        .toSorted((a, b) => String(a[0]).localeCompare(String(b[0])));

    // Nothing set: no machine is the CI default, whatever stands in.
    expect(await marks()).toEqual([["rig", true, false]]);

    expect(await setCi("zed")).toEqual({ defaultCiMachineId: zed.id });
    expect(await marks()).toEqual([
      ["rig", true, false],
      ["zed", false, true],
    ]);
    expect(
      await ctx.api.getMachine(
        { params: { ...params, machine: "zed" } },
        { user: ada },
      ),
    ).toMatchObject({ slug: "zed", defaultCi: true });

    expect(await setCi(rig.id)).toEqual({ defaultCiMachineId: rig.id });
    expect(await marks()).toEqual([["rig", true, true]]);

    // One that runs no jobs, or that the project does not have, is refused.
    await expect(setCi("box")).rejects.toThrow(BadRequestError);
    await expect(setCi("nope")).rejects.toThrow(/not found/);
    expect(await marks()).toEqual([["rig", true, true]]);

    expect(await setCi(null)).toEqual({ defaultCiMachineId: null });
    expect(await marks()).toEqual([["rig", true, false]]);
  });

  it("mints a new enrolment token and retires the bearer", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const minted = await ctx.api.createMachine(
      { params: { projectId: project.id }, body: { slug: "box" } },
      { user: ada },
    );
    await online(ctx, minted.machine.id, "1.3.0");
    const again = await ctx.api.reenrolMachine(
      { params: { projectId: project.id, machine: "box" } },
      { user: ada },
    );
    expect(again.enrolmentToken).not.toBe(minted.enrolmentToken);
    expect(again.machine.enrolled).toBe(false);
  });

  it("records a machine's stats in the machine_gauges series with min/avg/max folds and minute buckets, keeps missing groups null-safe, and keeps the current reading on its row (#Q5310, #Q5311)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const project = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: project.id };
    const minted = await ctx.api.createMachine(
      { params, body: { slug: "box" } },
      { user: ada },
    );
    const metrics = (range: "1h" | "24h" | "7d" | "30d") =>
      ctx.api.getMachineMetrics(
        { params: { ...params, machine: "box" }, query: { range } },
        { user: ada },
      );

    // An empty machine: every bucket, none with a gauge; no summary, no
    // current reading.
    const empty = await metrics("24h");
    expect(empty.bucketSeconds).toBe(3600);
    expect(empty.points).toHaveLength(24);
    expect(
      empty.points.every((it) => Object.keys(it.gauges).length === 0),
    ).toBe(true);
    expect(empty.summary).toEqual({});
    expect(empty.last).toBeUndefined();
    expect(empty.estimated).toBe(false);
    const filled = <T extends { gauges: Record<string, unknown> }>(it: {
      points: T[];
    }) => it.points.filter((point) => Object.keys(point.gauges).length > 0);

    const now = Date.now();
    const ago = (minutes: number) =>
      new Date(now - minutes * 60_000).toISOString();
    const frame = async (minutes: number, gauges: Record<string, number>) =>
      ctx.alepha.inject(MachineService).recordStats(
        await ctx.repos.machines.getOne({
          where: { id: { eq: minted.machine.id } },
        }),
        { type: "stats", at: ago(minutes), gauges },
      );
    const load = (one: number) => ({
      "load.1": one,
      "load.5": one,
      "load.15": one,
    });
    // CPU-only frames (no memory group) must never poison memory's `min` to 0,
    // including when a second frame in the same minute bucket adds memory.
    await frame(50, { "cpu.percent": 10, ...load(1) });
    await frame(30, { "cpu.percent": 20, ...load(2) });
    await frame(30, {
      "cpu.percent": 40,
      ...load(4),
      "memory.percent": 60,
      "memory.used": 6,
      "memory.total": 10,
    });
    // A memory group sent whole counts; one missing a gauge omits the group
    // rather than writing 0 (which would drag both `avg` and `min` to 0).
    await frame(5, {
      "cpu.percent": 50,
      ...load(5),
      "memory.percent": 40,
      "memory.used": 4,
      "memory.total": 10,
      "uptime.seconds": 600,
    });
    await frame(4, { "memory.percent": 90 });

    // The last hour is 60 minute buckets with exact `min`, `avg`, and `max`.
    const hour = await metrics("1h");
    expect(hour.bucketSeconds).toBe(60);
    expect(hour.points).toHaveLength(60);
    const hourFilled = filled(hour);
    expect(hourFilled).toHaveLength(3);
    // The 30m-ago bucket folded two frames in one minute via ON CONFLICT.
    expect(hourFilled[1].gauges["cpu.percent"]).toEqual({
      min: 20,
      avg: 30,
      max: 40,
    });
    expect(hourFilled[1].gauges["memory.percent"]).toEqual({
      min: 60,
      avg: 60,
      max: 60,
    });
    expect(hour.summary["cpu.percent"]).toEqual({ min: 10, avg: 30, max: 50 });
    expect(hour.summary["load.15"]).toEqual({ min: 1, avg: 3, max: 5 });
    expect(hour.summary["memory.percent"]).toEqual({
      min: 40,
      avg: 50,
      max: 60,
    });
    expect(hour.summary["memory.total"]).toEqual({
      min: 10,
      avg: 10,
      max: 10,
    });
    // Not a series: uptime is read from the current reading only.
    expect(hour.summary["uptime.seconds"]).toBeUndefined();
    // The current reading is the machine's row: the last frame, whole.
    expect(hour.last).toEqual({
      at: ago(4),
      gauges: { "memory.percent": 90 },
    });

    // Each frame lands in the hour the machine took it.
    const day = await metrics("24h");
    expect(day.points).toHaveLength(24);
    expect(filled(day).length).toBeGreaterThanOrEqual(1);
    expect(filled(day).length).toBeLessThanOrEqual(2);
    expect(day.summary["cpu.percent"]).toEqual({ min: 10, avg: 30, max: 50 });

    // Older points past the 48h 1m-tier retention: seed into tier 0 and roll
    // up into the 1h and 1d tiers so 7d/30d queries exercise multi-tier folds
    // (absent groups stay null so min folds are never poisoned to 0).
    const analytics = ctx.alepha.inject(ProjectAnalytics);
    const provider = ctx.alepha.inject(AnalyticsProvider);
    const dataset = analytics.machineGauges.dataset;
    const seedOld = (minutes: number, cpu: number) => {
      const at = now - minutes * 60_000;
      return provider.record(dataset, [
        AnalyticsFolds.toStored(
          dataset,
          {
            hour: AnalyticsBuckets.bucket(at, "1m"),
            machineId: minted.machine.id,
            cpu,
            cpuSamples: 1,
          },
          at,
        ),
      ]);
    };
    await seedOld(3 * 24 * 60, 90);
    await seedOld(40 * 24 * 60, 99);
    await provider.rollup(
      dataset,
      0,
      AnalyticsBuckets.bucket(now - 48 * 3_600_000, "1h"),
    );
    await provider.rollup(
      dataset,
      1,
      AnalyticsBuckets.bucket(now - 30 * 86_400_000, "1d"),
    );

    const week = await metrics("7d");
    expect(week.bucketSeconds).toBe(3600);
    expect(week.points).toHaveLength(168);
    expect(filled(week).length).toBeGreaterThanOrEqual(2);
    expect(filled(week).length).toBeLessThanOrEqual(3);
    expect(week.summary["cpu.percent"]).toEqual({ min: 10, avg: 42, max: 90 });
    expect(week.summary["memory.percent"]).toEqual({
      min: 40,
      avg: 50,
      max: 60,
    });

    // Thirty days read days, the rolled-up tier past the hourly tier.
    const month = await metrics("30d");
    expect(month.bucketSeconds).toBe(86_400);
    expect(month.points).toHaveLength(30);
    expect(filled(month).length).toBeGreaterThanOrEqual(2);
    expect(filled(month).length).toBeLessThanOrEqual(3);
    expect(month.summary["cpu.percent"]).toEqual({ min: 10, avg: 42, max: 90 });

    // 1m kept 48h, 1h kept 30d, 1d kept 400d; slots pinned in their order.
    expect(analytics.machineGauges.dataset.resolution).toBe("1m");
    expect(analytics.machineGauges.dataset.retention).toEqual([
      { resolution: "1m", keep: "48h" },
      { resolution: "1h", keep: "30d" },
      { resolution: "1d", keep: "400d" },
    ]);
    expect(analytics.machineGauges.dataset.folds).toEqual({
      cpu: ["sum", "min", "max"],
      memory: ["sum", "min", "max"],
      memoryUsed: ["sum", "min", "max"],
      memoryTotal: ["sum", "min", "max"],
      disk: ["sum", "min", "max"],
      diskUsed: ["sum", "min", "max"],
      diskTotal: ["sum", "min", "max"],
      load1: ["sum", "min", "max"],
      load5: ["sum", "min", "max"],
      load15: ["sum", "min", "max"],
      swapUsed: ["sum", "min", "max"],
      swapTotal: ["sum", "min", "max"],
    });
    expect(analytics.machineGauges.dataset.slots).toEqual({
      dimensions: ["machineId"],
      measures: [
        "cpu",
        "cpuSamples",
        "memory",
        "memoryUsed",
        "memoryTotal",
        "memorySamples",
        "disk",
        "diskUsed",
        "diskTotal",
        "diskSamples",
        "load1",
        "load5",
        "load15",
        "loadSamples",
        "swapUsed",
        "swapTotal",
        "swapSamples",
      ],
    });

    // A frame older than the reading held moves the series, in its own
    // hour, never the current reading.
    await frame(3 * 60, { "cpu.percent": 70 });
    const after = await metrics("1h");
    expect(after.last?.at).toBe(ago(4));
    expect(after.summary["cpu.percent"]).toEqual({ min: 10, avg: 30, max: 50 });
    expect((await metrics("24h")).summary["cpu.percent"]).toEqual({
      min: 10,
      avg: 38,
      max: 70,
    });

    // The console's detail holds the current reading alone.
    const detail = await ctx.api.getMachine(
      { params: { ...params, machine: "box" } },
      { user: ada },
    );
    expect(detail.stats).toEqual([
      { at: ago(4), gauges: { "memory.percent": 90 } },
    ]);

    // The machine's daily means, for the hostStats tile.
    const means = await ctx.alepha
      .inject(MachineGaugeSeries)
      .dailyMeans(minted.machine.id, "cpu.percent", ago(31 * 24 * 60));
    expect(means.estimated).toBe(false);
    expect(means.series[0]?.value).toBe(90);
    // Today's frames, and yesterday's when they straddle midnight.
    expect(means.series.length).toBeGreaterThanOrEqual(2);
    expect(means.series.length).toBeLessThanOrEqual(3);

    // A clock running ahead never holds the current reading: its time is
    // Lore's at most, and the next frame replaces it.
    const ahead = new Date(now + 365 * 24 * 3_600_000).toISOString();
    await ctx.alepha.inject(MachineService).recordStats(
      await ctx.repos.machines.getOne({
        where: { id: { eq: minted.machine.id } },
      }),
      { type: "stats", at: ahead, gauges: { "cpu.percent": 1 } },
    );
    await ctx.alepha.inject(MachineService).recordStats(
      await ctx.repos.machines.getOne({
        where: { id: { eq: minted.machine.id } },
      }),
      {
        type: "stats",
        at: new Date(Date.now() + 1_000).toISOString(),
        gauges: { "cpu.percent": 2 },
      },
    );
    expect((await metrics("1h")).last?.gauges).toEqual({ "cpu.percent": 2 });
  });

  it("sums each listed machine up: load, jobs per lane, health, version and the readable projects it serves (#Q5272)", async ({
    expect,
  }) => {
    const ada = await user(ctx, "ada");
    const grace = await user(ctx, "grace");
    const home = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const theirs = await createTestProject(ctx.alepha, {
      createdBy: grace.id,
    });
    const secret = await createTestProject(ctx.alepha, { createdBy: ada.id });
    const params = { projectId: home.id };
    const box = await ctx.api.createMachine(
      { params, body: { slug: "box" } },
      { user: ada },
    );
    const mac = await ctx.api.createMachine(
      { params, body: { slug: "mac" } },
      { user: ada },
    );
    await ctx.api.createMachine(
      { params, body: { slug: "away" } },
      { user: ada },
    );
    await online(ctx, box.machine.id, "1.3.0");
    await online(ctx, mac.machine.id, "1.5.0-rc.1");
    await createTestMemberByProjectId(ctx.alepha, theirs.id, ada.id, {
      rank: "admin",
    });
    for (const projectId of [theirs.id, secret.id]) {
      await ctx.api.lendMachine(
        { params: { ...params, machine: "box" }, body: { projectId } },
        { user: ada },
      );
    }

    const runners = { lanes: { write: 2, read: 3, chat: 1 } };
    await ctx.repos.inventories.create({
      machineId: box.machine.id,
      at: new Date().toISOString(),
      data: {
        cpus: 8,
        memoryTotal: 16e9,
        runners,
        doctor: {
          checks: [
            {
              check: "apps.ingress",
              module: "ingress",
              level: "warn",
              line: "no ingress",
            },
          ],
        },
      },
    });
    await ctx.repos.inventories.create({
      machineId: mac.machine.id,
      at: new Date().toISOString(),
      data: { runners: { error: "no agent" }, doctor: { checks: [] } },
    });
    const service = ctx.alepha.inject(MachineService);
    const machine = (id: string) =>
      ctx.repos.machines.getOne({ where: { id: { eq: id } } });
    const minutesAgo = (n: number) =>
      new Date(Date.now() - n * 60_000).toISOString();
    await service.recordStats(await machine(box.machine.id), {
      type: "stats",
      at: minutesAgo(10),
      gauges: { "cpu.percent": 90 },
    });
    const lastAt = minutesAgo(1);
    await service.recordStats(await machine(box.machine.id), {
      type: "stats",
      at: lastAt,
      gauges: { "cpu.percent": 40, "memory.percent": 55, "disk.percent": 70 },
    });
    const macAt = minutesAgo(2);
    // macOS reports no CPU percent: the 1-minute load per core stands in.
    await service.recordStats(await machine(mac.machine.id), {
      type: "stats",
      at: macAt,
      gauges: { "load.1": 2, "cpu.count": 8 },
    });
    const job = (status: string, input: Record<string, unknown>) =>
      ctx.repos.jobs.create({
        projectId: home.id,
        machineId: box.machine.id,
        kind: "agent",
        status,
        queuedAt: new Date().toISOString(),
        input: { workspace: "w", prompt: "p", timeoutSeconds: 60, ...input },
      } as never);
    await job("running", { lane: "write" });
    await job("running", { lane: "chat" });
    await job("queued", { lane: "read" });
    await job("queued", { lane: "write" });
    const killed = await job("failed", { lane: "read" });
    const endedAt = minutesAgo(30);
    await ctx.repos.jobs.updateById(killed.id, {
      killedBy: "memory",
      endedAt,
    } as never);

    const { items } = await ctx.api.listMachines({ params }, { user: ada });
    const of = (slug: string) => items.find((it) => it.slug === slug)!;

    expect(of("box").summary).toMatchObject({
      hardware: { cpus: 8, memoryTotal: 16e9 },
      load: {
        at: lastAt,
        cpu: 40,
        cpuFrom: "percent",
        memory: 55,
        disk: 70,
      },
      jobs: {
        width: { write: 2, read: 3, chat: 1 },
        running: { write: 1, read: 0, chat: 1 },
        queued: 2,
        lastMemoryKillAt: endedAt,
      },
      health: { state: "warn" },
      version: "behind",
    });
    expect(of("box").summary!.health.checks[0]).toMatchObject({
      module: "ingress",
      level: "warn",
    });
    // Every project Ada reads that uses it, and the one it defaults for.
    expect(
      of("box")
        .summary!.lends.map((it) => [it.id, it.home, it.defaultAgentHost])
        .toSorted((a, b) => Number(a[0]) - Number(b[0])),
    ).toEqual(
      [
        [home.id, true, true],
        [theirs.id, false, true],
        [secret.id, false, true],
      ].toSorted((a, b) => Number(a[0]) - Number(b[0])),
    );

    // Gone offline since: its last reading stays, with its time.
    await ctx.repos.machines.updateById(mac.machine.id, {
      connectedAt: null,
    } as never);
    const offline = (
      await ctx.api.listMachines({ params }, { user: ada })
    ).items.find((it) => it.slug === "mac")!;
    expect(offline.online).toBe(false);
    expect(offline.summary!.load).toMatchObject({ at: macAt });
    expect(of("mac").summary).toMatchObject({
      load: { cpu: 25, cpuFrom: "load" },
      jobs: null,
      health: { state: "healthy", checks: [] },
      version: "custom",
    });
    // Never reported anything: no load, no jobs, health unknown.
    expect(of("away").summary).toMatchObject({
      load: null,
      jobs: null,
      health: { state: "unknown", checks: [] },
      lends: [{ id: home.id, home: true, defaultAgentHost: false }],
    });
    expect(of("away").summary).not.toHaveProperty("version");

    // Grace borrows it and reads only her project: not Ada's two.
    const borrowed = await ctx.api.listMachines(
      { params: { projectId: theirs.id } },
      { user: grace },
    );
    expect(borrowed.items[0]!.projectIds).toEqual([theirs.id]);
    expect(borrowed.items[0]!.summary!.lends).toEqual([
      expect.objectContaining({ id: theirs.id, home: false }),
    ]);
    // Reading the one machine tells her no more.
    const one = await ctx.api.getMachine(
      { params: { projectId: theirs.id, machine: "box" } },
      { user: grace },
    );
    expect(one.projectIds).toEqual([theirs.id]);
    // Ada reads both: from the borrowing project, the home is in its lends.
    const fromTheirs = await ctx.api.listMachines(
      { params: { projectId: theirs.id } },
      { user: ada },
    );
    expect(fromTheirs.items[0]!.summary!.lends).toContainEqual(
      expect.objectContaining({ id: home.id, home: true }),
    );
  });

  it("scopes machine.can to home and allows a borrower with machine:lend to detach itself (#Q5526)", async ({
    expect,
  }) => {
    const owner = await user(ctx, "dual-owner");
    const home = await createTestProject(ctx.alepha, {
      createdBy: owner.id,
      title: "HomeProj",
    });
    const borrowerA = await createTestProject(ctx.alepha, {
      createdBy: owner.id,
      title: "BorrowerA",
    });
    const borrowerB = await createTestProject(ctx.alepha, {
      createdBy: owner.id,
      title: "BorrowerB",
    });
    const borrowerOnly = await user(ctx, "borrower-admin");
    await createTestMemberByProjectId(
      ctx.alepha,
      borrowerA.id,
      borrowerOnly.id,
      { rank: "admin" },
    );

    const created = await ctx.api.createMachine(
      { params: { projectId: home.id }, body: { slug: "shared-box" } },
      { user: owner },
    );
    await setTestRunners(ctx.alepha, created.machine.id, {});
    await ctx.api.lendMachine(
      {
        params: { projectId: home.id, machine: created.machine.id },
        body: { projectId: borrowerA.id },
      },
      { user: owner },
    );
    await ctx.api.lendMachine(
      {
        params: { projectId: home.id, machine: created.machine.id },
        body: { projectId: borrowerB.id },
      },
      { user: owner },
    );

    // Even when the caller owns BOTH home and borrower projects, reading
    // from the borrower returns home: false and can.*: false so no home-only
    // action (Delete, Re-enrol, Upgrade) is ever offered.
    const homeList = await ctx.api.listMachines(
      { params: { projectId: home.id } },
      { user: owner },
    );
    expect(homeList.items[0]!.home).toBe(true);
    expect(homeList.items[0]!.can).toEqual({
      update: true,
      delete: true,
      lend: true,
    });

    const borrowerList = await ctx.api.listMachines(
      { params: { projectId: borrowerA.id } },
      { user: owner },
    );
    expect(borrowerList.items[0]!.home).toBe(false);
    expect(borrowerList.items[0]!.can).toEqual({
      update: false,
      delete: false,
      lend: false,
    });

    const borrowerDetail = await ctx.api.getMachine(
      { params: { projectId: borrowerA.id, machine: created.machine.id } },
      { user: owner },
    );
    expect(borrowerDetail.home).toBe(false);
    expect(borrowerDetail.can).toEqual({
      update: false,
      delete: false,
      lend: false,
    });

    // Set as borrowerA's default machine so we also verify detach clears it.
    await ctx.api.setDefaultMachine(
      { params: { projectId: borrowerA.id, machine: created.machine.id } },
      { user: borrowerOnly },
    );
    expect(
      (await ctx.repos.projects.findById(borrowerA.id))?.defaultMachineId,
    ).toBe(created.machine.id);

    // A borrower cannot detach a DIFFERENT borrower project.
    await expect(
      ctx.api.unlendMachine(
        {
          params: {
            projectId: borrowerA.id,
            machine: created.machine.id,
            otherProjectId: borrowerB.id,
          },
        },
        { user: borrowerOnly },
      ),
    ).rejects.toThrow(ForbiddenError);

    // Refused while an app instance in the borrower project still uses it.
    const inst = await ctx.repos.instances.create({
      projectId: borrowerA.id,
      app: "web",
      env: "production",
      machineId: created.machine.id,
    } as never);
    await expect(
      ctx.api.unlendMachine(
        {
          params: {
            projectId: borrowerA.id,
            machine: created.machine.id,
            otherProjectId: borrowerA.id,
          },
        },
        { user: borrowerOnly },
      ),
    ).rejects.toThrow(ConflictError);

    await ctx.repos.instances.deleteById(inst.id);

    // Borrower with machine:lend (not even a member of home) detaches itself.
    await ctx.api.unlendMachine(
      {
        params: {
          projectId: borrowerA.id,
          machine: created.machine.id,
          otherProjectId: borrowerA.id,
        },
      },
      { user: borrowerOnly },
    );

    expect(
      (
        await ctx.api.listMachines(
          { params: { projectId: borrowerA.id } },
          { user: borrowerOnly },
        )
      ).items,
    ).toEqual([]);
    expect(
      (await ctx.repos.projects.findById(borrowerA.id))?.defaultMachineId,
    ).toBeUndefined();
    // The machine still lives in its home project and remains lent to borrowerB.
    const stillHome = await ctx.api.getMachine(
      { params: { projectId: home.id, machine: created.machine.id } },
      { user: owner },
    );
    expect(stillHome.projectIds).toEqual([home.id, borrowerB.id]);
  });
});
