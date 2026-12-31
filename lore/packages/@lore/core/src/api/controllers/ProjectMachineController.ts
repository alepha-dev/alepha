import { $inject, z } from "alepha";
import { $repository, db, pageQuerySchema } from "alepha/orm";
import { $secure } from "alepha/security";
import {
  $action,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  okSchema,
} from "alepha/server";

import { machines } from "../entities/machines.ts";
import { borrowableMachineSchema } from "../schemas/borrowableMachineSchema.ts";
import { machineCommandListQuerySchema } from "../schemas/machineCommandListQuerySchema.ts";
import { machineNewRunsSchema } from "../schemas/machineNewRunsSchema.ts";
import {
  machineCommandResourceSchema,
  machineConfigPatchSchema,
  machineDetailSchema,
  machineIngressBodySchema,
  machineIngressSchema,
  machineMetricsRangeSchema,
  machineMetricsSchema,
  machineResourceSchema,
  machineUpgradeAllSchema,
  mintedMachineSchema,
} from "../schemas/machineResourceSchema.ts";
import { $ownsProject } from "../security/$ownsProject.ts";
import { LoreAudits } from "../services/LoreAudits.ts";
import { MachineConsoleService } from "../services/MachineConsoleService.ts";
import { MachineGaugeSeries } from "../services/MachineGaugeSeries.ts";

/**
 * A project's machines (#Q4951): the computers running the TypeScript Bay
 * that it holds or borrows. Reading is every member's (`machine:read`);
 * enrolling, configuring, upgrading and deleting take the home project's
 * `machine:*`, and lending takes `machine:lend` on both sides.
 *
 * `:machine` is the machine's id or its slug in this project.
 */
export class ProjectMachineController {
  protected static readonly PROJECT = z.object({ projectId: z.integer() });
  public static readonly NO_DEFAULT_CI =
    "There is no default CI machine any more: a pipeline runs on a machine set to Auto, else one set to Spare. Set it with lore machine runs <machine> auto|spare|named (machine_runs), or name the machine in the pipeline with `machine`.";
  protected static readonly ONE = z.object({
    projectId: z.integer(),
    machine: z.string(),
  });

  protected readonly console = $inject(MachineConsoleService);
  protected readonly audits = $inject(LoreAudits);
  protected readonly series = $inject(MachineGaugeSeries);

