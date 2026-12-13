import { MachineCommandService, MachineService } from "@lore/core/api";
import {
  type HostCommand,
  type Machine,
  type MachineCommand,
  machineCommands,
  machineInventories,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import type { HostCommandKind, HostCommandPayload } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import type { StackModel } from "../schemas/stackModelSchema.ts";

type Tree = Record<string, any>;

/**
 * Stacks on machines (the TypeScript Bay): which machine a stack
 * environment runs on, whether it may, and its commands.
 *
 * An environment's `machineId` wins; with neither a host nor a machine of
 * its own it takes the stack's. A machine runs a project's stacks when it is
 * lent to the project (`machine_projects`, the home project included) and
 * runs apps (`apps.enabled` in the config Lore holds for it).
 *
 * The rows a stack deploy writes keep their `hostId` column, which holds
 * the machine's id for a machine: the column is a soft reference, and the
 * command id is what every read follows.
 */
export class StackMachines {
  protected readonly machines = $repository(machines);
  protected readonly loans = $repository(machineProjects);
  protected readonly commands = $repository(machineCommands);
  protected readonly inventories = $repository(machineInventories);
  protected readonly queue = $inject(MachineCommandService);
  protected readonly machineService = $inject(MachineService);

  /** The machine id an environment runs on, or undefined when it is a host's. */
  machineIdOf(
    stack: { hostId?: string; machineId?: string },
    environment: { hostId?: string; machineId?: string },
  ): string | undefined {
    if (environment.machineId) {
      return environment.machineId;
    }
    if (environment.hostId) {
      return undefined;
    }
    return stack.machineId;
  }

  /** The machine, lent to the project; with `deploy`, one that runs apps. */
  async machineFor(
    projectId: number,
    machineId: string,
    where: string,
    options: { deploy?: boolean } = {},
  ): Promise<Machine> {
    const machine = await this.machines.findById(machineId);
    const loan = machine
      ? await this.loans.findOne({
          where: {
            machineId: { eq: machine.id },
            projectId: { eq: projectId },
          },
        })
      : undefined;
    if (!machine || !loan) {
      throw new NotFoundError(
        `The machine ${where} runs on is no longer lent to this project. Ask its home project to lend it again.`,
      );
    }
    if (
      options.deploy &&
      (machine.config as Tree | undefined)?.apps?.enabled !== true
    ) {
      throw new BadRequestError(
        `The machine '${machine.slug}' does not run apps. Turn apps on in its configuration (apps:enabled) first.`,
      );
    }
    return machine;
  }

  /**
   * The machine, when it is still lent to the project; undefined otherwise.
   * A read, never a refusal: what a copy's Backups tab asks (#Q5091).
   */
  async lent(
    projectId: number,
    machineId: string,
  ): Promise<Machine | undefined> {
    const machine = await this.machines.findById(machineId);
    if (!machine) {
      return undefined;
    }
    const loan = await this.loans.findOne({
      where: { machineId: { eq: machine.id }, projectId: { eq: projectId } },
    });
    return loan ? machine : undefined;
  }

  /**
   * The apps a machine last reported (`machine_inventories`, Bay's `apps`
   * part): its instance name (`<project>-<app>`), environment and state.
   * Undefined when it never reported them.
   */
  async appsOf(machineId: string): Promise<
    | {
        reportedAt: string;
        apps: Array<{ name: string; env: string; state?: string }>;
      }
    | undefined
  > {
    const [row] = await this.inventories.findMany({
      where: { machineId: { eq: machineId } },
      orderBy: { column: "at", direction: "desc" },
      limit: 1,
    });
    const list = (row?.data as Tree | undefined)?.apps?.list;
    if (!row || !Array.isArray(list)) {
      return undefined;
    }
    return {
      reportedAt: row.at,
      apps: (list as Tree[])
        .filter((it) => !it.stack)
        .map((it) => ({
          name: String(it.name ?? ""),
          env: String(it.env ?? ""),
          ...(typeof it.state === "string" ? { state: it.state } : {}),
        })),
    };
  }

  /**
   * Whether the machine's link is open now: `MachineService`'s rule.
   */
  isOnline(machine: Machine): boolean {
    return this.machineService.isOnline(machine);
  }

  /**
   * Whether the machine runs apps, in the configuration Lore holds.
   */
  runsApps(machine: Machine): boolean {
    return (machine.config as Tree | undefined)?.apps?.enabled === true;
  }

  /** Lend-check a machine a stack or an environment is pointed at. */
  async assertLent(projectId: number, machineId: string): Promise<void> {
    await this.machineFor(projectId, machineId, "this stack");
  }

  /** The ingress mode the machine runs, from the configuration Lore holds. */
  ingressOf(machine: Machine): "cloudflare" | "caddy" | "none" {
    const mode = (machine.config as Tree | undefined)?.apps?.ingress?.mode;
    return mode === "cloudflare" || mode === "caddy" ? mode : "none";
  }

  /**
   * Refuses what the machine's ingress cannot serve: a Cloudflare tunnel
   * carries HTTP only, so no `x-lore.tcp`; TLS on a TCP port serves
   * Caddy's certificates, so `x-lore.tls` needs the caddy ingress.
   */
  assertIngress(model: StackModel, machine: Machine): void {
    const mode = this.ingressOf(machine);
    const problems = model.services
      .filter((s) => s.tcp)
      .flatMap((s) =>
        mode === "cloudflare"
          ? [
              `service ${s.name}: ${s.tls ? "x-lore.tls" : "x-lore.tcp"} opens public port ${s.tcp}, and machine '${machine.slug}' serves HTTP through its Cloudflare tunnel only`,
            ]
          : s.tls && mode !== "caddy"
            ? [
                `service ${s.name}: x-lore.tls serves Caddy's certificates, and machine '${machine.slug}' runs no caddy ingress`,
              ]
            : [],
      );
    if (problems.length > 0) {
      throw new BadRequestError(
        `The compose file cannot run here:\n  ${problems.join("\n  ")}`,
      );
    }
  }

  /**
   * What the machine last reported of its stacks, shaped as a host's
   * inventory: one entry per member service, and each environment's
   * stopped flag.
   */
  async inventoryOf(machineId: string): Promise<
    | {
        reportedAt: string;
        apps: Array<{
          stack: string;
          env: string;
          service: string;
          state?: string;
          running?: boolean;
          domains?: string[];
          memoryBytes?: number;
          restarts?: number;
          startedAt?: string;
        }>;
        stacks: Array<{
          stack: string;
          env: string;
          stopped?: boolean;
          notBackedUp?: string[];
        }>;
      }
    | undefined
  > {
    const [row] = await this.inventories.findMany({
      where: { machineId: { eq: machineId } },
      orderBy: { column: "at", direction: "desc" },
      limit: 1,
    });
    const list = (row?.data as Tree | undefined)?.stacks?.list;
    if (!row || !Array.isArray(list)) {
      return undefined;
    }
    const apps = [];
    const stacks = [];
    for (const entry of list as Tree[]) {
      const [stack, env] = String(entry.key ?? "").split("/");
      if (!stack || !env) {
        continue;
      }
      stacks.push({
        stack,
        env,
        stopped: Boolean(entry.stopped),
        notBackedUp: Array.isArray(entry.notBackedUp)
          ? (entry.notBackedUp as string[])
          : undefined,
      });
      for (const svc of (entry.services ?? []) as Tree[]) {
        apps.push({
          stack,
          env,
          service: String(svc.service),
          state: typeof svc.state === "string" ? svc.state : undefined,
          running: svc.state === "running",
          domains: Array.isArray(svc.domains) ? svc.domains : undefined,
        });
      }
    }
    return { reportedAt: row.at, apps, stacks };
  }

  async enqueue(
    machine: Machine,
    input: { kind: HostCommandKind; payload: HostCommandPayload },
    requestedBy?: string,
  ): Promise<MachineCommand> {
    return await this.queue.enqueue(machine, input, requestedBy);
  }

  async command(id: string): Promise<MachineCommand | undefined> {
    return await this.commands.findOne({ where: { id: { eq: id } } });
  }

  async commandsByIds(ids: string[]): Promise<MachineCommand[]> {
    if (ids.length === 0) {
      return [];
    }
    return await this.commands.findMany({ where: { id: { inArray: ids } } });
  }

  /**
   * A machine command as the stack services read a host's: they read its
   * id, kind, payload, status, step, reason, times and result file;
   * `hostId` carries the machine id.
   */
  asHostCommand(command: MachineCommand): HostCommand {
    const { machineId, ...rest } = command;
    return { ...rest, hostId: machineId } as HostCommand;
  }
}
