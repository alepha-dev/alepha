import { ProjectCapabilityController } from "@lore/core/api";
import {
  machineEvents,
  machineInventories,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import type { Alepha } from "alepha";
import { $repository } from "alepha/orm";
import { afterEach, beforeEach, describe, it } from "vitest";

import { BackupController } from "../src/api/controllers/BackupController.ts";
import { stackEnvironments } from "../src/api/entities/stackEnvironments.ts";
import { stackRevisions } from "../src/api/entities/stackRevisions.ts";
import { stacks } from "../src/api/entities/stacks.ts";
import { bootStackSpec, stackWorld } from "./support/stackWorld.ts";

class Rows {
  machines = $repository(machines);
  loans = $repository(machineProjects);
  inventories = $repository(machineInventories);
  events = $repository(machineEvents);
  stacks = $repository(stacks);
  envs = $repository(stackEnvironments);
  revisions = $repository(stackRevisions);
}

describe("stack service backups API (#Q5486)", () => {
  let alepha: Alepha;

  beforeEach(async () => {
    alepha = await bootStackSpec((a) => a.with(Rows));
  });

  afterEach(async () => {
    await alepha.stop();
  });

  it("returns reported stack service backups, verify counts, events, and enqueues service backup commands", async ({
    expect,
  }) => {
    const w = await stackWorld(alepha);
    const r = alepha.inject(Rows);
    const box = await r.machines.create({
      projectId: w.project.id,
      createdBy: w.user.id,
      slug: "vps-3",
      config: { apps: { enabled: true } },
    });
    await r.loans.create({ machineId: box.id, projectId: w.project.id });

    const stack = await r.stacks.create({
      projectId: w.project.id,
      name: "lore",
      machineId: box.id,
      createdBy: w.user.id,
    });
    const env = await r.envs.create({
      stackId: stack.id,
      env: "next",
      revision: 1,
    });
    await r.revisions.create({
      stackId: stack.id,
      number: 1,
      fileId: crypto.randomUUID(),
      compose: "services:\n  db:\n    image: postgres:17-alpine\n",
      sha256: "a".repeat(64),
      size: 64,
      model: JSON.stringify({
        version: 1,
        services: [
          {
            name: "db",
            kind: "service",
            image: "postgres:17-alpine",
            routes: [],
            ports: [],
            mounts: [],
            dependsOn: [],
            healthcheck: false,
            environment: [],
            backup: { kind: "postgres", user: "lore", db: "lore" },
            fixedName: false,
            build: false,
            privileged: false,
            hostNamespaces: [],
          },
          {
            name: "redis",
            kind: "service",
            image: "redis:7-alpine",
            routes: [],
            ports: [],
            mounts: [],
            dependsOn: [],
            healthcheck: false,
            environment: [],
            fixedName: false,
            build: false,
            privileged: false,
            hostNamespaces: [],
          },
        ],
        volumes: [],
        variables: [],
      }),
    });

    await r.inventories.create({
      machineId: box.id,
      at: "2026-12-18T12:00:00.000Z",
      data: {
        apps: {
          list: [
            {
              name: "lore.db",
              env: "next",
              stack: "lore",
              service: "db",
              serviceKind: "service",
              state: "running",
              backups: true,
              lastBackupAt: "2026-12-18T11:30:00.000Z",
              backup: {
                state: "ok",
                policy: {
                  enabled: true,
                  schedule: "cron 0 * * * *",
                  retention: "24h / 14d",
                  onDeploy: false,
                },
                last: {
                  at: "2026-12-18T11:30:00.000Z",
                  key: "stacks/lore-next/db/2026-12-18T11-30-00.000Z.dump.gz",
                  kind: "postgres",
                  storedBytes: 262144,
                },
                verify: {
                  at: "2026-12-18T11:35:00.000Z",
                  ok: true,
                  durationMs: 3400,
                  counts: {
                    tables: 42,
                    foreignKeys: 18,
                    indexes: 60,
                    sequences: 12,
                  },
                },
              },
            },
          ],
        },
      },
    });
    await r.events.create({
      machineId: box.id,
      eventId: crypto.randomUUID(),
      kind: "verify.passed",
      at: "2026-12-18T11:35:00.000Z",
      data: {
        app: "lore.db",
        env: "next",
        key: "stacks/lore-next/db/2026-12-18T11-30-00.000Z.dump.gz",
      },
    });

    const controller = alepha.inject(BackupController);
    const params = {
      projectId: w.project.id,
      stackId: stack.id,
      environmentId: env.id,
    };

    const view = (
      await controller.getStackBackups.fetch({ params, query: {} } as never, {
        user: w.user,
      })
    ).data;

    expect(view.status).toBe("reported");
    expect(view.services).toHaveLength(1);
    expect(view.services[0]).toMatchObject({
      service: "db",
      machineApp: "lore.db",
      hookKind: "postgres",
      instance: {
        backups: true,
        backup: {
          state: "ok",
          verify: {
            ok: true,
            durationMs: 3400,
            counts: {
              tables: 42,
              foreignKeys: 18,
              indexes: 60,
              sequences: 12,
            },
          },
        },
      },
    });
    expect(view.services[0]?.events).toHaveLength(1);

    const cmd = (
      await controller.sendStackBackupCommand.fetch(
        {
          params: { ...params, service: "db" },
          body: { kind: "backup-verify" },
        } as never,
        { user: w.user },
      )
    ).data;
    expect(cmd).toMatchObject({
      kind: "backup-verify",
      payload: { app: "lore.db", environment: "next" },
    });

    const loaded = (
      await controller.getStackBackupCommand.fetch(
        { params: { ...params, service: "db", commandId: cmd.id } } as never,
        { user: w.user },
      )
    ).data;
    expect(loaded.id).toBe(cmd.id);

    // sendStackBackupCommand is gated on ship.stacks, not ship.deploy:
    // disabling deploy while keeping stacks enabled must still allow it, and
    // disabling stacks while enabling deploy must refuse it with 403.
    const capabilities = alepha.inject(ProjectCapabilityController);
    await capabilities.setCapability.fetch(
      {
        params: { projectId: w.project.id, key: "ship" },
        body: { enabled: true, options: { deploy: false, stacks: true } },
      } as never,
      { user: w.user },
    );
    const stacksOnly = (
      await controller.sendStackBackupCommand.fetch(
        {
          params: { ...params, service: "db" },
          body: { kind: "backup-verify" },
        } as never,
        { user: w.user },
      )
    ).data;
    expect(stacksOnly.kind).toBe("backup-verify");

    await capabilities.setCapability.fetch(
      {
        params: { projectId: w.project.id, key: "ship" },
        body: { enabled: true, options: { deploy: true, stacks: false } },
      } as never,
      { user: w.user },
    );
    await expect(
      controller.sendStackBackupCommand.fetch(
        {
          params: { ...params, service: "db" },
          body: { kind: "backup-verify" },
        } as never,
        { user: w.user },
      ),
    ).rejects.toThrow();
  });
});
