import { $ownsProject } from "@lore/core/api";
import {
  appNameSchema,
  type HostCommand,
  type Machine,
  BACKUP_KINDS_REFUSED_OFFLINE,
  backupCommandInput,
  HOST_BACKUP_COMMAND_KINDS,
  hostBackupCommandBodySchema,
  hostCommandResourceSchema,
} from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { FileService } from "alepha/api/files";
import { $action, BadRequestError, NotFoundError } from "alepha/server";

import type { AppInstance } from "../entities/appInstances.ts";
import { appBackupViewSchema } from "../schemas/appBackupViewSchema.ts";
import { AppService } from "../services/AppService.ts";
import { BayRemovalService } from "../services/BayRemovalService.ts";
import { StackMachines } from "../services/StackMachines.ts";

/**
 * Backups of apps that run on a machine, as the machine reports them.
 *
 * A project member reads one copy's backups from its Backups tab, and with
 * `deploy:manage` sends it the backup verbs, aimed by Lore at the copy's own
 * instance - never at a name the caller chose, so a project can only reach
 * the instances it deployed. Two things stay the machine's: a restore from
 * another instance, and the backup policy override (Bay's operator layer).
 */
export class BackupController {
  protected readonly apps = $inject(AppService);
  protected readonly bay = $inject(BayRemovalService);
  protected readonly onMachines = $inject(StackMachines);
  protected readonly files = $inject(FileService);

  protected writeGate = () =>
    $ownsProject({
      param: "projectId",
      requires: "deploy:manage",
      capability: { key: "ship", option: "deploy" },
    });

  protected readGate = () =>
    $ownsProject({ param: "projectId", requires: "app:read" });

