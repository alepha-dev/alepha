import {
  BayReleaseTarget,
  MachineCommandService,
  MachineService,
  MachineStatsHistory,
  ProjectMachineController,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  machineCommands,
  machineInventories,
  machineProjects,
  machineStatHours,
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
import { RankService } from "alepha/api/organizations";
import { AlephaApiUsers } from "alepha/api/users";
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
  hours = $repository(machineStatHours);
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

    const all = await ctx.api.upgradeAllMachines({ params }, { user: ada });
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
      ctx.api.upgradeAllMachines({ params }, { user: grace }),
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

  it("rolls a machine's stats up by the hour, and answers each range in buckets (#Q5212)", async ({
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
    // last reading.
    const empty = await metrics("24h");
    expect(empty.points).toHaveLength(144);
    expect(
      empty.points.every((it) => Object.keys(it.gauges).length === 0),
    ).toBe(true);
    expect(empty.summary).toEqual({});
    expect(empty.last).toBeUndefined();
    const filled = (it: { points: Array<{ gauges: object }> }) =>
      it.points.filter((point) => Object.keys(point.gauges).length > 0);

    const machine = await ctx.repos.machines.getOne({
      where: { id: { eq: minted.machine.id } },
    });
    const now = Date.now();
    const ago = (minutes: number) =>
      new Date(now - minutes * 60_000).toISOString();
    const frame = (minutes: number, cpu: number) =>
      ctx.alepha.inject(MachineService).recordStats(machine, {
        type: "stats",
        at: ago(minutes),
        gauges: { "cpu.percent": cpu, "load.1": cpu / 10 },
      });
    await frame(40 * 24 * 60, 99); // past the roll-up's 31 days
    await frame(3 * 24 * 60, 90);
    await frame(50, 10);
    await frame(30, 30);
    await frame(5, 50);

    const hour = await metrics("1h");
    expect(hour.bucketSeconds).toBe(60);
    // Every minute of the hour, three with a reading: a gap is a gap.
    expect(hour.points).toHaveLength(60);
    expect(filled(hour)).toHaveLength(3);
    expect(hour.summary["cpu.percent"]).toEqual({ min: 10, avg: 30, max: 50 });
    expect(hour.last?.gauges["cpu.percent"]).toBe(50);

    const day = await metrics("24h");
    expect(day.bucketSeconds).toBe(600);
    expect(day.summary["cpu.percent"]).toEqual({ min: 10, avg: 30, max: 50 });

    // Seven days read the hourly roll-up, the frame of three days ago in it.
    const week = await metrics("7d");
    expect(week.bucketSeconds).toBe(3600);
    expect(week.summary["cpu.percent"]).toEqual({ min: 10, avg: 45, max: 90 });
    expect(week.points).toHaveLength(168);
    expect(filled(week).length).toBeGreaterThanOrEqual(2);
    expect(filled(week).length).toBeLessThanOrEqual(3);
    const month = await metrics("30d");
    expect(month.bucketSeconds).toBe(4 * 3600);
    expect(month.summary["cpu.percent"]?.max).toBe(90);
    expect(month.points).toHaveLength(180);

    // Raw frames are a count: where they do not reach back a day (a short
    // interval), the day reads the hourly roll-up for the rest.
    const hours = ctx.alepha.inject(MachineStatsHistory);
    const other = await ctx.api.createMachine(
      { params, body: { slug: "fast" } },
      { user: ada },
    );
    await ctx.repos.hours.create({
      machineId: other.machine.id,
      hour: MachineStatsHistory.hourOf(ago(5 * 60))!,
      count: 360,
      gauges: {
        "cpu.percent": { sum: 360 * 70, min: 60, max: 80, count: 360 },
      },
    });
    const fast = await hours.series(other.machine.id, "24h");
    expect(fast.summary["cpu.percent"]).toEqual({ min: 60, avg: 70, max: 80 });

    // One row per hour, its frames folded in; none past 31 days.
    const rows = await ctx.repos.hours.findMany({
      where: { machineId: { eq: machine.id } },
    });
    expect(rows.reduce((sum, it) => sum + it.count, 0)).toBe(4);
    const old = MachineStatsHistory.hourOf(ago(40 * 24 * 60));
    expect(rows.some((it) => it.hour === old)).toBe(false);
  });
});
