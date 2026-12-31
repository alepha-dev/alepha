import { readFileSync } from "node:fs";

import type {
  HostJobController,
  ProjectMachineController,
} from "@lore/core/api";
import type { MachineNewRuns, MachineResource } from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { $command, UsageError } from "alepha/command";
import { $client } from "alepha/server/links";

import { $projectFlag } from "../schemas/projectFlag.ts";
import { LoreClientService } from "../services/LoreClientService.ts";
import { LoreJobStatus } from "../services/LoreJobStatus.ts";
import { LoreMachineProvisioner } from "../services/LoreMachineProvisioner.ts";
import { LoreOutput } from "../services/LoreOutput.ts";
import { LoreProjectResolver } from "../services/LoreProjectResolver.ts";
import { HostProviders } from "../services/providers/HostProviders.ts";
import { JobCommand } from "./JobCommand.ts";

/**
 * `lore machine`: the computers running the TypeScript Bay that a project
 * holds or borrows (#Q4951, epic #E205).
 *
 * ```bash
 * lore machine create ovh-2 -p acme     # prints the install command, once
 * lore machine list -p acme
 * lore machine jobs ovh-2 -p acme --status running
 * lore machine upgrade ovh-2 -p acme
 * lore machine runs ovh-2 spare -p acme   # takes unnamed runs when auto ones are full
 * lore machine default ovh-2 -p acme   # auto, and the project's other auto ones spare
 * lore machine default ovh-2 --ci -p acme   # what its pipelines try first
 * lore machine ingress set ovh-2 --mode caddy --acme-email ops@acme.app
 * ```
 *
 * A machine is managed in its home project by `machine:*`; `<machine>` is
 * its slug there, or its id.
 *
 * ⚠️ The token `create` and `enrol` print is the only cleartext copy: it is
 * valid 30 minutes, once.
 */
export class MachineCommand {
  protected readonly client = $inject(LoreClientService);
  protected readonly projects = $inject(LoreProjectResolver);
  protected readonly render = $inject(LoreOutput);
  protected readonly providers = $inject(HostProviders);
  protected readonly provisioner = $inject(LoreMachineProvisioner);
  protected readonly jobStatus = $inject(LoreJobStatus);

  protected readonly api = $client<ProjectMachineController>(
    this.client.scope(),
  );

  protected readonly jobsApi = $client<HostJobController>(this.client.scope());

  /**
   * A machine's New runs values (#E274), as `MACHINE_NEW_RUNS` lists them:
   * this package imports no runtime value of Lore's.
   */
  protected static readonly NEW_RUNS: readonly MachineNewRuns[] = [
    "auto",
    "spare",
    "named",
  ];

  protected static readonly NEW_RUNS_SAYS: Record<MachineNewRuns, string> = {
    auto: "any run that names no machine",
    spare: "runs that name no machine when no auto machine has room",
    named: "only the runs that name it",
  };

  protected static readonly MACHINE_ARG = z.text({
    title: "machine",
    description: "The machine's slug in the project, or its id.",
  });

  /**
   * A threshold flag (#Q5289): a whole percent from 1 to 100, or `none`,
   * which turns it off.
   */
  protected static percentLimitOf(flag: string, raw: string): number | null {
    const text = raw.trim().toLowerCase();
    if (text === "none") return null;
    const value = /^\d{1,3}%?$/.test(text) ? Number.parseInt(text, 10) : NaN;
    if (!Number.isInteger(value) || value < 1 || value > 100) {
      throw new UsageError(`${flag} takes a percent from 1 to 100, or none.`);
    }
    return value;
  }

  /** The one line to run on the machine, as the page shows it. */
  public installLine(token: string): string {
    return `curl -sSL ${LoreMachineProvisioner.INSTALL_URL} | sudo LORE_URL=${this.client.hostname()} LORE_TOKEN=${token} sh`;
  }

