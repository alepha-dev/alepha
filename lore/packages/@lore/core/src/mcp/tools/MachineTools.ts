import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError, okSchema } from "alepha/server";

import { ProjectMachineController } from "../../api/controllers/ProjectMachineController.ts";
import { machineNewRunsSchema } from "../../api/schemas/machineNewRunsSchema.ts";
import {
  machineCommandResourceSchema,
  machineDetailSchema,
  machineIngressBodySchema,
  machineIngressSchema,
  machineResourceSchema,
  machineUpgradeAllSchema,
  type MintedMachine,
  mintedMachineSchema,
} from "../../api/schemas/machineResourceSchema.ts";
import { JobKeyService } from "../../api/services/JobKeyService.ts";
import { projectParamsSchema } from "../schemas/projectParamsSchema.ts";
import { ProjectTools } from "./ProjectTools.ts";

const machineParams = projectParamsSchema.extend({
  machine: z
    .string()
    .min(1)
    .max(64)
    .describe("The machine's slug in the project, or its id."),
});

/**
 * The machines of a project (#Q4951), for agents: the twins of `lore
 * machine` (and `lore machine ingress`), one tool per command. Each goes
 * through the action the page calls, so it answers the same `machine:*`
 * refusals.
 *
 * A chat bot calls them under its member's rights like any other tool
 * (#Q5896); a delete, an unlend and an enrolment wait for the member's card.
 */
export class MachineTools {
  protected readonly machines = $inject(ProjectMachineController);
  protected readonly projects = $inject(ProjectTools);
  protected readonly jobKeys = $inject(JobKeyService);

  protected project(params: { project?: number; project_name?: string }) {
    return this.projects.resolveProjectId(params.project, params.project_name);
  }

  /**
   * Hands a one-time enrolment token over before it is answered, so a chat's
   * room never shows it (#Q5896).
   */
  protected async minted(answer: MintedMachine): Promise<MintedMachine> {
    await this.jobKeys.answersCredential(answer.enrolmentToken);
    return answer;
  }

  machine_list = $tool({
    title: "List machines",
    description:
      "The machines running Bay that a project holds or borrows: online or not, which runs that name no machine each takes there (`newRuns`: auto, spare or named), the project's default CI machine (`defaultCi`), Bay version and the one this Lore installs, modules, ingress. Needs machine:read.",
    annotations: { readOnlyHint: true },
    schema: {
      params: projectParamsSchema,
      result: z.object({ items: z.array(machineResourceSchema) }),
    },
    handler: async ({ params }) =>
      this.machines.listMachines({
        params: { projectId: await this.project(params) },
      }),
  });

  machine_get = $tool({
    title: "Read a machine",
    description:
      "One machine: what it reported (inventory, stats, events), its configuration without secrets, whether its Bay upgrades itself (`upgradeAuto`, `upgradeChannel`) and the version it skips with why (`upgradeSkipped`), and its last commands. Needs machine:read.",
    annotations: { readOnlyHint: true },
    schema: { params: machineParams, result: machineDetailSchema },
    handler: async ({ params }) =>
      this.machines.getMachine({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
      }),
  });