  getAppBackup = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/apps/:app/:env/backup",
    description: "A deployed copy's backups, as its Bay machine reports them.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      query: z.object({ limit: z.integer().min(1).max(200).optional() }),
      response: appBackupViewSchema,
    },
    handler: async ({ params, query }) => {
      const instance = await this.apps.load(
        params.projectId,
        params.app,
        params.env,
      );
      return await this.machineView(instance, query.limit ?? 50);
    },
  });

  sendAppBackupCommand = $action({
    use: [this.writeGate()],
    method: "POST",
    path: "/projects/:projectId/apps/:app/:env/backup/commands",
    description:
      "Back up, list, verify, probe, set the policy of, or restore a deployed copy on its Bay.",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
      }),
      body: hostBackupCommandBodySchema,
      response: hostCommandResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const instance = await this.apps.load(
        params.projectId,
        params.app,
        params.env,
      );
      if ("from" in body && body.from) {
        throw new BadRequestError(
          "Restoring from another instance is reserved to the machine's console, under machine:update in its home project.",
        );
      }
      // Bay's operator layer belongs to the machine's home project: a project declares its
      // policy with the deploy (`bay({ backup })`), bounded as the app layer.
      if (body.kind === "backup-policy") {
        throw new BadRequestError(
          "Overriding the backup policy is reserved to the machine's home project: declare it in alepha.config.ts and deploy.",
        );
      }
      const { machine, machineApp } = await this.requireMachineTarget(instance);
      const input = backupCommandInput(body, machineApp, instance.env);
      if (
        BACKUP_KINDS_REFUSED_OFFLINE.includes(body.kind) &&
        !this.onMachines.isOnline(machine)
      ) {
        throw new BadRequestError(
          `Machine "${machine.slug}" is not connected right now: a ${body.kind} waits for it to be back rather than running hours later.`,
        );
      }
      return this.onMachines.asHostCommand(
        await this.onMachines.enqueue(machine, input, user.id),
      );
    },
  });

  getAppBackupCommand = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/apps/:app/:env/backup/commands/:commandId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
        commandId: z.uuid(),
      }),
      response: hostCommandResourceSchema,
    },
    handler: async ({ params }) => this.loadCommand(params),
  });

  /**
   * What a `backups-list`, `backup-verify`, `target-probe` or `restore`
   * uploaded. Kept 24 hours, like a log tail.
   */
  getAppBackupCommandResult = $action({
    use: [this.readGate()],
    method: "GET",
    path: "/projects/:projectId/apps/:app/:env/backup/commands/:commandId/result",
    schema: {
      params: z.object({
        projectId: z.integer(),
        app: appNameSchema,
        env: appNameSchema,
        commandId: z.uuid(),
      }),
      response: z.file(),
    },
    handler: async ({ params, reply }) => {
      const command = await this.loadCommand(params);
      if (!command.resultFileId) {
        throw new NotFoundError("This command has no stored result");
      }
      try {
        const file = await this.files.streamFile(command.resultFileId);
        reply.setHeader("content-type", "application/json");
        reply.setHeader("cache-control", "no-store");
        return file;
      } catch {
        throw new NotFoundError(
          "This command's result has expired; results are kept for 24 hours",
        );
      }
    },
  });

  /**
   * One backup command of this copy. Scoped on the machine AND the copy's
   * machine name, so a project cannot read another project's commands on a
   * shared machine by guessing ids, nor its log tails through this door.
   */
  protected async loadCommand(params: {
    projectId: number;
    app: string;
    env: string;
    commandId: string;
  }) {
    const instance = await this.apps.load(
      params.projectId,
      params.app,
      params.env,
    );
    return await this.loadMachineCommand(instance, params.commandId);
  }

  /**
   * A machine copy's Backups tab (#Q5091): the instance as the machine
   * last reported it, its backups in a Bay host's shape, and the backup
   * events the machine sent for it (#Q5104).
   */
  protected async machineView(instance: AppInstance, limit: number) {
    const target = await this.bay.machineTarget(instance);
    if (target.status !== "ok") {
      return {
        status: target.status,
        events: [],
        ...(target.machine
          ? { host: this.describeMachine(target.machine) }
          : {}),
      };
    }
    const [inventory, row, events] = await Promise.all([
      this.onMachines.appsOf(target.machine.id),
      this.onMachines.reportedApp(
        target.machine.id,
        target.machineApp,
        instance.env,
      ),
      this.onMachines.backupEvents(
        target.machine.id,
        target.machineApp,
        instance.env,
        limit,
      ),
    ]);
    return {
      status: row ? ("reported" as const) : ("not-reported" as const),
      host: this.describeMachine(target.machine),
      machineApp: target.machineApp,
      ...(inventory ? { reportedAt: inventory.reportedAt } : {}),
      ...(row ? { instance: row.instance } : {}),
      events,
    };
  }

  /**
   * One backup command of a machine copy, scoped like {@link loadCommand}:
   * on the machine AND the copy's name there.
   */
  protected async loadMachineCommand(
    instance: AppInstance,
    commandId: string,
  ): Promise<HostCommand> {
    const target = await this.bay.machineTarget(instance);
    const command =
      target.status === "ok"
        ? await this.onMachines.command(commandId)
        : undefined;
    if (
      !command ||
      target.status !== "ok" ||
      command.machineId !== target.machine.id ||
      !(HOST_BACKUP_COMMAND_KINDS as readonly string[]).includes(
        command.kind,
      ) ||
      command.payload.app !== target.machineApp ||
      command.payload.environment !== instance.env
    ) {
      throw new NotFoundError("No such backup command for this app");
    }
    return this.onMachines.asHostCommand(command);
  }

  protected async requireMachineTarget(instance: AppInstance) {
    const target = await this.bay.machineTarget(instance);
    switch (target.status) {
      case "ok":
        return target;
      case "not-lent":
        throw new NotFoundError(
          "The machine this copy runs on is no longer lent to this project.",
        );
      default:
        throw new BadRequestError(
          `${instance.app}/${instance.env} has not been deployed to its machine yet, so there is nothing to back up.`,
        );
    }
  }

  protected describeMachine(machine: Machine) {
    return {
      id: machine.id,
      slug: machine.slug,
      ...(machine.label ? { label: machine.label } : {}),
      online: this.onMachines.isOnline(machine),
      deployAllowed: this.onMachines.runsApps(machine),
    };
  }
}