  listMachines = $action({
    use: [$ownsProject({ requires: "machine:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/machines",
    description:
      "The machines this project holds or borrows, and how many of its agent jobs wait for a machine",
    schema: {
      params: ProjectMachineController.PROJECT,
      response: z.object({
        items: z.array(machineResourceSchema),
        /**
         * The project's agent jobs queued in its shared queue, which named no
         * machine and wait for one (#Q6754). CI jobs wait in their own queue
         * and are not counted.
         */
        waiting: z.integer(),
      }),
    },
    handler: async ({ params, user }) => {
      const [items, waiting] = await Promise.all([
        this.console.list(params.projectId, user!),
        this.console.waiting(params.projectId),
      ]);
      return { items, waiting };
    },
  });

  listBorrowableMachines = $action({
    use: [$ownsProject({ requires: "machine:lend", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/machines/borrowable",
    description:
      "Machines owned by other projects where the caller holds machine:lend and not yet attached to this project",
    schema: {
      params: ProjectMachineController.PROJECT,
      response: z.object({ items: z.array(borrowableMachineSchema) }),
    },
    handler: async ({ params, user }) => ({
      items: await this.console.listBorrowable(params.projectId, user!),
    }),
  });

  getMachine = $action({
    use: [$ownsProject({ requires: "machine:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/machines/:machine",
    description:
      "One machine: what it reported (inventory, stats, events) and its last commands",
    schema: {
      params: ProjectMachineController.ONE,
      response: machineDetailSchema,
    },
    handler: async ({ params, user }) => {
      const machine = await this.console.find(params.projectId, params.machine);
      return this.console.detail(machine, params.projectId, user!);
    },
  });

  getMachineMetrics = $action({
    use: [$ownsProject({ requires: "machine:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/machines/:machine/metrics",
    description:
      "One machine's gauges over a range (1h, 24h, 7d, 30d), in buckets: each gauge's min, average, and max per bucket and over the range, beside its current reading",
    schema: {
      params: ProjectMachineController.ONE,
      query: z.object({ range: machineMetricsRangeSchema.optional() }),
      response: machineMetricsSchema,
    },
    handler: async ({ params, query }) => {
      const machine = await this.console.find(params.projectId, params.machine);
      const series = await this.series.series(machine.id, query.range ?? "24h");
      // The current reading is the machine row's, never the series' (#Q5310).
      return {
        ...series,
        ...(machine.gauges && machine.gaugesAt
          ? { last: { at: machine.gaugesAt, gauges: machine.gauges } }
          : {}),
      };
    },
  });

  createMachine = $action({
    use: [$ownsProject({ requires: "machine:create", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/machines",
    description:
      "Enrol a machine: its one-time token, valid 30 minutes, shown this once",
    schema: {
      params: ProjectMachineController.PROJECT,
      body: z.object({
        slug: z.string().min(1).max(64),
        label: z.string().max(100).optional(),
      }),
      response: mintedMachineSchema,
    },
    handler: async ({ params, body, user }) => {
      const minted = await this.console.create(params.projectId, body, user!);
      await this.audits.machine.logSuccess("create", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: minted.machine.id,
        description: minted.machine.slug,
      });
      return minted;
    },
  });

  reenrolMachine = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/machines/:machine/enrolment",
    description:
      "A new one-time token for a machine; the bearer it held stops working",
    schema: {
      params: ProjectMachineController.ONE,
      response: mintedMachineSchema,
    },
    handler: async ({ params, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      const minted = await this.console.reenrol(
        machine,
        user!,
        params.projectId,
      );
      await this.audits.machine.logSuccess("enrol", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
      });
      return minted;
    },
  });

  updateMachine = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "PATCH",
    path: "/projects/:projectId/machines/:machine",
    description:
      "Rename a machine, change its label, or set its disk and memory alert thresholds",
    schema: {
      params: ProjectMachineController.ONE,
      body: z.object({
        slug: z.string().min(1).max(64).optional(),
        label: z.string().max(100).nullable().optional(),
        /**
         * Disk and memory use, in percent, at which `machine.resource_high`
         * is raised (#Q5289); `null` turns one off.
         */
        alertDiskPercent: z.integer().min(1).max(100).nullable().optional(),
        alertMemoryPercent: z.integer().min(1).max(100).nullable().optional(),
      }),
      response: machineResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      const updated = await this.console.update(machine, body);
      await this.audits.machine.logSuccess("update", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: updated.slug,
      });
      return this.console.resource(updated, params.projectId, user!);
    },
  });

  deleteMachine = $action({
    use: [$ownsProject({ requires: "machine:delete", param: "projectId" })],
    method: "DELETE",
    path: "/projects/:projectId/machines/:machine",
    description:
      "Delete a machine; refused while an app, a stack or a job names it",
    schema: { params: ProjectMachineController.ONE, response: okSchema },
    handler: async ({ params, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      await this.console.delete(machine);
      await this.audits.machine.logSuccess("delete", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
      });
      return { ok: true };
    },
  });

  upgradeMachine = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/machines/:machine/upgrade",
    description:
      "Upgrade a machine's Bay, to the version this Lore installs unless one is named, or cancel a pending upgrade",
    schema: {
      params: ProjectMachineController.ONE,
      body: z
        .object({
          version: z.string().max(32).optional(),
          cancel: z.boolean().optional(),
        })
        .optional(),
      response: z.object({
        commandId: z.uuid().optional(),
        version: z.string().optional(),
        pending: z.boolean().optional(),
        cancelled: z.boolean().optional(),
      }),
    },
    handler: async ({ params, body, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      if (body?.cancel) {
        const result = await this.console.cancelPendingUpgrade(machine);
        if (result.cancelled) {
          await this.audits.machine.logSuccess("upgrade", {
            ...this.audits.actor(user!),
            ...this.audits.scope(params.projectId),
            resourceType: "machine",
            resourceId: machine.id,
            description: machine.slug,
            metadata: { cancelled: true, version: result.version },
          });
        }
        return {
          cancelled: result.cancelled,
          ...(result.version ? { version: result.version } : {}),
        };
      }
      const { command, version, pending } = await this.console.upgrade(
        machine,
        body?.version,
        user!.id,
      );
      await this.audits.machine.logSuccess("upgrade", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
        metadata: {
          from: machine.version,
          to: version,
          ...(pending ? { pending: true } : {}),
        },
      });
      return {
        ...(command ? { commandId: command.id } : {}),
        version,
        pending,
      };
    },
  });

  restartMachine = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/machines/:machine/restart",
    description:
      "Restart a machine's Bay through its supervisor; refused offline and while a job runs on it",
    schema: {
      params: ProjectMachineController.ONE,
      response: z.object({ commandId: z.uuid() }),
    },
    handler: async ({ params, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      const command = await this.console.restart(machine, user!.id);
      await this.audits.machine.logSuccess("restart", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
      });
      return { commandId: command.id };
    },
  });

  scaleMachineApp = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/machines/:machine/apps/scale",
    description:
      "Run one app of a machine, or a stack's app service, at 1 to 32 replicas, live",
    schema: {
      params: ProjectMachineController.ONE,
      body: z.object({
        app: z.string().min(1).max(100),
        environment: z.string().min(1).max(100),
        replicas: z.integer().min(1).max(32),
      }),
      response: z.object({ commandId: z.uuid() }),
    },
    handler: async ({ params, body, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      const command = await this.console.scaleApp(machine, body, user!.id);
      await this.audits.machine.logSuccess("scale", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: `${machine.slug}: ${body.app}/${body.environment}`,
        metadata: { replicas: body.replicas },
      });
      return { commandId: command.id };
    },
  });

  upgradeAllMachines = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/machines/upgrade",
    description:
      "Upgrade every machine of the project that runs an older Bay than this Lore installs, or cancel all pending upgrades",
    schema: {
      params: ProjectMachineController.PROJECT,
      body: z.object({ cancel: z.boolean().optional() }).optional(),
      response: machineUpgradeAllSchema,
    },
    handler: async ({ params, body, user }) => {
      const result = await this.console.upgradeAll(params.projectId, user!.id, {
        cancel: body?.cancel,
      });
      for (const queued of result.queued) {
        await this.audits.machine.logSuccess("upgrade", {
          ...this.audits.actor(user!),
          ...this.audits.scope(params.projectId),
          resourceType: "machine",
          description: queued.slug,
          metadata: { to: queued.version },
        });
      }
      for (const pending of result.pending) {
        await this.audits.machine.logSuccess("upgrade", {
          ...this.audits.actor(user!),
          ...this.audits.scope(params.projectId),
          resourceType: "machine",
          description: pending.slug,
          metadata: { to: pending.version, pending: true },
        });
      }
      for (const cancelled of result.cancelled ?? []) {
        await this.audits.machine.logSuccess("upgrade", {
          ...this.audits.actor(user!),
          ...this.audits.scope(params.projectId),
          resourceType: "machine",
          description: cancelled.slug,
          metadata: { cancelled: true, version: cancelled.version },
        });
      }
      return result;
    },
  });

  configureMachine = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "PUT",
    path: "/projects/:projectId/machines/:machine/config",
    description:
      "Replace the configuration Lore holds for a machine (its lore section excepted); secrets left out are kept",
    schema: {
      params: ProjectMachineController.ONE,
      body: z.object({ config: z.record(z.string(), z.any()) }),
      response: z.object({ revision: z.integer() }),
    },
    handler: async ({ params, body, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      const revision = await this.console.configure(machine, body.config);
      await this.audits.machine.logSuccess("configure", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
        metadata: { revision },
      });
      return { revision };
    },
  });

  patchMachineConfig = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "PATCH",
    path: "/projects/:projectId/machines/:machine/config",
    description:
      "Set some keys of the configuration Lore holds for a machine, by Bay's colon path (null removes one), keeping every other; refused when expectedRevision is stale",
    schema: {
      params: ProjectMachineController.ONE,
      body: machineConfigPatchSchema,
      response: z.object({ revision: z.integer() }),
    },
    handler: async ({ params, body, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      const revision = await this.console.patchConfig(
        machine,
        body.set,
        body.expectedRevision,
      );
      await this.audits.machine.logSuccess("configure", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
        metadata: { revision, keys: Object.keys(body.set) },
      });
      return { revision };
    },
  });

  getMachineIngress = $action({
    use: [$ownsProject({ requires: "machine:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/machines/:machine/ingress",
    description:
      "How a machine takes public traffic: cloudflare, caddy or none, never a token",
    schema: {
      params: ProjectMachineController.ONE,
      response: machineIngressSchema,
    },
    handler: async ({ params }) =>
      this.console.readIngress(
        await this.console.find(params.projectId, params.machine),
      ),
  });

  setMachineIngress = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "PUT",
    path: "/projects/:projectId/machines/:machine/ingress",
    description: "Set how a machine takes public traffic",
    schema: {
      params: ProjectMachineController.ONE,
      body: machineIngressBodySchema,
      response: machineIngressSchema,
    },
    handler: async ({ params, body, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      const ingress = await this.console.setIngress(machine, body);
      await this.audits.machine.logSuccess("configure", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
        metadata: { ingress: body.mode },
      });
      return ingress;
    },
  });

  listMachineCommands = $action({
    use: [$ownsProject({ requires: "machine:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/machines/:machine/commands",
    description:
      "The commands a machine was sent, newest first, narrowed by kind, status, day and reason",
    schema: {
      params: ProjectMachineController.ONE,
      query: machineCommandListQuerySchema,
      response: z.object({
        items: z.array(machineCommandResourceSchema),
        /**
         * How many commands match, past this page too.
         */
        total: z.integer(),
      }),
    },
    handler: async ({ params, query }) =>
      await this.console.commandPage(
        await this.console.find(params.projectId, params.machine),
        query,
      ),
  });

  /**
   * Makes a machine, held or borrowed, the project's default (#Q5266): what
   * a run that names no machine takes. Refused for one that runs no jobs.
   */
  setDefaultMachine = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/machines/:machine/default",
    description:
      "Make a machine the project's default: sets its New runs to auto and the project's other auto machines to spare (see new-runs)",
    schema: {
      params: ProjectMachineController.ONE,
      response: machineResourceSchema,
    },
    handler: async ({ params, user }) => {
      const machine = await this.console.setDefault(
        params.projectId,
        params.machine,
      );
      await this.audits.machine.logSuccess("update", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
        metadata: { default: true },
      });
      return this.console.resource(machine, params.projectId, user!);
    },
  });

  /**
   * Sets how much of the project's unnamed work a machine it holds or
   * borrows takes there (#E274): `auto`, `spare` or `named`. Needs
   * `machine:update` in the project whose value changes, which may not be
   * the machine's home. A machine that runs no jobs yet is accepted.
   */
  setMachineNewRuns = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "PUT",
    path: "/projects/:projectId/machines/:machine/new-runs",
    description:
      "Set which runs that name no machine a machine takes in the project: auto (any), spare (when no auto machine has room) or named (only the runs that name it)",
    schema: {
      params: ProjectMachineController.ONE,
      body: z.object({ newRuns: machineNewRunsSchema }),
      response: machineResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const machine = await this.console.setNewRuns(
        params.projectId,
        params.machine,
        body.newRuns,
      );
      await this.audits.machine.logSuccess("update", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
        metadata: { newRuns: body.newRuns },
      });
      return this.console.resource(machine, params.projectId, user!);
    },
  });

  /**
   * Retired by #Q6753 (#E274): a pipeline follows each machine's New runs
   * setting, Auto before Spare. The route stays, so an older client reads why.
   */
  getDefaultCiMachine = $action({
    use: [$ownsProject({ requires: "machine:read", param: "projectId" })],
    method: "GET",
    path: "/projects/:projectId/machines/default-ci",
    description:
      "Retired: a pipeline runs on any machine of the project set to Auto, else Spare. Set a machine's New runs instead.",
    schema: {
      params: ProjectMachineController.PROJECT,
      response: z.object({ defaultCiMachineId: z.uuid().nullable() }),
    },
    handler: async () => {
      throw new BadRequestError(ProjectMachineController.NO_DEFAULT_CI);
    },
  });

  /**
   * Retired by #Q6753 (#E274), as {@link getDefaultCiMachine}.
   */
  setDefaultCiMachine = $action({
    use: [$ownsProject({ requires: "machine:update", param: "projectId" })],
    method: "PUT",
    path: "/projects/:projectId/machines/default-ci",
    description:
      "Retired: a pipeline runs on any machine of the project set to Auto, else Spare. Set a machine's New runs instead.",
    schema: {
      params: ProjectMachineController.PROJECT,
      body: z.object({
        machineId: z.string().min(1).max(64).nullable(),
      }),
      response: z.object({ defaultCiMachineId: z.uuid().nullable() }),
    },
    handler: async () => {
      throw new BadRequestError(ProjectMachineController.NO_DEFAULT_CI);
    },
  });

  lendMachine = $action({
    use: [$ownsProject({ requires: "machine:lend", param: "projectId" })],
    method: "POST",
    path: "/projects/:projectId/machines/:machine/projects",
    description:
      "Lend a machine of this project to another; machine:lend in both",
    schema: {
      params: ProjectMachineController.ONE,
      body: z.object({ projectId: z.integer() }),
      response: machineResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const machine = await this.console.findHome(
        params.projectId,
        params.machine,
      );
      await this.console.lend(machine, body.projectId, user!);
      await this.audits.machine.logSuccess("attach", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
        metadata: { projectId: body.projectId },
      });
      return this.console.resource(machine, params.projectId, user!);
    },
  });

  unlendMachine = $action({
    use: [$ownsProject({ requires: "machine:lend", param: "projectId" })],
    method: "DELETE",
    path: "/projects/:projectId/machines/:machine/projects/:otherProjectId",
    description:
      "Take a machine's loan to another project back, or detach a lent machine from its borrower project",
    schema: {
      params: ProjectMachineController.ONE.extend({
        otherProjectId: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const machine = await this.console.find(params.projectId, params.machine);
      if (
        machine.projectId !== params.projectId &&
        params.otherProjectId !== params.projectId
      ) {
        throw new ForbiddenError(
          `Machine "${machine.slug}" belongs to another project: a borrower can only detach itself`,
        );
      }
      await this.console.unlend(machine, params.otherProjectId);
      await this.audits.machine.logSuccess("detach", {
        ...this.audits.actor(user!),
        ...this.audits.scope(params.projectId),
        resourceType: "machine",
        resourceId: machine.id,
        description: machine.slug,
        metadata: { projectId: params.otherProjectId },
      });
      return { ok: true };
    },
  });
}

/**
 * Every machine of the instance, for the admin page: read only, like the
 * admin's view of hosts. Managing one happens in its home project.
 */
export class AdminMachineController {
  protected readonly console = $inject(MachineConsoleService);
  protected readonly machines = $repository(machines);

  findMachines = $action({
    method: "GET",
    path: "/admin/machines",
    group: "admin:machines",
    use: [$secure({ permissions: ["admin:machine:read"] })],
    description: "List every machine on this instance, newest first",
    schema: {
      query: pageQuerySchema.extend({
        search: z.string().optional(),
      }),
      response: db.page(machineResourceSchema),
    },
    handler: async ({ query }) => this.console.listAll(query),
  });

  getMachineAdmin = $action({
    method: "GET",
    path: "/admin/machines/:id",
    group: "admin:machines",
    use: [$secure({ permissions: ["admin:machine:read"] })],
    schema: {
      params: z.object({ id: z.uuid() }),
      response: machineResourceSchema,
    },
    handler: async ({ params }) => {
      const machine = await this.machines.findById(params.id);
      if (!machine) throw new NotFoundError("Machine not found");
      return this.console.resource(machine, undefined, undefined);
    },
  });
}
