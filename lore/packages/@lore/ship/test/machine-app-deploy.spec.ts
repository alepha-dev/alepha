import { MachineCommandService } from "@lore/core/api";
import type { HostCommand } from "@lore/core/schemas";
import {
  machineCommands,
  machineEvents,
  machineInventories,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import type { Alepha } from "alepha";
import { $repository } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import { MachinePullController } from "../src/api/controllers/MachinePullController.ts";
import {
  AppController,
  AppRedeployService,
  ArtifactController,
  BackupController,
  DeployService,
} from "../src/api/index.ts";
import { BayRemovalService } from "../src/api/services/BayRemovalService.ts";
import { packedArtifact } from "../src/testing/index.ts";
import {
  bootStackSpec,
  createInstance,
  stackWorld,
  type StackWorld,
} from "./support/stackWorld.ts";

/**
 * A copy pointed at a machine, the TypeScript Bay (#Q5091): set through
 * `updateApp`, deployed, followed, backed up and removed through the
 * machine's command queue, with the payloads a Bay host gets, and only on a
 * machine lent to the project that runs apps.
 */
/**
 * The machine's pull door, its copy lookup reachable without a machine's
 * token.
 */
class TestMachinePull extends MachinePullController {
  public copyFor = (command: HostCommand, machineId: string) =>
    this.copyOf(command, machineId);
}

class MachineRows {
  machines = $repository(machines);
  loans = $repository(machineProjects);
  commands = $repository(machineCommands);
  inventories = $repository(machineInventories);
  events = $repository(machineEvents);
}

describe("an app deploy to a machine", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec((a) =>
      a
        .with(MachineRows)
        .with({ provide: MachinePullController, use: TestMachinePull }),
    );
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const rows = () => alepha.inject(MachineRows);

  const machine = async (
    w: StackWorld,
    options: { apps?: boolean; lend?: boolean } = {},
  ) => {
    const row = await rows().machines.create({
      projectId: w.project.id,
      createdBy: w.user.id,
      slug: `box-${crypto.randomUUID().slice(0, 6)}`,
      config: { apps: { enabled: options.apps ?? true } },
    });
    if (options.lend ?? true) {
      await rows().loans.create({ machineId: row.id, projectId: w.project.id });
    }
    return row;
  };

  const point = (w: StackWorld, body: Record<string, unknown>) =>
    alepha.inject(AppController).updateApp.fetch(
      {
        params: { projectId: w.project.id, app: "shop", env: "production" },
        body,
      },
      { user: w.user },
    );

  const arrange = async (options: { apps?: boolean } = {}) => {
    const w = await stackWorld(alepha);
    const box = await machine(w, options);
    const instance = await createInstance(alepha, w, "shop", "production");
    await point(w, { machineId: box.id });
    await alepha.inject(ArtifactController).pushArtifact.fetch(
      {
        params: { projectId: w.project.id },
        body: {
          app: "shop",
          tag: "latest",
          file: await packedArtifact({
            manifest: { runtimes: [{ runtime: "node" }] },
          }),
        },
      },
      { user: w.user },
    );
    return { w, box, instance };
  };

  const deploy = (a: Awaited<ReturnType<typeof arrange>>) =>
    alepha.inject(DeployService).queue({
      projectId: a.w.project.id,
      instanceId: a.instance.id,
      tag: "latest",
    });

  const queued = async (machineId: string) =>
    await rows().commands.findMany({
      where: { machineId: { eq: machineId } },
      orderBy: { column: "createdAt", direction: "asc" },
    });

  it("points a copy at a lent machine only, one target at a time", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const box = await machine(w);
    const stranger = await machine(w, { lend: false });
    await createInstance(alepha, w, "shop", "production");

    const set = await point(w, { machineId: box.id });
    expect(set.data).toMatchObject({ machineId: box.id });
    expect(set.data).not.toHaveProperty("hostId");
    await expect(point(w, { machineId: stranger.id })).rejects.toThrow(
      "no such machine",
    );
    await expect(
      point(w, { machineId: box.id, accountId: crypto.randomUUID() }),
    ).rejects.toThrow("not both");
    const cleared = await point(w, { machineId: null });
    expect(cleared.data.machineId).toBeUndefined();
  });

  it("queues the deploy on the machine, follows its acknowledgement, and vouches for the name", async ({
    expect,
  }) => {
    const a = await arrange();
    const row = await deploy(a);
    const [command] = await queued(a.box.id);
    expect(command).toMatchObject({
      id: row.commandId,
      kind: "deploy",
      payload: {
        app: "shop",
        environment: "production",
        project: a.w.project.slug,
        artifact: { id: row.artifactId, sha256: row.sha256 },
      },
    });
    expect(row.log.at(-1)?.text).toBe(`Queued on ${a.box.slug}`);

    await alepha.inject(MachineCommandService).ack(a.box.id, {
      id: command.id,
      status: "done",
    } as never);
    const done = await a.w.rows.deployments.getById(row.id);
    expect(done.status).toBe("succeeded");
    const copy = await a.w.rows.instances.getById(a.instance.id);
    expect(copy.resourceHostId).toBe(a.box.id);
    expect(copy.resourceName).toBe(`${a.w.project.slug}-shop-production`);
  });

  describe("a copy whose redeploy was blocked (#Q6923)", () => {
    const blocked = async () => {
      const a = await arrange();
      await a.w.rows.instances.updateById(a.instance.id, {
        redeployReason: "protection changed",
        redeployError: "The build this copy runs is no longer stored.",
      });
      const ack = (commandId: string | undefined, status: "done" | "failed") =>
        alepha
          .inject(MachineCommandService)
          .ack(a.box.id, { id: commandId, status } as never);
      const owed = async () => {
        const copy = await a.w.rows.instances.getById(a.instance.id);
        return {
          error: copy.redeployError ?? null,
          reason: copy.redeployReason ?? null,
          due: Boolean(copy.redeployDueAt),
        };
      };
      return { a, ack, owed };
    };
    const notice = {
      error: "The build this copy runs is no longer stored.",
      reason: "protection changed",
      due: false,
    };

    it("says so until a deploy ends well, and no longer after", async ({
      expect,
    }) => {
      const { a, ack, owed } = await blocked();
      const failing = await deploy(a);
      expect(await owed()).toEqual(notice);
      await ack(failing.commandId, "failed");
      expect(await owed()).toEqual(notice);

      const row = await deploy(a);
      await ack(row.commandId, "done");
      expect(await owed()).toEqual({ error: null, reason: null, due: false });
    });

    it("keeps a newer block, written as the deploy's end is", async ({
      expect,
    }) => {
      const { a, ack, owed } = await blocked();
      const row = await deploy(a);
      const newer = {
        redeployReason: "persona mode changed",
        redeployError: "The machine is no longer lent to this project.",
      };
      alepha.events.on("repository:update:before", async (event) => {
        const data = event.data as { status?: string };
        if (event.tableName !== "deployments" || data.status !== "succeeded") {
          return;
        }
        await a.w.rows.instances.updateById(a.instance.id, newer);
      });
      await ack(row.commandId, "done");
      expect(await owed()).toEqual({
        error: newer.redeployError,
        reason: newer.redeployReason,
        due: false,
      });
    });

    it("is still owed what changed after that deploy was queued", async ({
      expect,
    }) => {
      const { a, ack, owed } = await blocked();
      const row = await deploy(a);
      await alepha
        .inject(AppRedeployService)
        .schedule(a.instance as never, "persona mode changed");
      await ack(row.commandId, "done");
      // The blocked change is live, the new one waits for its own redeploy.
      expect(await owed()).toEqual({
        error: null,
        reason: "protection changed, persona mode changed",
        due: true,
      });
    });
  });

  it("refuses a machine that does not run apps, or is no longer lent", async ({
    expect,
  }) => {
    const a = await arrange({ apps: false });
    await expect(deploy(a)).rejects.toThrow("does not run apps");
    await rows().machines.updateById(a.box.id, {
      config: { apps: { enabled: true } },
    });
    await rows().loans.deleteMany({ machineId: { eq: a.box.id } });
    await expect(deploy(a)).rejects.toThrow("no longer lent");
    expect(await queued(a.box.id)).toEqual([]);
  });

  it("backs up and removes a deployed copy through the machine, aimed at its own name", async ({
    expect,
  }) => {
    const a = await arrange();
    const params = {
      projectId: a.w.project.id,
      app: "shop",
      env: "production",
    };
    const backups = alepha.inject(BackupController);
    // Never deployed: nothing on the machine to back up or remove.
    await expect(
      backups.sendAppBackupCommand.fetch(
        { params, body: { kind: "backup" } } as never,
        { user: a.w.user },
      ),
    ).rejects.toThrow("not been deployed");
    await expect(
      alepha
        .inject(BayRemovalService)
        .removeCopy(await a.w.rows.instances.getById(a.instance.id)),
    ).rejects.toThrow("not been deployed");

    const row = await deploy(a);
    await alepha.inject(MachineCommandService).ack(a.box.id, {
      id: row.commandId,
      status: "done",
    } as never);
    const name = `${a.w.project.slug}-shop`;

    const view = await backups.getAppBackup.fetch(
      { params, query: {} } as never,
      { user: a.w.user },
    );
    expect(view.data).toMatchObject({
      status: "not-reported",
      machineApp: name,
      host: { id: a.box.id, slug: a.box.slug, deployAllowed: true },
    });

    // Offline: a restore waits for the machine rather than running later.
    await expect(
      backups.sendAppBackupCommand.fetch(
        {
          params,
          body: { kind: "restore", restore: { reason: "a bad migration" } },
        } as never,
        { user: a.w.user },
      ),
    ).rejects.toThrow("not connected");
    const backup = (
      await backups.sendAppBackupCommand.fetch(
        { params, body: { kind: "backup" } } as never,
        { user: a.w.user },
      )
    ).data;
    expect(backup).toMatchObject({
      kind: "backup",
      payload: { app: name, environment: "production" },
    });
    const read = await backups.getAppBackupCommand.fetch(
      { params: { ...params, commandId: backup.id } } as never,
      { user: a.w.user },
    );
    expect(read.data.id).toBe(backup.id);

    const removal = await alepha
      .inject(BayRemovalService)
      .removeCopy(await a.w.rows.instances.getById(a.instance.id));
    expect(removal.host.slug).toBe(a.box.slug);
    expect((await queued(a.box.id)).at(-1)).toMatchObject({
      kind: "remove",
      payload: { app: name, environment: "production" },
    });
  });

  it("shows a machine copy's backups and backup events as the machine reports them (#Q5104)", async ({
    expect,
  }) => {
    const a = await arrange();
    const params = {
      projectId: a.w.project.id,
      app: "shop",
      env: "production",
    };
    const row = await deploy(a);
    await alepha.inject(MachineCommandService).ack(a.box.id, {
      id: row.commandId,
      status: "done",
    } as never);
    const name = `${a.w.project.slug}-shop`;
    const at = new Date().toISOString();
    await rows().inventories.create({
      machineId: a.box.id,
      at,
      data: {
        apps: {
          list: [
            {
              key: `${name}/production`,
              name,
              env: "production",
              state: "running",
              port: 3000,
              backups: true,
              lastBackupAt: at,
              backup: {
                state: "ok",
                policy: {
                  enabled: true,
                  schedule: "cron 0 3 * * * (builtin)",
                  retention: "keeps last 14",
                  onDeploy: false,
                  sources: { enabled: "global" },
                },
                last: {
                  at,
                  key: `${name}-production/db/k1`,
                  databases: [{ path: "app.db", rawBytes: 4096, tables: 2 }],
                },
                verify: { at, key: `${name}-production/db/k1`, ok: true },
              },
            },
            // The same name in another environment, and another app.
            { name, env: "staging", state: "running", backups: true },
          ],
        },
      },
    });
    const event = (kind: string, data: Record<string, unknown>) =>
      rows().events.create({
        machineId: a.box.id,
        eventId: crypto.randomUUID(),
        kind,
        at: new Date().toISOString(),
        data,
      });
    await event("backup.completed", {
      app: name,
      env: "production",
      key: `${name}-production/db/k1`,
    });
    await event("verify.passed", { app: name, env: "production" });
    await event("backup.completed", { app: name, env: "staging" });
    await event("backup.completed", { app: "other-shop", env: "production" });
    await event("unit.changed", { unit: "caddy.service" });

    const view = await alepha
      .inject(BackupController)
      .getAppBackup.fetch({ params, query: {} } as never, { user: a.w.user });
    expect(view.data).toMatchObject({
      status: "reported",
      machineApp: name,
      reportedAt: at,
      instance: {
        app: name,
        env: "production",
        running: true,
        port: 3000,
        backups: true,
        lastBackupAt: at,
        backup: {
          state: "ok",
          last: { databases: [{ path: "app.db", rawBytes: 4096 }] },
          verify: { ok: true },
        },
      },
    });
    expect(view.data.events.map((it) => it.kind).sort()).toEqual([
      "backup.completed",
      "verify.passed",
    ]);
    expect(view.data.events[0]).toMatchObject({
      app: name,
      env: "production",
    });
  });

  it("refuses the name another project's copy holds on the same machine", async ({
    expect,
  }) => {
    const a = await arrange();
    const other = await createInstance(alepha, a.w, "shop", "staging");
    await a.w.rows.instances.updateById(other.id, {
      machineId: a.box.id,
      resourceName: `${a.w.project.slug}-shop-production`,
    });
    await expect(deploy(a)).rejects.toThrow("already named");
  });

  it("hands a deploy the secrets of the copy it deploys, never another project's copy of the same name (#Q5091)", async ({
    expect,
  }) => {
    const a = await arrange();
    // Another project borrows the machine, with its own shop/production.
    const b = await stackWorld(alepha);
    await rows().loans.create({ machineId: a.box.id, projectId: b.project.id });
    const theirs = await createInstance(alepha, b, "shop", "production");
    await alepha.inject(AppController).updateApp.fetch(
      {
        params: { projectId: b.project.id, app: "shop", env: "production" },
        body: { machineId: a.box.id },
      },
      { user: b.user },
    );
    const row = await deploy(a);
    const [command] = await queued(a.box.id);
    const pull = alepha.inject(TestMachinePull);
    const asHost = (it: typeof command) =>
      ({ ...it, hostId: it.machineId }) as unknown as HostCommand;
    // A deploy is the copy its row names, whichever else shares the name.
    expect(await pull.copyFor(asHost(command), a.box.id)).toBe(a.instance.id);
    expect(row.instanceId).toBe(a.instance.id);
    // Any other command goes by the name the copy runs under.
    await a.w.rows.instances.updateById(theirs.id, {
      resourceName: `${b.project.slug}-shop-production`,
    });
    const restart = {
      ...asHost(command),
      id: crypto.randomUUID(),
      kind: "restart",
      payload: {
        app: "shop",
        environment: "production",
        project: b.project.slug,
      },
    } as HostCommand;
    expect(await pull.copyFor(restart, a.box.id)).toBe(theirs.id);
  });
});