  machine_create = $tool({
    title: "Enrol a machine",
    description:
      "Create a machine in the project and mint its one-time enrolment token (valid 30 minutes, shown once): run Bay's installer on the machine with LORE_URL and LORE_TOKEN. Needs machine:create.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: projectParamsSchema.extend({
        slug: z.string().min(1).max(64).describe("The machine's slug."),
        label: z.string().max(100).optional().describe("A free label."),
      }),
      result: mintedMachineSchema,
    },
    handler: async ({ params }) =>
      this.minted(
        await this.machines.createMachine({
          params: { projectId: await this.project(params) },
          body: {
            slug: params.slug,
            ...(params.label ? { label: params.label } : {}),
          },
        }),
      ),
  });

  machine_enrol = $tool({
    title: "Re-enrol a machine",
    description:
      "A new one-time enrolment token for a machine; the bearer it held stops working. Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: { params: machineParams, result: mintedMachineSchema },
    handler: async ({ params }) =>
      this.minted(
        await this.machines.reenrolMachine({
          params: {
            projectId: await this.project(params),
            machine: params.machine,
          },
        }),
      ),
  });

  machine_update = $tool({
    title: "Update a machine",
    description:
      "Change a machine's slug or label, or its disk and memory alert thresholds. Needs machine:update in its home project.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend({
        name: z.string().min(1).max(64).optional().describe("Its new slug."),
        label: z
          .string()
          .max(100)
          .nullable()
          .optional()
          .describe("Its new label; null clears it."),
        alertDisk: z
          .integer()
          .min(1)
          .max(100)
          .nullable()
          .optional()
          .describe(
            "Disk use, in percent, at which machine.resource_high is raised; null turns it off.",
          ),
        alertMemory: z
          .integer()
          .min(1)
          .max(100)
          .nullable()
          .optional()
          .describe(
            "Memory use, in percent, at which machine.resource_high is raised; null turns it off.",
          ),
      }),
      result: machineResourceSchema,
    },
    handler: async ({ params }) =>
      this.machines.updateMachine({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
        body: {
          ...(params.name !== undefined ? { slug: params.name } : {}),
          ...(params.label !== undefined ? { label: params.label } : {}),
          ...(params.alertDisk !== undefined
            ? { alertDiskPercent: params.alertDisk }
            : {}),
          ...(params.alertMemory !== undefined
            ? { alertMemoryPercent: params.alertMemory }
            : {}),
        },
      }),
  });

  machine_delete = $tool({
    title: "Delete a machine",
    description:
      "Delete a machine; refused while an app, a stack or a job names it. Nothing on the machine stops. Needs machine:delete.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: { params: machineParams, result: okSchema },
    handler: async ({ params }) =>
      this.machines.deleteMachine({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
      }),
  });

  machine_upgrade = $tool({
    title: "Upgrade a machine's Bay",
    description:
      "Upgrade a machine's Bay to the version this Lore installs, or to `version`. While write jobs are running, records the upgrade as pending (holding new jobs until they finish); pass `cancel: true` to cancel a pending upgrade and reopen the queue. Refused offline, on a downgrade, or when it already runs it. Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend({
        version: z
          .string()
          .max(32)
          .optional()
          .describe("The exact version, x.y.z or x.y.z-latest.<n>."),
        cancel: z
          .boolean()
          .optional()
          .describe("Cancel a pending upgrade and reopen the job queue."),
      }),
      result: z.object({
        commandId: z.uuid().optional(),
        version: z.string().optional(),
        pending: z.boolean().optional(),
        cancelled: z.boolean().optional(),
      }),
    },
    handler: async ({ params }) =>
      this.machines.upgradeMachine({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
        body: {
          ...(params.version ? { version: params.version } : {}),
          ...(params.cancel ? { cancel: true } : {}),
        },
      }),
  });

  machine_restart = $tool({
    title: "Restart a machine's Bay",
    description:
      "Restart a machine's Bay through its supervisor (systemd or launchd), so a tool installed since or a config edited by hand is read again. Refused offline and while a job runs on it; the machine refuses where no supervisor would start it again, and an older Bay answers that it needs an upgrade. Answers the command id; machine_commands shows how it ended. Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams,
      result: z.object({ commandId: z.uuid() }),
    },
    handler: async ({ params }) =>
      this.machines.restartMachine({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
      }),
  });

  machine_apps_scale = $tool({
    title: "Scale an app of a machine",
    description:
      "Run one app of a machine, or a stack's app service, at 1 to 32 replicas, live: new replicas join once healthy, removed ones drain first. `app` and `environment` as the machine's Apps tab lists them (a stack's service is `<stack>.<service>`). Answers the command id at once; the machine's refusal (a service Compose runs, an app whose SQLite it manages) comes back on that command (machine_commands). Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend({
        app: z
          .string()
          .min(1)
          .max(100)
          .describe(
            "The app, as the machine names it: `<stack>.<service>` for a stack's.",
          ),
        environment: z.string().min(1).max(100).describe("Its environment."),
        replicas: z.integer().min(1).max(32).describe("How many, 1 to 32."),
      }),
      result: z.object({ commandId: z.uuid() }),
    },
    handler: async ({ params }) =>
      this.machines.scaleMachineApp({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
        body: {
          app: params.app,
          environment: params.environment,
          replicas: params.replicas,
        },
      }),
  });

  machine_upgrade_all = $tool({
    title: "Upgrade every machine",
    description:
      "Upgrade every machine of the project that runs an older Bay than this Lore installs (recording busy write-lane machines as pending until idle); pass `cancel: true` to cancel all pending upgrades and reopen their queues. Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: projectParamsSchema.extend({
        cancel: z
          .boolean()
          .optional()
          .describe("Cancel all pending upgrades and reopen their queues."),
      }),
      result: machineUpgradeAllSchema,
    },
    handler: async ({ params }) =>
      this.machines.upgradeAllMachines({
        params: { projectId: await this.project(params) },
        body: params.cancel ? { cancel: true } : {},
      }),
  });

  machine_commands = $tool({
    title: "List a machine's commands",
    description:
      "The commands a machine was sent, newest first, with their status. Needs machine:read.",
    annotations: { readOnlyHint: true },
    schema: {
      params: machineParams.extend({
        limit: z.integer().min(1).max(200).optional(),
      }),
      result: z.object({ items: z.array(machineCommandResourceSchema) }),
    },
    handler: async ({ params }) =>
      this.machines.listMachineCommands({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
        query: params.limit ? { limit: params.limit } : {},
      }),
  });

  machine_default = $tool({
    title: "Set the default machine",
    description:
      "Make a machine the project holds or borrows its default: its `newRuns` becomes auto and the project's other auto machines spare, as `machine_runs` sets them one by one. With `ci: true`, the default CI machine instead: the one the project's pipelines try first; `clear: true` with it, and no machine, goes back to none (pipelines then try the default machine). Refused for a machine that runs no jobs (no runners module). `machine_list` shows them, as `newRuns` and `defaultCi`. Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend({
        machine: machineParams.shape.machine
          .optional()
          .describe(
            "The machine's slug in the project, or its id. Required unless `clear`.",
          ),
        ci: z
          .boolean()
          .optional()
          .describe("Set the default CI machine, not the default machine."),
        clear: z
          .boolean()
          .optional()
          .describe("With `ci`: leave the project with no default CI machine."),
      }),
      result: machineResourceSchema
        .partial()
        .extend({ cleared: z.boolean().optional() }),
    },
    handler: async ({ params }) => {
      if (params.clear) {
        if (!params.ci || params.machine) {
          throw new BadRequestError(
            "clear goes with ci: true and no machine: only the default CI machine can be cleared",
          );
        }
        await this.machines.setDefaultCiMachine({
          params: { projectId: await this.project(params) },
          body: { machineId: null },
        });
        return { cleared: true };
      }
      if (!params.machine) {
        throw new BadRequestError("Name the machine, by its slug or its id");
      }
      const projectId = await this.project(params);
      if (!params.ci) {
        return this.machines.setDefaultMachine({
          params: { projectId, machine: params.machine },
        });
      }
      const { defaultCiMachineId } = await this.machines.setDefaultCiMachine({
        params: { projectId },
        body: { machineId: params.machine },
      });
      const { items } = await this.machines.listMachines({
        params: { projectId },
      });
      return items.find((it) => it.id === defaultCiMachineId) ?? {};
    },
  });

  machine_runs = $tool({
    title: "Set a machine's New runs",
    description:
      "Set which runs that name no machine a machine the project holds or borrows takes there: `auto` any of them, `spare` the same only when no auto machine that can run it has a free slot, `named` only the runs that name it. One value per project: a lent machine may be auto in one project and spare in another. A machine that runs no jobs yet keeps the value for later. `machine_list` shows it as `newRuns`. Needs machine:update in this project.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend({
        newRuns: machineNewRunsSchema.describe("auto, spare or named."),
      }),
      result: machineResourceSchema,
    },
    handler: async ({ params }) =>
      this.machines.setMachineNewRuns({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
        body: { newRuns: params.newRuns },
      }),
  });

  machine_lend = $tool({
    title: "Lend a machine",
    description:
      "Lend a machine to another project, which may then deploy onto it. Needs machine:lend in both projects.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend({
        to: z.integer().describe("The project to lend it to, by id."),
      }),
      result: machineResourceSchema,
    },
    handler: async ({ params }) =>
      this.machines.lendMachine({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
        body: { projectId: params.to },
      }),
  });

  machine_unlend = $tool({
    title: "Take a machine back or detach it",
    description:
      "Take a machine's loan back from a borrowing project, or detach a lent machine from its borrower (pass the borrower's own id as from). Needs machine:lend.",
    annotations: { readOnlyHint: false, destructiveHint: true },
    schema: {
      params: machineParams.extend({
        from: z.integer().describe("The borrowing project, by id."),
      }),
      result: okSchema,
    },
    handler: async ({ params }) =>
      this.machines.unlendMachine({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
          otherProjectId: params.from,
        },
      }),
  });

  machine_config_set = $tool({
    title: "Configure a machine",
    description:
      "Replace the configuration Lore holds for a machine (metrics, apps, runners); its lore section is the machine's own, and secrets left out are kept. Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend({
        config: z.record(z.string(), z.any()),
      }),
      result: z.object({ revision: z.integer() }),
    },
    handler: async ({ params }) =>
      this.machines.configureMachine({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
        body: { config: params.config },
      }),
  });

  machine_config_patch = $tool({
    title: "Patch a machine's configuration",
    description:
      "Set some keys of the configuration Lore holds for a machine, by Bay's colon path (runners:concurrency:write, runners:memoryMax), keeping every other; null removes a key. Keys the machine or Lore owns are refused. With expectedRevision, refused when the configuration moved since. Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend({
        set: z
          .record(z.string(), z.any())
          .describe("Keys to set, by colon path; null removes one."),
        expectedRevision: z
          .integer()
          .min(0)
          .optional()
          .describe(
            "The configuration revision this patch was read at; a newer one refuses it.",
          ),
      }),
      result: z.object({ revision: z.integer() }),
    },
    handler: async ({ params }) =>
      this.machines.patchMachineConfig({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
        body: {
          set: params.set,
          ...(params.expectedRevision === undefined
            ? {}
            : { expectedRevision: params.expectedRevision }),
        },
      }),
  });

  machine_ingress_get = $tool({
    title: "Read a machine's ingress",
    description:
      "How a machine takes public traffic: cloudflare (through an Account), caddy (ACME) or none, and what it last reported. Never a token. Needs machine:read.",
    annotations: { readOnlyHint: true },
    schema: { params: machineParams, result: machineIngressSchema },
    handler: async ({ params }) =>
      this.machines.getMachineIngress({
        params: {
          projectId: await this.project(params),
          machine: params.machine,
        },
      }),
  });

  machine_ingress_set = $tool({
    title: "Set a machine's ingress",
    description:
      "Set how a machine takes public traffic: cloudflare (accountId or tunnelToken; with neither, and none held yet, the project's default account for ingress), caddy (acmeEmail) or none. The result's accountId and accountName say which account the tunnel goes through. Needs machine:update.",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: machineParams.extend(machineIngressBodySchema.shape),
      result: machineIngressSchema,
    },
    handler: async ({ params }) => {
      const { project, project_name, machine, ...body } = params;
      return this.machines.setMachineIngress({
        params: {
          projectId: await this.project({ project, project_name }),
          machine,
        },
        body,
      });
    },
  });
}