  protected state(machine: MachineResource): string {
    if (!machine.enrolled) return "waiting for enrolment";
    return machine.online ? "online" : "offline";
  }

  protected row(machine: MachineResource) {
    const version = machine.version
      ? `bay ${machine.version}${machine.upgradable ? ` (${machine.targetVersion} available)` : ""}`
      : undefined;
    return {
      handle: machine.slug,
      title: `${this.state(machine)}${machine.newRuns ? ` (${machine.newRuns})` : ""}${machine.defaultCi ? " (default CI)" : ""}${machine.home ? "" : ` (lent by ${machine.homeProjectSlug ?? machine.homeProjectId})`}`,
      fields: [
        version,
        [machine.modules.join(","), machine.ingress].filter(Boolean).join(" "),
      ],
    };
  }

  public readonly list = $command({
    name: "list",
    description:
      "The machines the project holds or borrows: state, Bay version, modules and ingress",
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const { items } = await this.api.listMachines({
        params: { projectId },
      });
      if (flags.output === "json") return this.render.json(print, items);
      this.render.list(
        print,
        items.map((it) => this.row(it)),
        undefined,
        "This project has no machine. Enrol one with: lore machine create <name>",
      );
    },
  });

  public readonly get = $command({
    name: "get",
    description:
      "One machine: what it reported (inventory, stats, events) and its last commands",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const machine = await this.api.getMachine({
        params: { projectId, machine: args },
      });
      if (flags.output === "json") return this.render.json(print, machine);
      this.render.entity(print, {
        fields: [
          ["machine", machine.slug],
          ["id", machine.id],
          ["state", this.state(machine)],
          ["new runs", machine.newRuns],
          ["default", machine.defaultCi ? "CI pipelines" : undefined],
          ["version", machine.version],
          ["target", machine.targetVersion],
          [
            "auto upgrade",
            machine.upgradeAuto === undefined
              ? undefined
              : machine.upgradeAuto
                ? "on"
                : "off",
          ],
          ["channel", machine.upgradeChannel],
          [
            "pending upgrade",
            machine.pendingUpgradeVersion
              ? `${machine.pendingUpgradeVersion}${machine.pendingUpgradeAuto ? " (automatic, once every job ends)" : ""}`
              : undefined,
          ],
          [
            "skipped",
            machine.upgradeSkipped
              ? `${machine.upgradeSkipped.version} (${machine.upgradeSkipped.reason})`
              : undefined,
          ],
          [
            "platform",
            [machine.platform, machine.arch].filter(Boolean).join("/"),
          ],
          ["modules", machine.modules.join(", ")],
          ["ingress", machine.ingress],
          ["public ip", machine.publicIp],
          [
            "alerts",
            machine.alertDiskPercent || machine.alertMemoryPercent
              ? [
                  machine.alertDiskPercent
                    ? `disk ${machine.alertDiskPercent}%`
                    : undefined,
                  machine.alertMemoryPercent
                    ? `memory ${machine.alertMemoryPercent}%`
                    : undefined,
                ]
                  .filter(Boolean)
                  .join(", ")
              : undefined,
          ],
          ["last seen", machine.lastSeenAt],
          [
            "config",
            machine.configRevision
              ? `revision ${machine.configRevision}, applied ${machine.configAckRevision ?? "none"}${machine.configError ? `, refused: ${machine.configError}` : ""}`
              : undefined,
          ],
        ],
        sections: machine.commands.length
          ? [
              {
                title: "Commands",
                lines: machine.commands.map(
                  (it) =>
                    `${it.createdAt}  ${it.kind}  ${it.status}${it.error ? `  ${it.error}` : ""}`,
                ),
              },
            ]
          : [],
      });
    },
  });

  public readonly create = $command({
    name: "create",
    description:
      "Enrol a machine in the project. Prints the one command to run on it; its token is shown once and valid 30 minutes",
    args: z.text({ title: "name", description: "The machine's slug." }),
    use: [$projectFlag()],
    flags: z.object({
      label: z.text({ description: "A free label." }).optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const minted = await this.api.createMachine({
        params: { projectId },
        body: { slug: args, ...(flags.label ? { label: flags.label } : {}) },
      });
      this.render.written(
        print,
        flags.output,
        { ...minted, install: this.installLine(minted.enrolmentToken) },
        `Created machine ${minted.machine.slug}. On the machine, within 30 minutes, run:\n  ${this.installLine(minted.enrolmentToken)}`,
      );
    },
  });

  public readonly enrol = $command({
    name: "enrol",
    description:
      "A new one-time token for a machine whose first one expired or whose disk was wiped; the bearer it held stops working",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const minted = await this.api.reenrolMachine({
        params: { projectId, machine: args },
      });
      this.render.written(
        print,
        flags.output,
        { ...minted, install: this.installLine(minted.enrolmentToken) },
        `New token for ${minted.machine.slug}. On the machine, within 30 minutes, run:\n  ${this.installLine(minted.enrolmentToken)}`,
      );
    },
  });

  public readonly update = $command({
    name: "update",
    description:
      "Rename a machine, change its label, or set its disk and memory alert thresholds",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      name: z.text({ description: "Its new slug." }).optional(),
      label: z
        .text({ description: "Its new label; an empty one clears it." })
        .optional(),
      "alert-disk": z
        .text({
          description:
            "Alert when disk use reaches this percent (85), or none to turn it off.",
        })
        .optional(),
      "alert-memory": z
        .text({
          description:
            "Alert when memory use reaches this percent (90), or none to turn it off.",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      if (
        flags.name === undefined &&
        flags.label === undefined &&
        flags["alert-disk"] === undefined &&
        flags["alert-memory"] === undefined
      ) {
        throw new UsageError(
          "Nothing to change: pass --name, --label, --alert-disk or --alert-memory.",
        );
      }
      const alertDisk =
        flags["alert-disk"] === undefined
          ? undefined
          : MachineCommand.percentLimitOf("--alert-disk", flags["alert-disk"]);
      const alertMemory =
        flags["alert-memory"] === undefined
          ? undefined
          : MachineCommand.percentLimitOf(
              "--alert-memory",
              flags["alert-memory"],
            );
      const { projectId } = await this.projects.named(flags.project);
      const updated = await this.api.updateMachine({
        params: { projectId, machine: args },
        body: {
          ...(flags.name !== undefined ? { slug: flags.name } : {}),
          ...(flags.label !== undefined ? { label: flags.label || null } : {}),
          ...(alertDisk !== undefined ? { alertDiskPercent: alertDisk } : {}),
          ...(alertMemory !== undefined
            ? { alertMemoryPercent: alertMemory }
            : {}),
        },
      });
      this.render.written(
        print,
        flags.output,
        updated,
        `Updated machine ${updated.slug}`,
      );
    },
  });

  public readonly delete = $command({
    name: "delete",
    description:
      "Delete a machine; refused while an app, a stack or a job names it. Nothing on the machine stops",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      yes: z
        .boolean()
        .describe("Required: the machine's link and history go with it.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      if (!flags.yes) {
        throw new UsageError(
          "Nothing deleted: the machine's link and history would go. Pass --yes to delete it.",
        );
      }
      const { projectId } = await this.projects.named(flags.project);
      const result = await this.api.deleteMachine({
        params: { projectId, machine: args },
      });
      this.render.written(
        print,
        flags.output,
        result,
        `Deleted machine ${args}`,
      );
    },
  });

  public readonly upgradeAll = $command({
    name: "upgrade-all",
    description:
      "Upgrade every machine of the project that runs an older Bay than the one this Lore installs on it (or cancel pending upgrades with --cancel)",
    use: [$projectFlag()],
    flags: z.object({
      cancel: z
        .boolean()
        .describe("Cancel all pending upgrades and reopen their queues.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const result = await this.api.upgradeAllMachines({
        params: { projectId },
        body: flags.cancel ? { cancel: true } : {},
      });
      if (flags.output === "json") return this.render.json(print, result);
      if (flags.cancel) {
        for (const it of result.cancelled ?? []) {
          print(`${it.slug}: cancelled pending upgrade to Bay ${it.version}`);
        }
        if (!(result.cancelled ?? []).length) {
          print("No pending machine upgrades.");
        }
        return;
      }
      for (const it of result.queued)
        print(`${it.slug}: upgrading to Bay ${it.version}`);
      for (const it of result.pending)
        print(
          `${it.slug}: upgrade pending to Bay ${it.version} (waiting for running write jobs)`,
        );
      for (const it of result.skipped) print(`${it.slug}: ${it.reason}`);
      if (
        !result.queued.length &&
        !result.pending.length &&
        !result.skipped.length
      )
        print("This project has no machine.");
    },
  });

  public readonly upgrade = $command({
    name: "upgrade",
    description:
      "Upgrade a machine's Bay, to the version this Lore installs unless --version names one (or cancel a pending upgrade with --cancel)",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      version: z
        .text({
          description: "The exact version, x.y.z or x.y.z-latest.<n>.",
        })
        .optional(),
      cancel: z
        .boolean()
        .describe("Cancel a pending upgrade and reopen the job queue.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const queued = await this.api.upgradeMachine({
        params: { projectId, machine: args },
        body: {
          ...(flags.version ? { version: flags.version } : {}),
          ...(flags.cancel ? { cancel: true } : {}),
        },
      });
      const message = flags.cancel
        ? queued.cancelled
          ? `Cancelled pending upgrade of ${args}${queued.version ? ` (Bay ${queued.version})` : ""}`
          : `${args} had no pending upgrade`
        : queued.pending
          ? `Upgrade pending for ${args} to Bay ${queued.version} (waiting for running write jobs)`
          : `Upgrading ${args} to Bay ${queued.version}`;
      this.render.written(print, flags.output, queued, message);
    },
  });

  public readonly restart = $command({
    name: "restart",
    description:
      "Restart a machine's Bay through its supervisor; refused offline and while a job runs on it",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const queued = await this.api.restartMachine({
        params: { projectId, machine: args },
      });
      this.render.written(
        print,
        flags.output,
        queued,
        `Restarting Bay on ${args}: lore machine commands ${args} shows how it ended`,
      );
    },
  });

  public readonly appsScale = $command({
    name: "scale",
    description:
      "Run one app of a machine, or a stack's app service (<stack>.<service>), at 1 to 32 replicas, live",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      app: z.text({
        description:
          "The app, as the machine's Apps tab lists it: <stack>.<service> for a stack's.",
      }),
      environment: z.text({ aliases: ["e"], description: "Its environment." }),
      replicas: z.integer().min(1).max(32).describe("How many, 1 to 32."),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const queued = await this.api.scaleMachineApp({
        params: { projectId, machine: args },
        body: {
          app: flags.app,
          environment: flags.environment,
          replicas: flags.replicas,
        },
      });
      this.render.written(
        print,
        flags.output,
        queued,
        `Scaling ${flags.app}/${flags.environment} on ${args} to ${flags.replicas} replicas: \`lore machine commands ${args}\` shows how it went`,
      );
    },
  });

  public readonly apps = $command({
    name: "apps",
    description: "The apps a machine runs",
    children: [this.appsScale],
    handler: async ({ help }) => help(),
  });

  public readonly commands = $command({
    name: "commands",
    description: "The commands a machine was sent, newest first",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      limit: z.integer().min(1).max(200).describe("How many.").optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const { items } = await this.api.listMachineCommands({
        params: { projectId, machine: args },
        query: flags.limit ? { limit: flags.limit } : {},
      });
      if (flags.output === "json") return this.render.json(print, items);
      this.render.list(
        print,
        items.map((it) => ({
          handle: it.createdAt,
          title: `${it.kind} ${it.status}`,
          fields: [it.step, it.error],
        })),
        undefined,
        "No command was sent to this machine.",
      );
    },
  });

  /**
   * Every job of a machine, whatever its project (#Q4524), the twin of
   * `host_jobs`: `machine:read` in the machine's home project. A job of a
   * project the caller cannot read comes with its project, status and times
   * alone. `--cancel` stops one of them, under `machine:update` there.
   */
  public readonly jobs = $command({
    name: "jobs",
    description:
      "Every job that ran on a machine, newest first, whatever its project; --cancel stops one",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      status: z
        .enum([
          "queued",
          "running",
          "succeeded",
          "failed",
          "cancelled",
          "timed_out",
        ])
        .describe("Only the jobs in this status.")
        .optional(),
      limit: z
        .integer()
        .min(1)
        .max(500)
        .describe("How many jobs, newest first. Defaults to 50.")
        .optional(),
      cancel: z
        .text({
          title: "job",
          description:
            "Stop this job of the machine, by id, instead of listing: any project's, with machine:update in the machine's home project",
        })
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const machine = await this.api.getMachine({
        params: { projectId, machine: args },
      });
      if (flags.cancel) {
        const job = await this.jobsApi.cancelHostJob({
          params: { machineId: machine.id, jobId: flags.cancel },
        });
        this.render.written(
          print,
          flags.output,
          job,
          job.status === "cancelled"
            ? `Cancelled job ${job.id} on ${machine.slug}`
            : `Stopping job ${job.id} on ${machine.slug}`,
        );
        return;
      }
      const limit = flags.limit ?? 50;
      const { items } = await this.jobsApi.listHostJobs({
        params: { machineId: machine.id },
        query: { limit: flags.status ? 500 : limit },
      });
      const jobs = (
        flags.status
          ? items.filter((item) => item.status === flags.status)
          : items
      ).slice(0, limit);
      if (flags.output === "json") {
        this.render.json(print, { machine: machine.slug, jobs });
        return;
      }
      this.render.list(
        print,
        jobs.map((job) => ({
          handle: job.id,
          title: `${job.prompt ?? job.kind} ${JobCommand.statusOf(job)}`,
          fields: [`in ${job.project.slug ?? job.project.title}`, job.queuedAt],
        })),
        undefined,
        this.jobStatus.empty(flags.status, "on this machine"),
      );
    },
  });

  public readonly lend = $command({
    name: "lend",
    description:
      "Lend a machine to another project, which may then deploy onto it; machine:lend in both",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      to: z.text({ description: "The project to lend it to, by slug or id." }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const to = await this.projects.named(flags.to);
      const lent = await this.api.lendMachine({
        params: { projectId, machine: args },
        body: { projectId: to.projectId },
      });
      this.render.written(
        print,
        flags.output,
        lent,
        `Lent ${lent.slug} to ${flags.to}`,
      );
    },
  });

  public readonly default = $command({
    name: "default",
    description:
      "Make a machine the project holds or borrows its default: its New runs becomes auto and the project's other auto machines spare (see lore machine runs), or with --ci the one its pipelines try first; it must run jobs",
    args: MachineCommand.MACHINE_ARG.optional(),
    use: [$projectFlag()],
    flags: z.object({
      ci: z
        .boolean()
        .describe(
          "The default CI machine, the one pipelines try first, not the default machine.",
        )
        .optional(),
      clear: z
        .boolean()
        .describe("With --ci, and no machine: remove the default CI machine.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      if (flags.clear && (!flags.ci || args)) {
        throw new UsageError(
          "--clear goes with --ci and no machine: only the default CI machine can be cleared.",
        );
      }
      if (!flags.clear && !args) {
        throw new UsageError(
          `Name the machine${flags.ci ? ", or pass --clear" : ""}. \`lore machine list\` shows the current defaults.`,
        );
      }
      const { projectId } = await this.projects.named(flags.project);
      if (flags.ci) {
        const result = await this.api.setDefaultCiMachine({
          params: { projectId },
          body: { machineId: args ?? null },
        });
        // Named as the plain form names it, whether by slug or by id.
        const machine = args
          ? (await this.api.listMachines({ params: { projectId } })).items.find(
              (it) => it.id === result.defaultCiMachineId,
            )
          : undefined;
        return this.render.written(
          print,
          flags.output,
          machine ?? result,
          args
            ? `${machine?.slug ?? args} is the project's default CI machine`
            : "The project has no default CI machine: its pipelines try the default machine first",
        );
      }
      const machine = await this.api.setDefaultMachine({
        params: { projectId, machine: args! },
      });
      this.render.written(
        print,
        flags.output,
        machine,
        `${machine.slug} is the project's default machine: auto, and the project's other auto machines are spare now`,
      );
    },
  });

  public readonly runs = $command({
    name: "runs",
    description:
      "Set which runs that name no machine a machine takes in the project: auto (any), spare (only when no auto machine has a free slot) or named (only the runs that name it)",
    args: z.tuple([
      MachineCommand.MACHINE_ARG,
      z.text({
        title: "value",
        description: "auto, spare or named.",
      }),
    ]),
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const [ref, value] = args;
      if (!MachineCommand.NEW_RUNS.includes(value as never)) {
        throw new UsageError(
          `New runs is one of ${MachineCommand.NEW_RUNS.join(", ")}, not "${value}".`,
        );
      }
      const { projectId } = await this.projects.named(flags.project);
      const machine = await this.api.setMachineNewRuns({
        params: { projectId, machine: ref },
        body: { newRuns: value as MachineNewRuns },
      });
      this.render.written(
        print,
        flags.output,
        machine,
        `${machine.slug} takes ${MachineCommand.NEW_RUNS_SAYS[value as MachineNewRuns]} in this project`,
      );
    },
  });

  public readonly unlend = $command({
    name: "unlend",
    description:
      "Take a machine's loan back from a borrowing project, or detach a lent machine from its borrower",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      from: z.text({ description: "The borrowing project, by slug or id." }),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const from = await this.projects.named(flags.from);
      const result = await this.api.unlendMachine({
        params: {
          projectId,
          machine: args,
          otherProjectId: from.projectId,
        },
      });
      this.render.written(
        print,
        flags.output,
        result,
        `Took ${args} back from ${flags.from}`,
      );
    },
  });

  public readonly configSet = $command({
    name: "set",
    description:
      "Replace the configuration Lore holds for a machine, as JSON (a string, @file or - for stdin). Its lore section is the machine's own; secrets left out are kept",
    args: z.tuple([
      MachineCommand.MACHINE_ARG,
      z.text({
        title: "config",
        description: "JSON, @file, or - for stdin.",
        size: "rich",
      }),
    ]),
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const [machine, raw] = args;
      const text =
        raw === "-"
          ? readFileSync(0, "utf8")
          : raw.startsWith("@")
            ? readFileSync(raw.slice(1), "utf8")
            : raw;
      let config: unknown;
      try {
        config = JSON.parse(text);
      } catch {
        throw new UsageError("The configuration is not valid JSON.");
      }
      if (!config || typeof config !== "object" || Array.isArray(config)) {
        throw new UsageError("The configuration is a JSON object.");
      }
      const { projectId } = await this.projects.named(flags.project);
      const result = await this.api.configureMachine({
        params: { projectId, machine },
        body: { config: config as Record<string, unknown> },
      });
      this.render.written(
        print,
        flags.output,
        result,
        `Sent configuration revision ${result.revision} to ${machine}`,
      );
    },
  });

  public readonly configPatch = $command({
    name: "patch",
    description:
      "Set some keys of the configuration Lore holds for a machine, keeping every other: --set runners:memoryMax=85% --set runners:concurrency:write=2 (a value is read as JSON when it parses, else as text; null removes the key)",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      set: z
        .array(z.text())
        .describe("key=value, by Bay's colon path; repeated."),
      expectedRevision: z
        .integer()
        .min(0)
        .describe(
          "The configuration revision this patch was read at; a newer one refuses it.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const set = MachineCommand.patchOf(flags.set);
      const { projectId } = await this.projects.named(flags.project);
      const result = await this.api.patchMachineConfig({
        params: { projectId, machine: args },
        body: {
          set,
          ...(flags.expectedRevision === undefined
            ? {}
            : { expectedRevision: flags.expectedRevision }),
        },
      });
      this.render.written(
        print,
        flags.output,
        result,
        `Sent configuration revision ${result.revision} to ${args}`,
      );
    },
  });

  /**
   * `key=value` pairs as a patch: a value that parses as JSON is that value
   * (`2`, `true`, `null`), anything else its text (`85%`, `9.7GB`).
   */
  public static patchOf(pairs: string[]): Record<string, unknown> {
    const set: Record<string, unknown> = {};
    for (const pair of pairs) {
      const at = pair.indexOf("=");
      if (at <= 0) {
        throw new UsageError(`"${pair}" is not key=value.`);
      }
      const raw = pair.slice(at + 1);
      let value: unknown = raw;
      try {
        value = JSON.parse(raw);
      } catch {
        // Plain text.
      }
      set[pair.slice(0, at)] = value;
    }
    if (Object.keys(set).length === 0) {
      throw new UsageError("Give at least one --set key=value.");
    }
    return set;
  }

  public readonly config = $command({
    name: "config",
    description: "The configuration Lore holds for a machine",
    children: [this.configSet, this.configPatch],
    handler: async ({ help }) => help(),
  });

  public readonly ingressGet = $command({
    name: "get",
    description:
      "How a machine takes public traffic: cloudflare, caddy or none, and what it last reported",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({ ...LoreOutput.FLAGS }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const ingress = await this.api.getMachineIngress({
        params: { projectId, machine: args },
      });
      if (flags.output === "json") return this.render.json(print, ingress);
      this.render.entity(print, {
        fields: [
          ["mode", ingress.mode],
          [
            "account",
            ingress.accountName
              ? `${ingress.accountName} (${ingress.accountId})`
              : ingress.accountId,
          ],
          ["tunnel token", ingress.tunnelTokenSet ? "set" : undefined],
          ["replicas", ingress.replicas?.toString()],
          ["acme email", ingress.acmeEmail],
          [
            "ports",
            ingress.httpPort || ingress.httpsPort
              ? `${ingress.httpPort ?? 80}/${ingress.httpsPort ?? 443}`
              : undefined,
          ],
        ],
      });
    },
  });

  public readonly ingressSet = $command({
    name: "set",
    description:
      "Set how a machine takes public traffic: cloudflare (an Account or a tunnel token), caddy (ACME) or none",
    args: MachineCommand.MACHINE_ARG,
    use: [$projectFlag()],
    flags: z.object({
      mode: z.enum(["cloudflare", "caddy", "none"]).describe("The ingress."),
      account: z
        .text({
          description:
            "cloudflare: the Account's id. Left out, the machine keeps its account or tunnel token; with neither, the project's default account for ingress.",
        })
        .optional(),
      "tunnel-token": z
        .text({
          description:
            "cloudflare: the tunnel token; - reads it from stdin, so no shell history keeps it.",
        })
        .optional(),
      replicas: z
        .integer()
        .min(1)
        .max(4)
        .describe("cloudflare: how many cloudflared replicas, 2 by default.")
        .optional(),
      "acme-email": z
        .text({
          description: "caddy: the email the certificates are asked with.",
        })
        .optional(),
      "http-port": z
        .integer()
        .min(1)
        .max(65535)
        .describe("caddy: the HTTP port, 80 by default.")
        .optional(),
      "https-port": z
        .integer()
        .min(1)
        .max(65535)
        .describe("caddy: the HTTPS port, 443 by default.")
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ args, flags, print }) => {
      const { projectId } = await this.projects.named(flags.project);
      const token =
        flags["tunnel-token"] === "-"
          ? readFileSync(0, "utf8").trim()
          : flags["tunnel-token"];
      const ingress = await this.api.setMachineIngress({
        params: { projectId, machine: args },
        body: {
          mode: flags.mode,
          ...(flags.account ? { accountId: flags.account } : {}),
          ...(token ? { tunnelToken: token } : {}),
          ...(flags.replicas ? { replicas: flags.replicas } : {}),
          ...(flags["acme-email"] ? { acmeEmail: flags["acme-email"] } : {}),
          ...(flags["http-port"] ? { httpPort: flags["http-port"] } : {}),
          ...(flags["https-port"] ? { httpsPort: flags["https-port"] } : {}),
        },
      });
      this.render.written(
        print,
        flags.output,
        ingress,
        ingress.mode === "cloudflare" && ingress.accountName
          ? `${args} now takes public traffic through cloudflare, with the account ${ingress.accountName}`
          : `${args} now takes public traffic through ${ingress.mode}`,
      );
    },
  });

  public readonly ingress = $command({
    name: "ingress",
    description: "How a machine takes public traffic",
    children: [this.ingressGet, this.ingressSet],
    handler: async ({ help }) => help(),
  });

  public readonly provision = $command({
    name: "provision",
    description:
      "Buy a server from a cloud provider, install Bay on it and enrol it as a machine of the project; waits until it is online",
    use: [$projectFlag()],
    flags: z.object({
      provider: z
        .text({
          description:
            "Where to buy the server (scaleway). Omit it to list the providers and what each needs",
        })
        .optional(),
      name: z
        .text({
          description:
            "The machine's slug. Default: three random words, e.g. small-skilled-pie",
        })
        .optional(),
      type: z
        .text({ description: "The server type. Default: the provider's" })
        .optional(),
      zone: z
        .text({ description: "The zone. Default: the provider's" })
        .optional(),
      timeout: z
        .integer()
        .min(1)
        .describe(
          "How long to wait for it to come online, in seconds. Default 300.",
        )
        .optional(),
      ...LoreOutput.FLAGS,
    }),
    handler: async ({ flags, print }) => {
      const provider = this.providers.pick(flags.provider);
      const { projectId } = await this.projects.named(flags.project);
      const done = await this.provisioner.provision(
        {
          provider,
          projectId,
          ...(flags.name ? { name: flags.name } : {}),
          type: flags.type ?? provider.defaults.type,
          zone: flags.zone ?? provider.defaults.zone,
          timeoutSeconds: flags.timeout ?? 300,
        },
        flags.output === "json" ? () => {} : print,
      );
      this.render.written(
        print,
        flags.output,
        done,
        done.online
          ? `Machine ${done.slug} is online at ${done.publicIp}`
          : `Machine ${done.slug} was created at ${done.publicIp} but is not online yet: lore machine get ${done.slug}`,
      );
    },
  });

  /**
   * ⚠️ Declared after its children. `CliProvider.findCommand` resolves by
   * `findLast`, so a second class declaring `machine` would shadow this one.
   */
  public readonly machine = $command({
    name: "machine",
    description:
      "The machines running Bay that the project holds or borrows: enrol, configure, upgrade, lend and delete them",
    children: [
      this.list,
      this.get,
      this.create,
      this.enrol,
      this.update,
      this.delete,
      this.upgrade,
      this.upgradeAll,
      this.restart,
      this.commands,
      this.apps,
      this.jobs,
      this.lend,
      this.unlend,
      this.default,
      this.runs,
      this.config,
      this.ingress,
      this.provision,
    ],
    handler: async ({ help }) => help(),
  });
}
