import type { Alepha } from "alepha";
import { BadRequestError, NotFoundError } from "alepha/server";
import { afterEach, beforeEach, describe, it } from "vitest";

import { AppService, BackupController, DeployGate } from "../src/api/index.ts";
import { ResourceNameService } from "../src/api/services/ResourceNameService.ts";
import {
  bootStackSpec,
  createInstance,
  lentMachine,
  type StackWorld,
  stackWorld,
} from "./support/stackWorld.ts";

/**
 * The project-side door to a copy's backups (the app's Backups tab). The
 * machine knows the copy by `<project>-<app>` (its resource name minus the
 * environment), so every route resolves that name from the copy itself and
 * never takes one from the caller: a member of one project must not reach
 * another app's restore points through a shared machine.
 */
describe("BackupController", () => {
  let alepha: Alepha;
  let api: BackupController;

  beforeEach(async () => {
    alepha = await bootStackSpec();
    api = alepha.inject(BackupController);
  });

  afterEach(async () => {
    await alepha.stop();
  });

  const params = (w: StackWorld, app = "minpricing") => ({
    projectId: w.project.id,
    app,
    env: "production",
  });

  /** A copy pointed at a lent machine and deployed there once. */
  const deployed = async (app = "minpricing", w?: StackWorld) => {
    const world = w ?? (await stackWorld(alepha));
    const machine = await lentMachine(world);
    const instance = await createInstance(alepha, world, app, "production");
    const machineApp = `p${world.project.id}-${app}`;
    await world.rows.instances.updateById(instance.id, {
      machineId: machine.id,
      resourceName: `${machineApp}-production`,
      resourceHostId: machine.id,
    });
    return { w: world, machine, instance, machineApp };
  };

  it("says why there is nothing to show, step by step", async ({ expect }) => {
    const w = await stackWorld(alepha);
    const instance = await createInstance(
      alepha,
      w,
      "minpricing",
      "production",
    );
    const view = () =>
      api.getAppBackup({ params: params(w), query: {} }, { user: w.user });

    expect((await view()).status).toBe("no-host");

    const machine = await lentMachine(w);
    await w.rows.instances.updateById(instance.id, { machineId: machine.id });
    expect((await view()).status).toBe("not-deployed");

    await w.rows.instances.updateById(instance.id, {
      resourceName: "acme-minpricing-production",
      resourceHostId: machine.id,
    });
    const unreported = await view();
    expect(unreported.status).toBe("not-reported");
    expect(unreported.machineApp).toBe("acme-minpricing");

    await w.rows.loans.deleteMany({ machineId: { eq: machine.id } });
    expect((await view()).status).toBe("not-lent");
  });

  it("reports the copy once the machine's inventory lists it", async ({
    expect,
  }) => {
    const { w, machine, machineApp } = await deployed();
    const view = () =>
      api.getAppBackup({ params: params(w), query: {} }, { user: w.user });
    const at = new Date().toISOString();
    const inventory = await w.rows.inventories.create({
      machineId: machine.id,
      at,
      data: {
        apps: {
          list: [{ name: "other-app", env: "production", state: "running" }],
        },
      },
    });
    expect((await view()).status).toBe("not-reported");

    // A machine keeps one inventory, replaced by the next push.
    await w.rows.inventories.updateById(inventory.id, {
      data: {
        apps: {
          list: [{ name: machineApp, env: "production", state: "running" }],
        },
      },
    });
    const reported = await view();
    expect(reported.status).toBe("reported");
    expect(reported.machineApp).toBe(machineApp);
    expect(reported.host?.slug).toBe(machine.slug);
  });

  it("queues a command under the machine's name, never one the caller gives", async ({
    expect,
  }) => {
    const { w, machineApp } = await deployed();
    const command = await api.sendAppBackupCommand(
      {
        params: params(w),
        body: { kind: "backup", tag: "pre-upgrade" } as never,
      },
      { user: w.user },
    );
    expect(command.kind).toBe("backup");
    expect(command.payload).toMatchObject({
      app: machineApp,
      environment: "production",
      tag: "pre-upgrade",
    });

    const read = await api.getAppBackupCommand(
      { params: { ...params(w), commandId: command.id } },
      { user: w.user },
    );
    expect(read.id).toBe(command.id);
  });

  it("refuses a real restore without a reason", async ({ expect }) => {
    const { w } = await deployed();
    await expect(
      api.sendAppBackupCommand(
        {
          params: params(w),
          body: {
            kind: "restore",
            restore: { key: "k.tar.zst" },
          } as never,
        },
        { user: w.user },
      ),
    ).rejects.toThrow(BadRequestError);
  });

  it("refuses a restore from another instance: only the machine's console may ask", async ({
    expect,
  }) => {
    const { w } = await deployed();
    await expect(
      api.sendAppBackupCommand(
        {
          params: params(w),
          body: {
            kind: "restore",
            from: "other-project-app/production",
            reason: "borrowing another project's data",
          } as never,
        },
        { user: w.user },
      ),
    ).rejects.toThrow(BadRequestError);
  });

  it("refuses a policy change: Bay's operator layer is the machine's home's", async ({
    expect,
  }) => {
    const { w, machine } = await deployed();
    const now = new Date().toISOString();
    await w.rows.machines.updateById(machine.id, {
      connectedAt: now,
      lastSeenAt: now,
    });
    await expect(
      api.sendAppBackupCommand(
        {
          params: params(w),
          body: {
            kind: "backup-policy",
            policy: { retention: { keep: 0 } },
          } as never,
        },
        { user: w.user },
      ),
    ).rejects.toThrow(/reserved to the machine's home project/);
  });

  it("refuses a restore while the machine is offline, and queues it once connected", async ({
    expect,
  }) => {
    const { w, machine } = await deployed();
    const send = (body: object) =>
      api.sendAppBackupCommand(
        { params: params(w), body: body as never },
        { user: w.user },
      );
    const restore = { kind: "restore", reason: "the import went wrong" };

    await expect(send(restore)).rejects.toThrow(/not connected/);
    // A plain backup still queues: it is harmless whenever it runs.
    expect((await send({ kind: "backup" })).kind).toBe("backup");

    const now = new Date().toISOString();
    await w.rows.machines.updateById(machine.id, {
      connectedAt: now,
      lastSeenAt: now,
    });
    expect((await send(restore)).kind).toBe("restore");
  });

  it("answers 404 for another app's command on the same machine, and for a non-backup command", async ({
    expect,
  }) => {
    const a = await deployed("minpricing");
    const otherInstance = await createInstance(
      alepha,
      a.w,
      "shop",
      "production",
    );
    await a.w.rows.instances.updateById(otherInstance.id, {
      machineId: a.machine.id,
      resourceName: `p${a.w.project.id}-shop-production`,
      resourceHostId: a.machine.id,
    });

    const theirs = await api.sendAppBackupCommand(
      { params: params(a.w, "shop"), body: { kind: "backups-list" } as never },
      { user: a.w.user },
    );
    await expect(
      api.getAppBackupCommand(
        { params: { ...params(a.w), commandId: theirs.id } },
        { user: a.w.user },
      ),
    ).rejects.toThrow(NotFoundError);

    const restart = await a.w.rows.commands.create({
      machineId: a.machine.id,
      kind: "restart",
      payload: { app: a.machineApp, environment: "production" },
      timeoutSeconds: 120,
    } as never);
    await expect(
      api.getAppBackupCommand(
        { params: { ...params(a.w), commandId: restart.id } },
        { user: a.w.user },
      ),
    ).rejects.toThrow(NotFoundError);
  });

  it("refuses a command once the machine is no longer lent", async ({
    expect,
  }) => {
    const { w, machine } = await deployed();
    await w.rows.loans.deleteMany({ machineId: { eq: machine.id } });
    await expect(
      api.sendAppBackupCommand(
        { params: params(w), body: { kind: "backup" } as never },
        { user: w.user },
      ),
    ).rejects.toThrow(NotFoundError);
  });

  it("never drives an instance the copy did not deploy as on its current machine", async ({
    expect,
  }) => {
    // Deployed on one machine, then moved to another the project was lent,
    // where the same name is ANOTHER project's live instance (that project
    // took the slug this one was renamed away from).
    const { w, instance } = await deployed();
    const elsewhere = await lentMachine(w);
    await w.rows.instances.updateById(instance.id, {
      machineId: elsewhere.id,
    });

    const view = await api.getAppBackup(
      { params: params(w), query: {} },
      { user: w.user },
    );
    expect(view.status).toBe("not-deployed");
    expect(view.machineApp).toBeUndefined();
    await expect(
      api.sendAppBackupCommand(
        { params: params(w), body: { kind: "backup" } as never },
        { user: w.user },
      ),
    ).rejects.toThrow(BadRequestError);
  });

  it("keeps a moved copy's name on the machine it last ran on, so nobody else deploys there under it", async ({
    expect,
  }) => {
    // Moved off E without a deploy: its instance still runs on E under its
    // name. Another project deriving the same name (it took the slug this one
    // was renamed away from) must not deploy there, or its Backups tab would
    // drive this copy's instance.
    const { w, machine, instance } = await deployed();
    const elsewhere = await lentMachine(w);
    const apps = alepha.inject(AppService);
    const stored = await w.rows.instances.getById(instance.id);
    const moved = await apps.setMachine(stored as never, elsewhere.id);

    const other = await stackWorld(alepha);
    await other.rows.loans.create({
      machineId: machine.id,
      projectId: other.project.id,
    });
    const theirs = await createInstance(
      alepha,
      other,
      "minpricing",
      "production",
    );
    await other.rows.instances.updateById(theirs.id, {
      machineId: machine.id,
      resourceName:
        stored.resourceName ?? `p${w.project.id}-minpricing-production`,
    });
    await expect(
      alepha
        .inject(ResourceNameService)
        .resolve(
          (await other.rows.instances.findById(theirs.id)) as never,
          alepha.inject(DeployGate).machineTarget(machine),
        ),
    ).rejects.toThrow(/already named/);

    // Moved back, nothing else could have taken the name: the tab drives it again.
    await apps.setMachine(moved, machine.id);
    const view = await api.getAppBackup(
      { params: params(w), query: {} },
      { user: w.user },
    );
    expect(view.status).not.toBe("not-deployed");
  });
});
