import { MachineCommandService, MachineService } from "@lore/core/api";
import {
  type HostCommand,
  type HostInventoryApp,
  hostInventoryBackupSchema,
  type Machine,
  type MachineCommand,
  machineCommands,
  machineEvents,
  machineInventories,
  machineProjects,
  machines,
} from "@lore/core/schemas";
import type { HostCommandKind, HostCommandPayload } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import type { AppBackupEvent } from "../schemas/appBackupEventSchema.ts";
import type { StackModel } from "../schemas/stackModelSchema.ts";

type Tree = Record<string, any>;

/** What a machine last reported of its stacks. */
export interface StackInventory {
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
    replicaCount?: number;
    replicas?: Array<{ index: number; healthy: boolean; restarts: number }>;
  }>;
  stacks: Array<{
    stack: string;
    env: string;
    stopped?: boolean;
    notBackedUp?: string[];
  }>;
}

/**
 * Stacks on machines (the TypeScript Bay): which machine a stack
 * environment runs on, whether it may, and its commands.
 *
 * An environment's `machineId` wins; with neither a host nor a machine of
 * its own it takes the stack's. A machine runs a project's stacks when it is
 * lent to the project (`machine_projects`, the home project included) and
 * runs apps (the `apps` module its last hello reported).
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
  protected readonly events = $repository(machineEvents);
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
    if (options.deploy && !this.runsApps(machine)) {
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
   * One app as the machine last reported it, shaped as a Bay host's
   * inventory row (`hostInventoryAppSchema`), with its backups (#Q5104).
   * `backups` is undefined when the machine reports no backup state for it
   * (a Bay older than #Q5104): a copy the console then lists untoned,
   * never as fresh. Undefined when the machine never reported the app.
   */
  async reportedApp(
    machineId: string,
    name: string,
    env: string,
  ): Promise<
    | { reportedAt: string; instance: HostInventoryApp; backups?: boolean }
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
    const it = (list as Tree[]).find(
      (app) => !app.stack && app.name === name && app.env === env,
    );
    if (!it) {
      return undefined;
    }
    return {
      reportedAt: row.at,
      instance: this.parseInventoryApp(it, name, env),
      ...(typeof it.backups === "boolean" ? { backups: it.backups } : {}),
    };
  }

  /**
   * Compose services of one stack environment as the machine last reported
   * them (`apps.list` rows with `serviceKind === "service"`, #Q5486), each
   * carrying its parsed `hostInventoryBackupSchema` block when Bay reports
   * backups for it.
   */
  async reportedStackServices(
    machineId: string,
    stack: string,
    env: string,
  ): Promise<
    | {
        reportedAt: string;
        services: Array<{
          service: string;
          name: string;
          instance: HostInventoryApp;
          backups?: boolean;
        }>;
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
    const services = (list as Tree[])
      .filter(
        (it) =>
          it.stack === stack &&
          it.env === env &&
          it.serviceKind === "service" &&
          typeof it.service === "string" &&
          it.service.length > 0,
      )
      .map((it) => {
        const service = String(it.service);
        const name = String(it.name || `${stack}.${service}`);
        return {
          service,
          name,
          instance: this.parseInventoryApp(it, name, env),
          ...(typeof it.backups === "boolean" ? { backups: it.backups } : {}),
        };
      });
    return { reportedAt: row.at, services };
  }

  /**
   * Latest reported `apps.list` entries per machine, in one batched read for
   * dashboards (`BackupFreshnessMetric`) so resolving apps and stack services
   * across a project never issues one inventory query per row.
   */
  async latestAppsByMachine(machineIds: string[]): Promise<
    Map<
      string,
      {
        reportedAt: string;
        apps: Array<{
          name: string;
          env: string;
          stack?: string;
          service?: string;
          serviceKind?: string;
          instance: HostInventoryApp;
          backups?: boolean;
        }>;
      }
    >
  > {
    const unique = [...new Set(machineIds)];
    const out = new Map<
      string,
      {
        reportedAt: string;
        apps: Array<{
          name: string;
          env: string;
          stack?: string;
          service?: string;
          serviceKind?: string;
          instance: HostInventoryApp;
          backups?: boolean;
        }>;
      }
    >();
    if (unique.length === 0) return out;
    const rows = await this.inventories.findMany({
      where: { machineId: { inArray: unique } },
      orderBy: { column: "at", direction: "desc" },
    });
    for (const row of rows) {
      if (out.has(row.machineId)) continue;
      const list = (row.data as Tree | undefined)?.apps?.list;
      if (!Array.isArray(list)) continue;
      const apps = (list as Tree[])
        .filter(
          (it) =>
            typeof it.name === "string" &&
            it.name.length > 0 &&
            typeof it.env === "string" &&
            it.env.length > 0,
        )
        .map((it) => {
          const name = String(it.name);
          const env = String(it.env);
          return {
            name,
            env,
            ...(typeof it.stack === "string" ? { stack: it.stack } : {}),
            ...(typeof it.service === "string" ? { service: it.service } : {}),
            ...(typeof it.serviceKind === "string"
              ? { serviceKind: it.serviceKind }
              : {}),
            instance: this.parseInventoryApp(it, name, env),
            ...(typeof it.backups === "boolean" ? { backups: it.backups } : {}),
          };
        });
      out.set(row.machineId, { reportedAt: row.at, apps });
    }
    return out;
  }

  protected parseInventoryApp(
    it: Tree,
    name: string,
    env: string,
  ): HostInventoryApp {
    const text = (value: unknown, max: number) =>
      typeof value === "string" && value.length > 0
        ? value.slice(0, max)
        : undefined;
    const state = text(it.state, 100);
    const parsedBackup =
      it.backup && typeof it.backup === "object"
        ? hostInventoryBackupSchema.safeParse(it.backup)
        : undefined;
    const port =
      Number.isInteger(it.port) && it.port >= 0 && it.port <= 65535
        ? (it.port as number)
        : undefined;
    return {
      app: name,
      env,
      running: state === "running" || state === "serving",
      backups: it.backups === true,
      problems: [],
      ...(text(it.runtime, 100) ? { runtime: text(it.runtime, 100) } : {}),
      ...(text(it.release, 100) ? { release: text(it.release, 100) } : {}),
      ...(port !== undefined ? { port } : {}),
      ...(Array.isArray(it.domains)
        ? {
            domains: (it.domains as unknown[])
              .filter((d): d is string => typeof d === "string")
              .slice(0, 20)
              .map((d) => d.slice(0, 253)),
          }
        : {}),
      ...(state ? { state } : {}),
      ...(it.stopped === true ? { stopped: true } : {}),
      ...(it.static === true ? { static: true } : {}),
      ...(text(it.lastBackupAt, 40)
        ? { lastBackupAt: text(it.lastBackupAt, 40) }
        : {}),
      ...(it.backupStale === true ? { backupStale: true } : {}),
      ...(text(it.lastBackupError, 2000)
        ? { lastBackupError: text(it.lastBackupError, 2000) }
        : {}),
      ...(parsedBackup?.success ? { backup: parsedBackup.data } : {}),
      ...(text(it.lastRequestAt, 40)
        ? { lastRequestAt: text(it.lastRequestAt, 40) }
        : {}),
      ...(text(it.stack, 100) ? { stack: text(it.stack, 100) } : {}),
      ...(text(it.service, 100) ? { service: text(it.service, 100) } : {}),
      ...(text(it.serviceKind, 20)
        ? { serviceKind: text(it.serviceKind, 20) }
        : {}),
    };
  }

  /**
   * The backup events a machine sent for one app (#Q5104), newest first,
   * shaped as a Bay host's (`host_events`): the machine names the app and
   * its environment in `data`, and `hostId` holds the machine's id.
   */
  async backupEvents(
    machineId: string,
    name: string,
    env: string,
    limit: number,
  ): Promise<AppBackupEvent[]> {
    const rows = await this.events.findMany({
      where: {
        machineId: { eq: machineId },
        or: StackMachines.BACKUP_EVENT_PREFIXES.map((prefix) => ({
          kind: { like: `${prefix}%` },
        })),
      },
      orderBy: { column: "at", direction: "desc" },
      limit: StackMachines.BACKUP_EVENTS_READ,
    });
    return rows
      .filter((row) => row.data?.app === name && row.data?.env === env)
      .slice(0, limit)
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        app: name,
        env,
        at: row.at,
        ...(row.data ? { data: row.data } : {}),
      }));
  }

  /**
   * Batched variant of {@link backupEvents} for several service/app names on
   * one machine (a stack environment's backed-up services, #Q5486), reading
   * `machine_events` once.
   */
  async backupEventsForNames(
    machineId: string,
    names: string[],
    env: string,
    limit: number,
  ): Promise<Map<string, AppBackupEvent[]>> {
    const out = new Map<string, AppBackupEvent[]>();
    for (const name of names) {
      out.set(name, []);
    }
    if (names.length === 0) {
      return out;
    }
    const wanted = new Set(names);
    const rows = await this.events.findMany({
      where: {
        machineId: { eq: machineId },
        or: StackMachines.BACKUP_EVENT_PREFIXES.map((prefix) => ({
          kind: { like: `${prefix}%` },
        })),
      },
      orderBy: { column: "at", direction: "desc" },
      limit: StackMachines.BACKUP_EVENTS_READ,
    });
    for (const row of rows) {
      const app = typeof row.data?.app === "string" ? row.data.app : undefined;
      if (!app || !wanted.has(app) || row.data?.env !== env) continue;
      const bucket = out.get(app)!;
      if (bucket.length >= limit) continue;
      bucket.push({
        id: row.id,
        kind: row.kind,
        app,
        env,
        at: row.at,
        ...(row.data ? { data: row.data } : {}),
      });
    }
    return out;
  }

  /** The kinds a machine's backup events carry: Bay's `emit` in `Backups`. */
  static readonly BACKUP_EVENT_PREFIXES = ["backup.", "restore.", "verify."];

  /**
   * How many of a machine's backup events are read to find one app's: the
   * app is in `data`, so the filter on it runs here, over the newest.
   */
  static readonly BACKUP_EVENTS_READ = 1000;

  /**
   * Whether the machine's link is open now: `MachineService`'s rule.
   */
  isOnline(machine: Machine): boolean {
    return this.machineService.isOnline(machine);
  }

  /**
   * Whether the machine runs apps: the modules its last hello reported, the
   * machine's own word, whatever Lore's copy of its config says (#Q5123).
   * Only a machine that never said hello falls back to that copy.
   */
  runsApps(machine: Machine): boolean {
    if (machine.modules) {
      return machine.modules.includes("apps");
    }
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
  async inventoryOf(machineId: string): Promise<StackInventory | undefined> {
    return (await this.inventoriesOf([machineId])).get(machineId);
  }

  /**
   * {@link inventoryOf} for several machines, in one read. A machine that
   * never reported its stacks is absent from the answer.
   */
  async inventoriesOf(
    machineIds: string[],
  ): Promise<Map<string, StackInventory>> {
    const out = new Map<string, StackInventory>();
    if (machineIds.length === 0) {
      return out;
    }
    const rows = await this.inventories.findMany({
      where: { machineId: { inArray: [...new Set(machineIds)] } },
      columns: ["machineId", "at", "data"],
    });
    for (const row of rows) {
      const inventory = this.readInventory(row);
      if (inventory) {
        out.set(row.machineId, inventory);
      }
    }
    return out;
  }

  protected readInventory(row: {
    at: string;
    data: unknown;
  }): StackInventory | undefined {
    const list = (row.data as Tree | undefined)?.stacks?.list;
    if (!Array.isArray(list)) {
      return undefined;
    }
    const apps: StackInventory["apps"] = [];
    const stacks: StackInventory["stacks"] = [];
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
          ...StackMachines.gaugesOf(svc),
          ...StackMachines.replicasOf(svc),
        });
      }
    }
    return { reportedAt: row.at, apps, stacks };
  }

  /**
   * A running service's figures. Absent on a stopped one, and from a Bay that
   * does not report them.
   */
  static gaugesOf(svc: Tree): {
    startedAt?: string;
    restarts?: number;
    memoryBytes?: number;
  } {
    return {
      ...(typeof svc.startedAt === "string"
        ? { startedAt: svc.startedAt }
        : {}),
      ...(typeof svc.restarts === "number" ? { restarts: svc.restarts } : {}),
      ...(typeof svc.memoryBytes === "number"
        ? { memoryBytes: svc.memoryBytes }
        : {}),
    };
  }

  /**
   * An app service's replicas as Bay reports them: a count, and each one
   * serving or not. A Bay from before replicas reports neither, or a bare
   * count where the list goes, and reads as none.
   */
  static replicasOf(svc: Tree): {
    replicaCount?: number;
    replicas?: Array<{ index: number; healthy: boolean; restarts: number }>;
  } {
    const count =
      typeof svc.replicaCount === "number" ? svc.replicaCount : undefined;
    const list = Array.isArray(svc.replicas)
      ? (svc.replicas as Tree[])
          .filter((r) => typeof r.index === "number")
          .map((r) => ({
            index: r.index as number,
            healthy: r.healthy === true,
            restarts: typeof r.restarts === "number" ? r.restarts : 0,
          }))
      : undefined;
    return {
      ...(count === undefined ? {} : { replicaCount: count }),
      ...(list ? { replicas: list } : {}),
    };
  }

  async enqueue(
    machine: Machine,
    input: { kind: HostCommandKind; payload: HostCommandPayload },
    requestedBy?: string,
    options: { beforeSend?: (command: MachineCommand) => Promise<void> } = {},
  ): Promise<MachineCommand> {
    return await this.queue.enqueue(machine, input, requestedBy, options);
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
