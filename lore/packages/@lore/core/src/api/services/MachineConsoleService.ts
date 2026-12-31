import { $inject, Alepha } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import {
  $repository,
  DatabaseProvider,
  type Page,
  type PageQuery,
  type PgQueryWhere,
} from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { MACHINE_CONFIG_SECRET_KEYS } from "../../machine/constants.ts";
import {
  isMemoryMax,
  machineConfigSchema,
} from "../../machine/schemas/machineConfigSchema.ts";
import { hostJobs } from "../entities/hostJobs.ts";
import {
  type MachineCommand,
  machineCommands,
} from "../entities/machineCommands.ts";
import { machineEvents } from "../entities/machineEvents.ts";
import { machineInventories } from "../entities/machineInventories.ts";
import { machineProjects } from "../entities/machineProjects.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { projects } from "../entities/projects.ts";
import { BayUpgrade } from "../schemas/BayUpgrade.ts";
import type { BorrowableMachine } from "../schemas/borrowableMachineSchema.ts";
import { HOST_SLUG_PATTERN } from "../schemas/hostSlugSchema.ts";
import type { MachineCommandListQuery } from "../schemas/machineCommandListQuerySchema.ts";
import type { MachineNewRuns } from "../schemas/machineNewRunsSchema.ts";
import type {
  MachineCommandResource,
  MachineDetail,
  MachineIngress,
  MachineIngressBody,
  MachineDoctorCheck,
  MachineResource,
  MachineSummary,
  MachineUpgradeAll,
} from "../schemas/machineResourceSchema.ts";
import { AccountService } from "./AccountService.ts";
import { AgentHostService } from "./AgentHostService.ts";
import { BayReleaseTarget } from "./BayReleaseTarget.ts";
import { HostJobs } from "./HostJobs.ts";
import { HostJobService, type MachineRunners } from "./HostJobService.ts";
import { MachineAutoUpgrade } from "./MachineAutoUpgrade.ts";
import { MachineCommandService } from "./MachineCommandService.ts";
import { MachineService } from "./MachineService.ts";
import { MachineUsageRegistry } from "./MachineUsageRegistry.ts";
import { ProjectMembershipService } from "./ProjectMembershipService.ts";
import { ProjectReaderPermissions } from "./ProjectReaderPermissions.ts";
import { ProjectSecurityService } from "./ProjectSecurityService.ts";

type Tree = Record<string, unknown>;

/**
 * What a member does with a project's machines (#Q4951): list them, enrol
 * one, rename, configure, upgrade, lend and delete. The page, the CLI and
 * the MCP tools all go through here, so they answer the same refusals.
 *
 * A machine is managed in its home project, by its ranks (`machine:*`); a
 * project it is lent to sees it and may deploy onto it, nothing more.
 */
export class MachineConsoleService {
  protected readonly alepha = $inject(Alepha);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly machines = $repository(machines);
  protected readonly loans = $repository(machineProjects);
  protected readonly projects = $repository(projects);
  protected readonly inventories = $repository(machineInventories);
  protected readonly events = $repository(machineEvents);
  protected readonly commandRows = $repository(machineCommands);
  protected readonly service = $inject(MachineService);
  protected readonly accounts = $inject(AccountService);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly ranks = $inject(RankService);
  protected readonly readerPermissions = $inject(ProjectReaderPermissions);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly target = $inject(BayReleaseTarget);
  protected readonly jobs = $repository(hostJobs);
  protected readonly usage = $inject(MachineUsageRegistry);
  protected readonly agentHosts = $inject(AgentHostService);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly memberships = $inject(ProjectMembershipService);

  /** What a machine's row holds of a deferred upgrade, cleared. */
  public static readonly NO_PENDING_UPGRADE = {
    pendingUpgradeVersion: null as never,
    pendingUpgradeBy: null as never,
    pendingUpgradeAt: null as never,
    pendingUpgradeAuto: null as never,
  };

  constructor() {
    // A job still queued or running on the machine holds it.
    this.usage.registerReferences(async (machineId, projectId) => {
      const open = await this.jobs.count({
        machineId: { eq: machineId },
        ...(projectId === undefined ? {} : { projectId: { eq: projectId } }),
        status: { inArray: ["queued", "running"] },
      });
      return open ? [`${open} job${open === 1 ? "" : "s"} in progress`] : [];
    });
  }

  /** Every machine the project holds or borrows, its own first, newest first. */
  async list(
    projectId: number,
    user: UserAccountToken,
  ): Promise<MachineResource[]> {
    const loans = await this.loans.findMany({
      where: { projectId: { eq: projectId } },
    });
    if (!loans.length) return [];
    const rows = await this.machines.findMany({
      where: { id: { inArray: loans.map((it) => it.machineId) } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    rows.sort(
      (a, b) =>
        Number(b.projectId === projectId) - Number(a.projectId === projectId),
    );
    const resources = await this.resources(rows, projectId, user);
    // A borrower reads only the projects it may read (#Q5272): the loans
    // of a machine are nobody else's business.
    // A borrowed machine's home counts too, read or not like any other.
    const readable = await this.readableProjects(
      [
        ...new Set([
          projectId,
          ...rows.map((it) => it.projectId),
          ...resources.flatMap((it) => it.projectIds),
        ]),
      ],
      user,
    );
    const summaries = await this.summaries(rows, readable);
    return resources.map((resource) => ({
      ...resource,
      projectIds: resource.projectIds.filter((id) => readable.has(id)),
      summary: summaries.get(resource.id)!,
    }));
  }

  /**
   * Machines owned by other projects where the caller holds `machine:lend`
   * (on top of `machine:lend` in `projectId`) and that are not yet attached
   * to `projectId` (#Q5656).
   */
  async listBorrowable(
    projectId: number,
    user: UserAccountToken,
  ): Promise<BorrowableMachine[]> {
    await this.projectSecurity.assertRankIn(
      projectId,
      "machine:lend",
      user,
      "the borrower",
    );
    const otherProjects = await this.memberships.listProjectsOf(
      user.id,
      (all) =>
        all.filter(
          (project) => !project.archivedAt && project.id !== projectId,
        ),
    );
    if (!otherProjects.length) return [];

    // One read of the memberships and one of the ranks, whatever the number
    // of projects (#Q6747).
    const held = await this.readerPermissions.of(user, otherProjects);
    const allowedHomes = new Map(
      otherProjects
        .filter((project) =>
          this.readerPermissions.grants(
            held.get(project.id) ?? [],
            "machine:lend",
          ),
        )
        .map((project) => [
          project.id,
          {
            id: project.id,
            slug: project.slug ?? String(project.id),
            title: project.title,
          },
        ]),
    );
    if (!allowedHomes.size) return [];

    const [candidates, existingLoans] = await Promise.all([
      this.machines.findMany({
        where: { projectId: { inArray: [...allowedHomes.keys()] } },
        orderBy: [{ column: "createdAt", direction: "desc" }],
      }),
      this.loans.findMany({
        where: { projectId: { eq: projectId } },
      }),
    ]);

    const attached = new Set(existingLoans.map((loan) => loan.machineId));
    const available = candidates.filter((machine) => !attached.has(machine.id));
    if (!available.length) return [];

    const inventories = await this.inventories.findMany({
      where: { machineId: { inArray: available.map((m) => m.id) } },
    });
    const inventoryByMachine = new Map(
      inventories.map((inv) => [
        inv.machineId,
        (inv.data ?? {}) as Record<string, unknown>,
      ]),
    );

    const items: BorrowableMachine[] = available.map((machine) => {
      const home = allowedHomes.get(machine.projectId)!;
      const data = inventoryByMachine.get(machine.id) ?? {};
      const hardware =
        typeof data.cpus === "number" || typeof data.memoryTotal === "number"
          ? {
              ...(typeof data.cpus === "number" ? { cpus: data.cpus } : {}),
              ...(typeof data.cpuModel === "string"
                ? { cpuModel: data.cpuModel }
                : {}),
              ...(typeof data.memoryTotal === "number"
                ? { memoryTotal: data.memoryTotal }
                : {}),
            }
          : undefined;
      return {
        id: machine.id,
        slug: machine.slug,
        ...(machine.label ? { label: machine.label } : {}),
        homeProjectId: home.id,
        homeProjectSlug: home.slug,
        homeProjectTitle: home.title,
        online: this.service.isOnline(machine),
        enrolled: Boolean(machine.secretHash),
        ...(machine.version ? { version: machine.version } : {}),
        ...(machine.platform ? { platform: machine.platform } : {}),
        ...(machine.arch ? { arch: machine.arch } : {}),
        modules: machine.modules ?? [],
        ...(hardware ? { hardware } : {}),
      };
    });

    items.sort((a, b) => {
      if (a.online !== b.online) return Number(b.online) - Number(a.online);
      const byProject = a.homeProjectTitle.localeCompare(b.homeProjectTitle);
      if (byProject !== 0) return byProject;
      return a.slug.localeCompare(b.slug);
    });
    return items;
  }

  /**
   * Of `projectIds`, those whose `project:read` the caller holds, in a fixed
   * number of queries (#Q6747).
   */
  protected async readableProjects(
    projectIds: number[],
    user: UserAccountToken,
  ): Promise<Set<number>> {
    // `inArray: []` throws rather than matching nothing.
    if (!projectIds.length) return new Set();
    const rows = await this.projects.findMany({
      where: { id: { inArray: projectIds } },
      columns: ["id", "organizationId"],
    });
    const held = await this.readerPermissions.of(user, rows);
    return new Set(
      rows
        .map((row) => row.id)
        .filter((id) =>
          this.readerPermissions.grants(held.get(id) ?? [], "project:read"),
        ),
    );
  }

  /**
   * Each listed machine's summary (#Q5272), in a fixed number of queries
   * whatever the list's length: the inventories (the current reading is on
   * each machine's row since #Q5310), the open and memory-killed jobs, and
   * the readable projects' loans, machines and default for the effective
   * default Agent host.
   */
  protected async summaries(
    rows: Machine[],
    readable: Set<number>,
  ): Promise<Map<string, MachineSummary>> {
    const ids = rows.map((it) => it.id);
    const projectIds = [...readable];
    const [inventories, open, killed, projectRows, projectLoans] =
      await Promise.all([
        this.inventories.findMany({ where: { machineId: { inArray: ids } } }),
        this.jobs.findMany({
          where: {
            machineId: { inArray: ids },
            status: { inArray: ["queued", "running"] },
          },
          columns: ["machineId", "status", "kind", "input"],
        }),
        this.jobs.findMany({
          where: { machineId: { inArray: ids }, killedBy: { eq: "memory" } },
          columns: ["machineId", "endedAt"],
          orderBy: [{ column: "endedAt", direction: "desc" }],
          limit: 500,
        }),
        projectIds.length
          ? this.projects.findMany({ where: { id: { inArray: projectIds } } })
          : Promise.resolve([]),
        projectIds.length
          ? this.loans.findMany({
              where: { projectId: { inArray: projectIds } },
            })
          : Promise.resolve([]),
      ]);
    const defaults = await this.effectiveDefaults(
      projectIds,
      projectRows,
      projectLoans,
    );
    const targets = await this.targetsOf(rows);
    const out = new Map<string, MachineSummary>();
    for (const machine of rows) {
      const data = (inventories.find((it) => it.machineId === machine.id)
        ?.data ?? {}) as Record<string, unknown>;
      const runners = data.runners as MachineRunners | undefined;
      const stat =
        machine.gauges && machine.gaugesAt
          ? { at: machine.gaugesAt, gauges: machine.gauges }
          : undefined;
      const modules = machine.modules ?? [];
      const version = MachineConsoleService.versionState(
        machine.version,
        targets.get(machine.upgradeChannel),
      );
      const doctor = data.doctor as
        | { checks?: MachineDoctorCheck[] }
        | undefined;
      const checks = Array.isArray(doctor?.checks) ? doctor.checks : [];
      const mine = open.filter((job) => job.machineId === machine.id);
      const count = (status: string, lane?: string) =>
        mine.filter(
          (job) =>
            job.status === status &&
            (lane === undefined || HostJobService.laneOf(job) === lane),
        ).length;
      // A lane set to 0 takes no job: 0 wide, so its write lane reads full.
      const width = (lane: "write" | "read" | "chat") =>
        Math.max(0, runners?.lanes?.[lane] ?? 1);
      const lastKill = killed.find((job) => job.machineId === machine.id);
      const cap = this.read((machine.config ?? {}) as Tree, [
        "runners",
        "memoryMax",
      ]);
      const memoryMax =
        typeof cap === "string" || typeof cap === "number"
          ? String(cap)
          : undefined;
      const users = new Set([
        machine.projectId,
        ...projectLoans
          .filter((loan) => loan.machineId === machine.id)
          .map((loan) => loan.projectId),
      ]);
      out.set(machine.id, {
        ...(typeof data.cpus === "number" ||
        typeof data.memoryTotal === "number"
          ? {
              hardware: {
                ...(typeof data.cpus === "number" ? { cpus: data.cpus } : {}),
                ...(typeof data.cpuModel === "string"
                  ? { cpuModel: data.cpuModel }
                  : {}),
                ...(typeof data.memoryTotal === "number"
                  ? { memoryTotal: data.memoryTotal }
                  : {}),
              },
            }
          : {}),
        load:
          modules.includes("metrics") && stat
            ? MachineConsoleService.loadOf(stat)
            : null,
        jobs:
          runners && typeof runners === "object" && !runners.error
            ? {
                width: {
                  write: width("write"),
                  read: width("read"),
                  chat: width("chat"),
                },
                running: {
                  write: count("running", "write"),
                  read: count("running", "read"),
                  chat: count("running", "chat"),
                },
                queued: count("queued"),
                ...(lastKill?.endedAt
                  ? { lastMemoryKillAt: lastKill.endedAt }
                  : {}),
                ...(memoryMax === undefined ? {} : { memoryMax }),
              }
            : null,
        health: {
          state: !doctor
            ? "unknown"
            : checks.some((it) => it.level === "fail")
              ? "fail"
              : checks.length
                ? "warn"
                : "healthy",
          checks,
        },
        lends: projectRows
          .filter((project) => users.has(project.id))
          .map((project) => ({
            id: project.id,
            slug: project.slug ?? String(project.id),
            title: project.title,
            ...(project.icon ? { icon: project.icon } : {}),
            home: project.id === machine.projectId,
            defaultAgentHost: defaults.get(project.id) === machine.id,
          })),
        ...(typeof data.hostname === "string"
          ? { hostname: data.hostname }
          : {}),
        agents: (Array.isArray(runners?.tools) ? runners.tools : [])
          .filter((tool) => tool.kind === "agent" && tool.found)
          .map((tool) => tool.name),
        ...(version ? { version } : {}),
      });
    }
    return out;
  }

  /**
   * Each project's effective default Agent host, as
   * `HostJobs.defaultAgentHost` decides it: the machine set by hand while
   * it is still one of its Agent hosts, else the oldest of them (created or
   * lent first). Computed for all of them at once from their loans.
   */
  protected async effectiveDefaults(
    projectIds: number[],
    projectRows: Array<{ id: number; defaultMachineId?: string | null }>,
    projectLoans: Array<{
      machineId: string;
      projectId: number;
      createdAt: string;
    }>,
  ): Promise<Map<number, string>> {
    const out = new Map<number, string>();
    if (!projectIds.length) return out;
    const candidates = await this.machines.findMany({
      where: {
        or: [
          { projectId: { inArray: projectIds } },
          ...(projectLoans.length
            ? [
                {
                  id: {
                    inArray: [
                      ...new Set(projectLoans.map((loan) => loan.machineId)),
                    ],
                  },
                },
              ]
            : []),
        ],
      },
    });
    if (!candidates.length) return out;
    const inventories = await this.inventories.findMany({
      where: { machineId: { inArray: candidates.map((it) => it.id) } },
    });
    const runsJobs = new Set(
      inventories
        .filter((row) => {
          const runners = row.data?.runners as MachineRunners | undefined;
          return runners && typeof runners === "object" && !runners.error;
        })
        .map((row) => row.machineId),
    );
    for (const projectId of projectIds) {
      const hosts = candidates
        .filter(
          (machine) =>
            runsJobs.has(machine.id) &&
            (machine.projectId === projectId ||
              projectLoans.some(
                (loan) =>
                  loan.projectId === projectId && loan.machineId === machine.id,
              )),
        )
        .map((machine) => ({
          id: machine.id,
          slug: machine.slug,
          addedAt:
            machine.projectId === projectId
              ? String(machine.createdAt)
              : String(
                  projectLoans.find(
                    (loan) =>
                      loan.projectId === projectId &&
                      loan.machineId === machine.id,
                  )!.createdAt,
                ),
        }))
        .sort((a, b) => a.slug.localeCompare(b.slug));
      const set = projectRows.find(
        (it) => it.id === projectId,
      )?.defaultMachineId;
      const chosen =
        hosts.find((host) => host.id === set) ??
        [...hosts].sort(
          (a, b) => Date.parse(a.addedAt) - Date.parse(b.addedAt),
        )[0];
      if (chosen) out.set(projectId, chosen.id);
    }
    return out;
  }

  /**
   * A stat as the Load column reads it: `cpu.percent` where reported, else
   * the 1-minute load per core as a percent (macOS reports no CPU percent).
   */
  public static loadOf(stat: {
    at: string;
    gauges: Record<string, number>;
  }): NonNullable<MachineSummary["load"]> {
    const g = stat.gauges;
    const num = (key: string) =>
      typeof g[key] === "number" && Number.isFinite(g[key])
        ? g[key]
        : undefined;
    const percent = num("cpu.percent");
    const load = num("load.1");
    const count = num("cpu.count");
    const cpu =
      percent !== undefined
        ? { cpu: percent, cpuFrom: "percent" as const }
        : load !== undefined && count
          ? { cpu: (load / count) * 100, cpuFrom: "load" as const }
          : {};
    const memory = num("memory.percent");
    const disk = num("disk.percent");
    return {
      at: stat.at,
      ...cpu,
      ...(memory !== undefined ? { memory } : {}),
      ...(disk !== undefined ? { disk } : {}),
    };
  }

  /**
   * A machine's Bay against the one this Lore installs: `custom` for a
   * pre-release or build suffix, else `behind` or `current`. A build of the
   * `latest` channel is one Lore sends (#Q6580), not a custom one.
   */
  public static versionState(
    version: string | undefined | null,
    target: string | undefined,
  ): MachineSummary["version"] {
    if (!version) return undefined;
    if (
      /^\d+\.\d+\.\d+[-+]/.test(version) &&
      BayUpgrade.latestNumber(version) === undefined
    ) {
      return "custom";
    }
    if (!target || !BayUpgrade.isVersion(version)) return undefined;
    const order = BayUpgrade.compare(target, version);
    if (order === undefined) return undefined;
    return order > 0 ? "behind" : "current";
  }

  /**
   * Every machine of the instance, paginated for the admin page (#Q5519).
   */
  async listAll(
    query: PageQuery & { search?: string } = {},
  ): Promise<Page<MachineResource>> {
    const where = this.machines.createQueryWhere();
    const search = query.search?.trim();
    if (search) {
      where.or = [
        { slug: { ilike: `%${search}%` } },
        { label: { ilike: `%${search}%` } },
      ];
    }
    const result = await this.machines.paginate(
      { ...query, sort: query.sort ?? "-createdAt" },
      { where },
      { count: true },
    );
    return {
      page: result.page,
      content: await this.resources(result.content, undefined, undefined),
    };
  }

  /** One machine of the project (home or borrowed), by id or slug. */
  async find(projectId: number, ref: string): Promise<Machine> {
    const loans = await this.loans.findMany({
      where: { projectId: { eq: projectId } },
    });
    const ids = loans.map((it) => it.machineId);
    const rows = ids.length
      ? await this.machines.findMany({ where: { id: { inArray: ids } } })
      : [];
    const found =
      rows.find((it) => it.id === ref) ??
      rows.find((it) => it.projectId === projectId && it.slug === ref) ??
      rows.find((it) => it.slug === ref);
    if (!found) throw new NotFoundError(`Machine "${ref}" not found`);
    return found;
  }

  /** One machine of the project, whose home it must be: what manage acts on. */
  async findHome(projectId: number, ref: string): Promise<Machine> {
    const machine = await this.find(projectId, ref);
    if (machine.projectId !== projectId) {
      throw new ForbiddenError(
        `Machine "${machine.slug}" belongs to another project, which manages it: this one only borrows it`,
      );
    }
    return machine;
  }

  async resource(
    machine: Machine,
    projectId: number | undefined,
    user: UserAccountToken | undefined,
  ): Promise<MachineResource> {
    const [one] = await this.resources([machine], projectId, user);
    if (projectId === undefined || !user) return one!;
    // As in the list (#Q5272): a reader of one machine sees only the
    // projects it may read among those the machine serves.
    const readable = await this.readableProjects(
      [...new Set([projectId, ...one!.projectIds])],
      user,
    );
    return {
      ...one!,
      projectIds: one!.projectIds.filter((id) => readable.has(id)),
    };
  }

  async detail(
    machine: Machine,
    projectId: number,
    user: UserAccountToken,
  ): Promise<MachineDetail> {
    const [resource, inventory, events, commands] = await Promise.all([
      this.resource(machine, projectId, user),
      this.inventories.findOne({ where: { machineId: { eq: machine.id } } }),
      this.events.findMany({
        where: { machineId: { eq: machine.id } },
        orderBy: [{ column: "at", direction: "desc" }],
        limit: 50,
      }),
      this.commandList(machine, 30),
    ]);
    return {
      ...resource,
      ...(machine.config ? { config: machine.config } : {}),
      configSecretKeys: await this.secretKeys(machine),
      ...(inventory
        ? { inventory: inventory.data, inventoryAt: inventory.at }
        : {}),
      // The current reading alone (#Q5310): the history is the Metrics tab's.
      stats:
        machine.gauges && machine.gaugesAt
          ? [{ at: machine.gaugesAt, gauges: machine.gauges }]
          : [],
      events: events.map((it) => ({
        at: it.at,
        kind: it.kind,
        ...(it.data ? { data: it.data } : {}),
      })),
      commands,
    };
  }

  async commandList(
    machine: Machine,
    limit = 50,
  ): Promise<MachineCommandResource[]> {
    const rows = await this.commandRows.findMany({
      where: { machineId: { eq: machine.id } },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit,
    });
    return rows.map((it) => this.commandResource(it));
  }

  /**
   * One page of a machine's commands, newest first, narrowed as the
   * Commands tab's filters ask (#Q5214), with how many match in all.
   */
  async commandPage(
    machine: Machine,
    query: MachineCommandListQuery,
  ): Promise<{ items: MachineCommandResource[]; total: number }> {
    const list = (value?: string) =>
      value
        ?.split(",")
        .map((it) => it.trim())
        .filter(Boolean) ?? [];
    const kinds = list(query.kind);
    const statuses = list(query.status);
    const search = query.search?.trim();
    const range = query.createdAt?.length === 2 ? query.createdAt : undefined;
    const where = {
      machineId: { eq: machine.id },
      ...(kinds.length ? { kind: { inArray: kinds } } : {}),
      ...(statuses.length ? { status: { inArray: statuses } } : {}),
      ...(range
        ? {
            createdAt: {
              gte: `${range[0]}T00:00:00.000Z`,
              lte: `${range[1]}T23:59:59.999Z`,
            },
          }
        : {}),
      ...(search ? { reason: { contains: search } } : {}),
    } as PgQueryWhere<typeof machineCommands.schema>;
    const [rows, total] = await Promise.all([
      this.commandRows.findMany({
        where,
        orderBy: [{ column: "createdAt", direction: "desc" }],
        limit: query.limit ?? 50,
        offset: query.offset ?? 0,
      }),
      this.commandRows.count(where),
    ]);
    return { items: rows.map((it) => this.commandResource(it)), total };
  }

  protected commandResource(it: MachineCommand): MachineCommandResource {
    return {
      id: it.id,
      kind: it.kind,
      status: it.status,
      createdAt: it.createdAt,
      ...(it.sentAt ? { sentAt: it.sentAt } : {}),
      ...(it.finishedAt ? { finishedAt: it.finishedAt } : {}),
      ...(it.reason ? { error: it.reason } : {}),
      // An ended command's `running` step is where it last was, not where it
      // is: one acked before #Q5214 kept it beside `done` or `failed`.
      ...(it.step &&
      !(
        it.step === "running" &&
        (it.status === "done" || it.status === "failed")
      )
        ? { step: it.step }
        : {}),
    };
  }

  /** Enrols a new machine in the project: its one-time token, shown once. */
  async create(
    projectId: number,
    input: { slug: string; label?: string },
    user: UserAccountToken,
  ) {
    const slug = this.normalizeSlug(input.slug);
    const taken = await this.machines.findOne({
      where: { projectId: { eq: projectId }, slug: { eq: slug } },
    });
    if (taken) {
      throw new ConflictError(
        `The project already has a machine called "${slug}"`,
      );
    }
    const { machine, enrolmentToken } = await this.service.create({
      projectId,
      slug,
      label: input.label?.trim() || undefined,
      createdBy: user.id,
    });
    return {
      machine: await this.resource(machine, projectId, user),
      enrolmentToken,
      enrolmentExpiresAt: machine.enrolmentExpiresAt!,
    };
  }

  /**
   * A new one-time token for a machine whose first one expired, or whose
   * disk was wiped: the bearer it held stops working at its next link.
   */
  async reenrol(machine: Machine, user: UserAccountToken, projectId: number) {
    const minted = await this.service.reenrol(machine);
    const updated = (await this.machines.findById(machine.id))!;
    return {
      machine: await this.resource(updated, projectId, user),
      enrolmentToken: minted.secret,
      enrolmentExpiresAt: minted.expiresAt,
    };
  }

  /**
   * Renames a machine, changes its label, or sets its disk and memory
   * thresholds (#Q5289): `null` clears a label or turns a threshold off.
   */
  async update(
    machine: Machine,
    input: {
      slug?: string;
      label?: string | null;
      alertDiskPercent?: number | null;
      alertMemoryPercent?: number | null;
    },
  ): Promise<Machine> {
    const patch: {
      slug?: string;
      label?: string | null;
      alertDiskPercent?: number | null;
      alertMemoryPercent?: number | null;
    } = {};
    if (input.slug !== undefined) {
      const slug = this.normalizeSlug(input.slug);
      if (slug !== machine.slug) {
        const taken = await this.machines.findOne({
          where: { projectId: { eq: machine.projectId }, slug: { eq: slug } },
        });
        if (taken) {
          throw new ConflictError(
            `The project already has a machine called "${slug}"`,
          );
        }
        patch.slug = slug;
      }
    }
    if (input.label !== undefined) patch.label = input.label?.trim() || null;
    const alerts = { ...machine.resourceAlerts };
    if (
      input.alertDiskPercent !== undefined &&
      input.alertDiskPercent !== (machine.alertDiskPercent ?? null)
    ) {
      patch.alertDiskPercent = input.alertDiskPercent;
      delete alerts.disk;
    }
    if (
      input.alertMemoryPercent !== undefined &&
      input.alertMemoryPercent !== (machine.alertMemoryPercent ?? null)
    ) {
      patch.alertMemoryPercent = input.alertMemoryPercent;
      delete alerts.memory;
    }
    if (!Object.keys(patch).length) return machine;
    // A moved or cleared threshold starts over: an alert raised against the
    // old line would hold back the next `machine.resource_high`.
    const raised = machine.resourceAlerts ?? {};
    if (Object.keys(alerts).length !== Object.keys(raised).length) {
      (patch as Record<string, unknown>).resourceAlerts = alerts;
    }
    // The new slug and the pins following it commit together: a renamed
    // machine with pins still naming the old slug fails every run of them.
    return this.database.transactional(async () => {
      const updated = await this.machines.updateById(
        machine.id,
        patch as never,
      );
      if (patch.slug) {
        // What names the machine by slug (a prompt's pin, a monitor's grace
        // window) follows the rename in every project that reaches it.
        for (const projectId of await this.projectsOf(machine)) {
          if (await this.reachesSlug(projectId, machine)) continue;
          await this.usage.renamePins(machine.slug, patch.slug, projectId);
        }
      }
      return updated;
    });
  }

  /**
   * Deletes a machine. Refused while an app instance, a stack or a job still
   * names it: those are moved or removed first, never orphaned.
   */
  async delete(machine: Machine): Promise<void> {
    const users = await this.service.usages(machine.id);
    if (users.length) {
      throw new ConflictError(
        `Machine "${machine.slug}" is still in use: ${users.join(", ")}. Move or remove those first`,
      );
    }
    const projectIds = await this.projectsOf(machine);
    await this.database.transactional(async () => {
      await this.machines.deleteById(machine.id);
      await this.releasePins(machine, projectIds);
      await this.projects.updateMany(
        { defaultCiMachineId: { eq: machine.id } },
        { defaultCiMachineId: null as never },
      );
    });
  }

  /**
   * Queues the upgrade of a machine's Bay to `version`, or to the one this
   * Lore installs (#Q4934, #Q5687). Every refusal is decided here, and decided
   * again by Bay.
   *
   * While a write-lane job runs on the machine (#Q5687), the upgrade is
   * recorded as **pending** instead of refused: Lore dispatches no new job to
   * that machine while pending, and sends the `upgrade` command once running
   * write jobs reach 0 (and the machine is online). Asking again while one is
   * pending replaces the target version without queueing two. Read and chat
   * jobs do not block, as today.
   */
  async upgrade(
    machine: Machine,
    version: string | undefined,
    by?: string,
  ): Promise<{
    command?: MachineCommand;
    version: string;
    pending: boolean;
  }> {
    if (!this.service.isOnline(machine)) {
      throw new BadRequestError(
        `Machine "${machine.slug}" is not connected right now, so its Bay cannot be upgraded: an upgrade waits for it to be back rather than running hours later`,
      );
    }
    const current = machine.version;
    if (!BayUpgrade.isRunning(current)) {
      throw new BadRequestError(
        current
          ? `Machine "${machine.slug}" runs a Bay with no release version (${current}), so Lore cannot tell an upgrade from a downgrade`
          : `Machine "${machine.slug}" has not said which Bay it runs yet`,
      );
    }
    const wanted = version ?? (await this.target.shown(machine.upgradeChannel));
    if (!wanted) {
      throw new BadRequestError(
        "This Lore was not built from a release, so it has no Bay version to install. Name one with a version",
      );
    }
    // A machine may run a pre-release (#Q5296); it is never sent one.
    const order = BayUpgrade.isVersion(wanted)
      ? BayUpgrade.compare(wanted, current)
      : undefined;
    if (order === undefined) {
      throw new BadRequestError(
        `"${wanted}" is not a version: an upgrade names a release as x.y.z`,
      );
    }
    if (
      order < 0 &&
      version === undefined &&
      BayUpgrade.latestNumber(current)
    ) {
      throw new BadRequestError(
        `Machine "${machine.slug}" runs Bay ${current}, and this Lore has nothing newer to install`,
      );
    }
    if (order < 0) {
      throw new ForbiddenError(
        `Machine "${machine.slug}" runs Bay ${current}, and Lore does not take a machine back to ${wanted}`,
      );
    }
    if (order === 0) {
      throw new BadRequestError(
        `Machine "${machine.slug}" already runs Bay ${current}`,
      );
    }
    const writing = await this.runningWriteJobsCount(machine.id);
    if (writing > 0) {
      const now = this.dateTime.nowISOString();
      await this.machines.updateById(machine.id, {
        pendingUpgradeVersion: wanted,
        pendingUpgradeBy: by ?? (null as never),
        pendingUpgradeAt: now,
        // An automatic one pending becomes theirs, with the button's rule.
        pendingUpgradeAuto: null as never,
      });
      // Re-check immediately after persisting pendingUpgradeVersion to close
      // the TOCTOU window where the last write job finished in between (#Q5729).
      const flushed = await this.flushPendingUpgrade(machine.id);
      if (flushed) {
        return { command: flushed, version: wanted, pending: false };
      }
      return { version: wanted, pending: true };
    }
    const created = await this.database.transactional(async () => {
      if (machine.pendingUpgradeVersion) {
        await this.machines.updateById(
          machine.id,
          MachineConsoleService.NO_PENDING_UPGRADE,
        );
      }
      return await this.commands.createPending(
        machine,
        {
          kind: "upgrade",
          payload: {
            app: "",
            environment: "",
            version: wanted,
            fromVersion: current,
          },
        },
        by,
      );
    });
    const command = await this.commands.deliver(machine, created);
    return { command, version: wanted, pending: false };
  }

  /**
   * Cancels a deferred pending upgrade on `machine` and immediately reopens
   * its job queue (#Q5687).
   */
  async cancelPendingUpgrade(
    machine: Machine,
  ): Promise<{ cancelled: boolean; version?: string }> {
    const previous = machine.pendingUpgradeVersion;
    if (!previous) {
      return { cancelled: false };
    }
    await this.machines.updateById(machine.id, {
      ...MachineConsoleService.NO_PENDING_UPGRADE,
      // An automatic one would be back at the next sweep: its day restarts.
      ...(machine.pendingUpgradeAuto
        ? { upgradeBehindSince: this.dateTime.nowISOString() }
        : {}),
    });
    await this.reopenQueue(machine.id);
    return { cancelled: true, version: previous };
  }

  /** Dispatches what a pending upgrade held, now that it is gone. */
  async reopenQueue(machineId: string): Promise<void> {
    await this.alepha.inject(HostJobService).resume(machineId);
    await this.alepha.events
      .emit("machine:inventory", { machineId })
      .catch(() => {});
  }

  /**
   * Sends the queued `upgrade` command once `machineId` is online and has 0
   * running write-lane jobs (#Q5687, #Q5729). Atomically claims the pending
   * upgrade and inserts the `upgrade` command row inside one DB transaction
   * so concurrent endings never enqueue two commands, no window opens for a
   * new write job to slip in, and a failed insert never resurrects a
   * concurrently cancelled upgrade.
   */
  async tryFlushPendingUpgrade(machineId: string): Promise<boolean> {
    return Boolean(await this.flushPendingUpgrade(machineId));
  }

  /**
   * A job of the machine ended: sends the upgrade somebody asked for that
   * waited for it, else the automatic one the machine is due (#Q6580).
   * Answers the machine's row when neither applies, for the caller to read it
   * once (#Q6703).
   */
  async jobEnded(machineId: string): Promise<Machine | undefined> {
    const machine = await this.machines.findById(machineId);
    if (
      machine &&
      !machine.pendingUpgradeVersion &&
      !machine.upgradeAuto &&
      !machine.upgradeBehindSince
    ) {
      return machine;
    }
    if (await this.tryFlushPendingUpgrade(machineId)) return undefined;
    await this.alepha.inject(MachineAutoUpgrade).tryConsider(machineId);
    return undefined;
  }

  protected async flushPendingUpgrade(
    machineId: string,
  ): Promise<MachineCommand | undefined> {
    const machine = await this.machines.findById(machineId);
    if (!machine?.pendingUpgradeVersion || machine.pendingUpgradeAuto) {
      return undefined;
    }
    if (!this.service.isOnline(machine)) return undefined;

    const targetVersion = machine.pendingUpgradeVersion;
    const requestedBy = machine.pendingUpgradeBy;
    const current = machine.version;

    // If the machine was already upgraded while offline/pending, clear and reopen.
    if (
      BayUpgrade.isRunning(current) &&
      (BayUpgrade.compare(targetVersion, current) ?? 1) <= 0
    ) {
      await this.machines.updateMany(
        {
          id: { eq: machine.id },
          pendingUpgradeVersion: { eq: targetVersion },
        },
        MachineConsoleService.NO_PENDING_UPGRADE,
      );
      await this.reopenQueue(machine.id);
      return undefined;
    }

    const created = await this.database.transactional(async () => {
      const writing = await this.runningWriteJobsCount(machine.id);
      if (writing > 0) return undefined;

      const claimed = await this.machines.updateMany(
        {
          id: { eq: machine.id },
          pendingUpgradeVersion: { eq: targetVersion },
        },
        MachineConsoleService.NO_PENDING_UPGRADE,
      );
      if (claimed.length === 0) {
        return undefined;
      }

      return await this.commands.createPending(
        machine,
        {
          kind: "upgrade",
          payload: {
            app: "",
            environment: "",
            version: targetVersion,
            ...(current ? { fromVersion: current } : {}),
          },
        },
        requestedBy,
      );
    });

    if (!created) return undefined;
    return await this.commands.deliver(machine, created);
  }

  protected async runningWriteJobsCount(machineId: string): Promise<number> {
    const running = await this.jobs.findMany({
      where: {
        machineId: { eq: machineId },
        status: { eq: "running" },
      },
    });
    return running.filter((job) => HostJobService.laneOf(job) === "write")
      .length;
  }

  /**
   * Queues a restart of the machine's Bay through its supervisor (#Q5284).
   * Refused offline, like an upgrade, and while one of its jobs runs: a
   * restart kills them. Bay decides again, and refuses where no supervisor
   * would start it again.
   */
  async restart(machine: Machine, by?: string) {
    if (!this.service.isOnline(machine)) {
      throw new BadRequestError(
        `Machine "${machine.slug}" is not connected right now, so its Bay cannot be restarted`,
      );
    }
    const running = await this.jobs.count({
      machineId: { eq: machine.id },
      status: { eq: "running" },
    });
    if (running > 0) {
      throw new ConflictError(
        `Machine "${machine.slug}" runs ${running} job(s): a restart would kill them. Try again once they end`,
      );
    }
    return await this.commands.enqueue(
      machine,
      { kind: "bay-restart", payload: { app: "", environment: "" } },
      by,
    );
  }

  /**
   * Queues running one app of the machine, or a stack's app service, at
   * `replicas` containers (#Q4984), as `bay apps scale` does. The app is
   * named as the machine's inventory lists it. Refused offline, like an
   * upgrade: a scale is a live change, not one to land hours later. Bay
   * decides the rest (a Compose service, an app whose SQLite it manages) and
   * its reason comes back on the command.
   */
  async scaleApp(
    machine: Machine,
    input: { app: string; environment: string; replicas: number },
    by?: string,
  ) {
    if (!this.service.isOnline(machine)) {
      throw new BadRequestError(
        `Machine "${machine.slug}" is not connected right now, so ${input.app}/${input.environment} cannot be scaled`,
      );
    }
    const inventory = await this.inventories.findOne({
      where: { machineId: { eq: machine.id } },
    });
    const list = (inventory?.data?.apps as Tree | undefined)?.list;
    const listed = Array.isArray(list)
      ? list.some(
          (it: Tree) => it?.name === input.app && it?.env === input.environment,
        )
      : false;
    if (!listed) {
      throw new NotFoundError(
        `Machine "${machine.slug}" runs no app ${input.app}/${input.environment}`,
      );
    }
    return this.commands.enqueue(
      machine,
      {
        kind: "scale",
        payload: {
          app: input.app,
          environment: input.environment,
          replicas: input.replicas,
        },
      },
      by,
    );
  }

  /**
   * The fleet button: every machine of the project's home that runs an older
   * Bay than this Lore installs, upgraded (or marked pending while write jobs
   * drain, #Q5687); the rest named with the reason. With `cancel: true`,
   * cancels every pending upgrade in the project and reopens their queues.
   */
  async upgradeAll(
    projectId: number,
    by?: string,
    options?: { cancel?: boolean },
  ): Promise<MachineUpgradeAll> {
    const rows = await this.machines.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "slug", direction: "asc" }],
    });
    if (options?.cancel) {
      const cancelled: Array<{ slug: string; version: string }> = [];
      for (const machine of rows) {
        const res = await this.cancelPendingUpgrade(machine);
        if (res.cancelled && res.version) {
          cancelled.push({ slug: machine.slug, version: res.version });
        }
      }
      return { queued: [], pending: [], cancelled, skipped: [] };
    }
    const out: MachineUpgradeAll = { queued: [], pending: [], skipped: [] };
    for (const machine of rows) {
      try {
        const result = await this.upgrade(machine, undefined, by);
        if (result.pending) {
          out.pending.push({ slug: machine.slug, version: result.version });
        } else {
          out.queued.push({ slug: machine.slug, version: result.version });
        }
      } catch (error) {
        out.skipped.push({
          slug: machine.slug,
          reason: (error as Error).message,
        });
      }
    }
    return out;
  }

  /** The configuration Lore holds, with the secrets it keeps carried over. */
  async configure(
    machine: Machine,
    config: Tree,
    base?: number,
  ): Promise<number> {
    const merged = structuredClone(config);
    // A secret left out of the new tree is kept, as `bay set` keeps it: the
    // page never holds one to send back.
    const current = await this.service.openSecrets(machine);
    for (const [key, value] of Object.entries(current)) {
      if (this.read(merged, key.split(":")) === undefined) {
        this.write(merged, key.split(":"), value);
      }
    }
    this.assertBayRuns(machine, merged, current);
    const revision = await this.service.setConfig(machine.id, merged, base);
    if (revision === undefined) {
      throw new ConflictError(
        `Machine "${machine.slug}" changed its configuration meanwhile: read it again`,
      );
    }
    return revision;
  }

  /**
   * Refuses a configuration Bay's own schema would refuse (#Q5299), so the
   * machine never sits on a config error for a value Lore stored. Only
   * checked, never stored parsed: its defaults stay Bay's to apply.
   *
   * A problem the copy Lore already holds has too is not this write's: a
   * copy stored before the check (a duration with no unit, say) would
   * otherwise refuse every later save of an unrelated key, the one that
   * repairs it included. Only what the write breaks is refused.
   */
  protected assertBayRuns(
    machine: Machine,
    next: Tree,
    secrets: Record<string, string>,
  ): void {
    const checked = machineConfigSchema.safeParse(next);
    if (checked.success) return;
    const held = structuredClone((machine.config ?? {}) as Tree);
    for (const [key, value] of Object.entries(secrets)) {
      if (this.read(held, key.split(":")) === undefined) {
        this.write(held, key.split(":"), value);
      }
    }
    const before = machineConfigSchema.safeParse(held);
    const known = new Set(
      before.success ? [] : before.error.issues.map((it) => it.path.join(":")),
    );
    const issue = checked.error.issues.find(
      (it) => !known.has(it.path.join(":")),
    );
    if (!issue) return;
    const where = issue.path.length ? `"${issue.path.join(":")}": ` : "";
    throw new BadRequestError(
      `The configuration is not one Bay runs: ${where}${issue.message}`,
    );
  }

  /**
   * Sets some keys of a machine's configuration and keeps every other
   * (#Q5283): a bulk edit of lanes or the memory cap across machines never
   * replaces what else each config holds. Keys are Bay's colon paths
   * (`runners:concurrency:write`); a `null` value removes the key, so Bay's
   * default applies. Applied on top of Lore's stored copy at its current
   * revision, refused with a conflict when `expectedRevision` is given and
   * stale. Keys the machine or Lore owns are refused, as is a parent of one.
   * The push to Bay is the whole patched copy, as {@link configure}'s.
   */
  async patchConfig(
    machine: Machine,
    set: Record<string, unknown>,
    expectedRevision?: number,
  ): Promise<number> {
    const keys = Object.keys(set);
    if (keys.length === 0) {
      throw new BadRequestError("Name at least one key to set");
    }
    const owned = [
      ...MachineService.HOST_LOCAL_KEYS,
      ...MachineService.LORE_OWNED_KEYS,
    ] as string[];
    for (const key of keys) {
      if (!MachineConsoleService.CONFIG_KEY.test(key)) {
        throw new BadRequestError(
          `"${key}" is not a configuration key: Bay's colon path, such as runners:concurrency:write`,
        );
      }
      const root = key.split(":")[0];
      // The key itself, a section holding one, or a key under one.
      const mine = owned.find(
        (it) =>
          it === key || it.startsWith(`${key}:`) || key.startsWith(`${it}:`),
      );
      if (root === "lore" || mine) {
        throw new BadRequestError(
          root === "lore"
            ? `"${key}" is in the machine's own lore section, never set from Lore`
            : `"${key}" ${mine === key ? "is" : `holds ${mine}, which is`} ${
                (MachineService.HOST_LOCAL_KEYS as readonly string[]).includes(
                  mine!,
                )
                  ? "the machine's own (bay set on the machine)"
                  : "Lore's own"
              }`,
        );
      }
    }
    // The values Bay checks, checked here too: a value it refuses would be
    // stored, reported done, and leave the machine on a config error.
    for (const [key, value] of Object.entries(set)) {
      if (value === null) continue;
      if (
        key === "runners:memoryMax" &&
        (typeof value !== "string" || !isMemoryMax(value))
      ) {
        throw new BadRequestError(
          `"${key}" takes off, a share of the host's memory (50%) or a size of 64M or more (16G, 512M)`,
        );
      }
      if (
        /^runners:concurrency:(write|read|chat)$/.test(key) &&
        !(Number.isInteger(value) && (value as number) >= 0)
      ) {
        throw new BadRequestError(`"${key}" takes a whole number, 0 or more`);
      }
    }
    const revision = machine.configRevision ?? 0;
    if (expectedRevision !== undefined && expectedRevision !== revision) {
      throw new ConflictError(
        `Machine "${machine.slug}" is at configuration revision ${revision}, not ${expectedRevision}: read it again`,
      );
    }
    const config = structuredClone((machine.config ?? {}) as Tree);
    for (const [key, value] of Object.entries(set)) {
      const path = key.split(":");
      if (value === null) this.remove(config, path);
      else this.write(config, path, value);
    }
    return this.configure(machine, config, revision);
  }

  /**
   * A colon path of plain words: `runners:memoryMax`. A segment naming an
   * object's prototype is never one, or a patch would write into every
   * object of the server.
   */
  protected static readonly CONFIG_KEY =
    /^(?!(?:.*:)?(?:__proto__|prototype|constructor)(?::|$))[A-Za-z0-9_-]+(:[A-Za-z0-9_-]+)*$/;

  ingress(machine: Machine, reported?: Tree): MachineIngress {
    const config = (machine.config ?? {}) as Tree;
    const ingress = (this.read(config, ["apps", "ingress"]) ?? {}) as Tree;
    const cloudflare = (ingress.cloudflare ?? {}) as Tree;
    const caddy = (ingress.caddy ?? {}) as Tree;
    const mode = (ingress.mode as MachineIngress["mode"]) ?? "none";
    return {
      mode,
      ...(typeof cloudflare.accountId === "string"
        ? { accountId: cloudflare.accountId }
        : {}),
      ...(typeof cloudflare.replicas === "number"
        ? { replicas: cloudflare.replicas }
        : {}),
      ...(typeof caddy.acmeEmail === "string"
        ? { acmeEmail: caddy.acmeEmail }
        : {}),
      ...(typeof caddy.httpPort === "number"
        ? { httpPort: caddy.httpPort }
        : {}),
      ...(typeof caddy.httpsPort === "number"
        ? { httpsPort: caddy.httpsPort }
        : {}),
      tunnelTokenSet: false,
      ...(reported ? { reported } : {}),
    };
  }

  async readIngress(machine: Machine): Promise<MachineIngress> {
    const inventory = await this.inventories.findOne({
      where: { machineId: { eq: machine.id } },
    });
    const reported = inventory?.data?.ingress as Tree | undefined;
    const secrets = await this.service.openSecrets(machine);
    const ingress = this.ingress(machine, reported);
    const account = ingress.accountId
      ? await this.accounts.get(ingress.accountId).catch(() => undefined)
      : undefined;
    return {
      ...ingress,
      ...(account ? { accountName: account.name } : {}),
      tunnelTokenSet: Boolean(secrets["apps:ingress:cloudflare:tunnelToken"]),
    };
  }

  /** Sets the machine's ingress, the rest of its configuration untouched. */
  async setIngress(
    machine: Machine,
    input: MachineIngressBody,
  ): Promise<MachineIngress> {
    let body = input;
    // Neither an Account nor a token: the account the machine holds writes
    // its tunnel again (its routes follow the apps' domains), a token it
    // holds alone is kept, and with neither the project's default account
    // for `ingress` (the oldest serving one when none is set by hand)
    // creates the tunnel (#Q5117).
    if (body.mode === "cloudflare" && !body.accountId && !body.tunnelToken) {
      const heldAccount = this.ingress(machine).accountId;
      const held = await this.service.openSecrets(machine);
      if (heldAccount) {
        body = { ...body, accountId: heldAccount };
      } else if (!held["apps:ingress:cloudflare:tunnelToken"]) {
        const account = await this.accounts.defaultFor(
          machine.projectId,
          "ingress",
        );
        if (!account) {
          throw new BadRequestError(
            "A cloudflare ingress needs an Account or a tunnel token, and no account serves ingress in this project: add one in Settings > Accounts",
          );
        }
        body = { ...body, accountId: account.id };
      }
    }
    if (body.mode === "caddy" && !body.acmeEmail) {
      const current = this.ingress(machine);
      if (!current.acmeEmail) {
        throw new BadRequestError(
          "A caddy ingress needs an ACME email, for the certificates it asks for",
        );
      }
    }
    const config = structuredClone((machine.config ?? {}) as Tree);
    const set = (path: string[], value: unknown) => {
      if (value !== undefined) this.write(config, path, value);
    };
    set(["apps", "ingress", "mode"], body.mode);
    set(["apps", "ingress", "cloudflare", "accountId"], body.accountId);
    set(["apps", "ingress", "cloudflare", "tunnelToken"], body.tunnelToken);
    set(["apps", "ingress", "cloudflare", "replicas"], body.replicas);
    set(["apps", "ingress", "caddy", "acmeEmail"], body.acmeEmail);
    set(["apps", "ingress", "caddy", "httpPort"], body.httpPort);
    set(["apps", "ingress", "caddy", "httpsPort"], body.httpsPort);
    // Checked before a tunnel is made (#Q5299): a configuration refused
    // after it would leave a tunnel nobody holds the token of.
    const held = await this.service.openSecrets(machine);
    const preview = structuredClone(config);
    for (const [key, value] of Object.entries(held)) {
      if (this.read(preview, key.split(":")) === undefined) {
        this.write(preview, key.split(":"), value);
      }
    }
    this.assertBayRuns(machine, preview, held);
    // An Account and no token: Lore creates the tunnel (or finds the one it
    // made before) and hands the machine its token, never the API token.
    if (body.mode === "cloudflare" && body.accountId && !body.tunnelToken) {
      const tunnel = await this.usage.provisionIngress(machine, body.accountId);
      set(["apps", "ingress", "cloudflare", "tunnelId"], tunnel.tunnelId);
      set(["apps", "ingress", "cloudflare", "tunnelToken"], tunnel.tunnelToken);
    }
    await this.configure(machine, config);
    return this.readIngress((await this.machines.findById(machine.id))!);
  }

  /**
   * Makes a machine the project holds or borrows its default (#Q5266): the
   * one a run that names no machine takes (`projects.defaultMachineId`).
   * Refused for a machine that runs no jobs, whose inventory reports no
   * runners part: no run could take it.
   */
  async setDefault(projectId: number, ref: string): Promise<Machine> {
    const machine = await this.find(projectId, ref);
    const runners = await this.agentHosts.list(projectId);
    if (!runners.some((it) => it.id === machine.id)) {
      throw new BadRequestError(
        `Machine "${machine.slug}" runs no jobs: its Bay reports no working runners module (turn it on with bay set runners:enabled true, or run bay doctor on the machine for its error), so it cannot be the project's default`,
      );
    }
    await this.database.transactional(async () => {
      // What a default means since #E274: this machine Auto, the project's
      // other Auto ones Spare. `defaultMachineId` is still written for the
      // readers that have not moved to New runs yet.
      await this.ensureLoan(machine, projectId);
      await this.loans.updateMany(
        {
          projectId: { eq: projectId },
          machineId: { ne: machine.id },
          newRuns: { eq: "auto" },
        },
        { newRuns: "spare" },
      );
      await this.loans.updateMany(
        { projectId: { eq: projectId }, machineId: { eq: machine.id } },
        { newRuns: "auto" },
      );
      await this.projects.updateById(projectId, {
        defaultMachineId: machine.id,
      });
    });
    await this.alepha.inject(HostJobService).offerQuietly([projectId]);
    return machine;
  }

  /**
   * Sets how much of the project's unnamed work a machine it holds or
   * borrows takes there (#E274): `auto`, `spare` or `named`. Unlike
   * `setDefault`, a machine that runs no jobs yet is accepted: the value
   * waits for it.
   */
  async setNewRuns(
    projectId: number,
    ref: string,
    value: MachineNewRuns,
  ): Promise<Machine> {
    const machine = await this.find(projectId, ref);
    await this.ensureLoan(machine, projectId);
    await this.loans.updateMany(
      { projectId: { eq: projectId }, machineId: { eq: machine.id } },
      { newRuns: value },
    );
    // It may take a waiting job now, or leave one to another (#E274).
    await this.alepha.inject(HostJobService).offerQuietly([projectId]);
    return machine;
  }

  /**
   * The machine's row in the project, created for a home machine that has
   * none: every machine has a New runs value in each of its projects.
   */
  protected async ensureLoan(machine: Machine, projectId: number) {
    if (machine.projectId !== projectId) return;
    const known = await this.loans.findOne({
      where: { machineId: { eq: machine.id }, projectId: { eq: projectId } },
    });
    if (!known) await this.loans.create({ machineId: machine.id, projectId });
  }

  /**
   * Returns the project's preferred CI machine id, or null (#E231, #Q5507).
   */
  async getDefaultCi(projectId: number): Promise<string | null> {
    const project = await this.projects.findById(projectId);
    return project?.defaultCiMachineId ?? null;
  }

  /**
   * Sets or clears `projects.defaultCiMachineId` (#E231, #Q5507), by the
   * machine's id or its slug. Refuses a machine that is not attached to the
   * project or runs no jobs.
   */
  async setDefaultCi(
    projectId: number,
    ref: string | null,
  ): Promise<string | null> {
    if (!ref) {
      await this.projects.updateById(projectId, {
        defaultCiMachineId: null as never,
      });
      return null;
    }
    const machine = await this.find(projectId, ref);
    const runners = await this.agentHosts.list(projectId);
    if (!runners.some((it) => it.id === machine.id)) {
      throw new BadRequestError(
        `Machine "${machine.slug}" runs no jobs and cannot be set as the CI default machine`,
      );
    }
    await this.projects.updateById(projectId, {
      defaultCiMachineId: machine.id,
    });
    return machine.id;
  }

  /** Lends a machine to another project: `machine:lend` in both. */
  async lend(
    machine: Machine,
    projectId: number,
    user: UserAccountToken,
  ): Promise<void> {
    await this.projectSecurity.assertRankIn(
      projectId,
      "machine:lend",
      user,
      "the borrower",
    );
    const known = await this.loans.findOne({
      where: { machineId: { eq: machine.id }, projectId: { eq: projectId } },
    });
    if (known) return;
    await this.loans.create({
      machineId: machine.id,
      projectId,
      createdBy: user.id,
    });
    // Lent, it starts on Auto there and may take a waiting job (#E274).
    await this.alepha.inject(HostJobService).offerQuietly([projectId]);
  }

  /**
   * Takes a loan back (from the home project or by the borrower detaching
   * itself); the home's own row stays. Refused while the borrower's apps,
   * stacks or jobs still name the machine.
   */
  async unlend(machine: Machine, projectId: number): Promise<void> {
    if (projectId === machine.projectId) {
      throw new BadRequestError(
        `Project ${projectId} is the home of machine "${machine.slug}": its loan is not taken back`,
      );
    }
    const users = await this.usage.references(machine.id, projectId);
    if (users.length) {
      throw new ConflictError(
        `Machine "${machine.slug}" is still in use by that project: ${users.join(", ")}. Move or remove those first`,
      );
    }
    await this.database.transactional(async () => {
      await this.loans.deleteMany({
        machineId: { eq: machine.id },
        projectId: { eq: projectId },
      });
      await this.releasePins(machine, [projectId]);
      await this.projects.updateMany(
        { id: { eq: projectId }, defaultMachineId: { eq: machine.id } },
        { defaultMachineId: null as never },
      );
      await this.projects.updateMany(
        { id: { eq: projectId }, defaultCiMachineId: { eq: machine.id } },
        { defaultCiMachineId: null as never },
      );
    });
  }

  /** The projects that can name this machine: its home and its borrowers. */
  protected async projectsOf(machine: Machine): Promise<number[]> {
    const loans = await this.loans.findMany({
      where: { machineId: { eq: machine.id } },
    });
    return [
      ...new Set([machine.projectId, ...loans.map((it) => it.projectId)]),
    ];
  }

  /**
   * Whether the project reaches another machine under this one's slug: a pin
   * by the slug then still means that one.
   */
  protected async reachesSlug(
    projectId: number,
    machine: Machine,
  ): Promise<boolean> {
    const loans = await this.loans.findMany({
      where: { projectId: { eq: projectId } },
    });
    const others = loans
      .map((it) => it.machineId)
      .filter((id) => id !== machine.id);
    if (!others.length) return false;
    const same = await this.machines.count({
      id: { inArray: others },
      slug: { eq: machine.slug },
    });
    return same > 0;
  }

  protected async releasePins(
    machine: Machine,
    projectIds: number[],
  ): Promise<void> {
    for (const projectId of projectIds) {
      const values = (await this.reachesSlug(projectId, machine))
        ? [machine.id]
        : [machine.id, machine.slug];
      await this.usage.releasePins(values, projectId);
    }
  }

  normalizeSlug(input: string): string {
    const slug = input.trim().toLowerCase();
    if (!HOST_SLUG_PATTERN.test(slug) || slug.length > 64) {
      throw new BadRequestError(
        `"${input}" is not a machine name: lowercase letters, digits and inner hyphens, up to 64`,
      );
    }
    return slug;
  }

  // ------------------------------------------------------------- internals

  /** The version each channel among `rows` is upgraded to. */
  protected async targetsOf(
    rows: Machine[],
  ): Promise<Map<Machine["upgradeChannel"], string | undefined>> {
    const out = new Map<Machine["upgradeChannel"], string | undefined>();
    for (const channel of new Set(rows.map((it) => it.upgradeChannel))) {
      out.set(channel, await this.target.shown(channel));
    }
    return out;
  }

  protected async resources(
    rows: Machine[],
    projectId: number | undefined,
    user: UserAccountToken | undefined,
  ): Promise<MachineResource[]> {
    if (!rows.length) return [];
    const ids = rows.map((it) => it.id);
    const [loans, homes] = await Promise.all([
      this.loans.findMany({ where: { machineId: { inArray: ids } } }),
      this.projects.findMany({
        where: {
          id: { inArray: [...new Set(rows.map((it) => it.projectId))] },
        },
      }),
    ]);
    const targets = await this.targetsOf(rows);
    // The machine a run naming none takes (#Q5266): the one set by hand
    // while it still runs jobs, else the oldest that does, as runs pick it.
    const project =
      projectId === undefined
        ? undefined
        : await this.projects.findById(projectId);
    const defaultId =
      projectId === undefined
        ? undefined
        : (
            await this.hostJobs.defaultAgentHost(
              projectId,
              project?.defaultMachineId,
            )
          )?.id;
    const perms = new Map<
      number,
      { update: boolean; delete: boolean; lend: boolean }
    >();
    for (const home of new Set(rows.map((it) => it.projectId))) {
      // Only compute home permissions for machines that belong to the current
      // project context (or admin view when projectId is undefined, #Q5526).
      if (projectId !== undefined && home !== projectId) {
        continue;
      }
      if (!user) {
        perms.set(home, { update: true, delete: true, lend: true });
        continue;
      }
      const org = await this.projectSecurity.organizationIdOf(home);
      perms.set(home, {
        update: await this.ranks.can(org, "machine:update", user),
        delete: await this.ranks.can(org, "machine:delete", user),
        lend: await this.ranks.can(org, "machine:lend", user),
      });
    }
    // Its New runs value in the project listed (#E274); a home machine
    // with no row of its own reads the column's default.
    const newRunsOf = (machine: Machine): MachineNewRuns | undefined =>
      projectId === undefined
        ? undefined
        : (loans.find(
            (it) => it.machineId === machine.id && it.projectId === projectId,
          )?.newRuns ?? (machine.projectId === projectId ? "auto" : undefined));
    return rows.map((machine) => {
      const target = targets.get(machine.upgradeChannel);
      const home = projectId === undefined || machine.projectId === projectId;
      const ingress = this.ingress(machine);
      const online = this.service.isOnline(machine);
      const order =
        target && BayUpgrade.isRunning(machine.version)
          ? BayUpgrade.compare(target, machine.version)
          : undefined;
      return {
        id: machine.id,
        slug: machine.slug,
        ...(machine.label ? { label: machine.label } : {}),
        createdAt: machine.createdAt,
        homeProjectId: machine.projectId,
        ...(homes.find((it) => it.id === machine.projectId)?.slug
          ? {
              homeProjectSlug: homes.find((it) => it.id === machine.projectId)!
                .slug!,
            }
          : {}),
        home,
        projectIds: loans
          .filter((it) => it.machineId === machine.id)
          .map((it) => it.projectId),
        online,
        enrolled: Boolean(machine.secretHash),
        ...(machine.enrolmentExpiresAt
          ? { enrolmentExpiresAt: machine.enrolmentExpiresAt }
          : {}),
        ...(machine.lastSeenAt ? { lastSeenAt: machine.lastSeenAt } : {}),
        ...(!online && machine.connectedAt
          ? { offlineSince: this.service.offlineSince(machine) }
          : {}),
        ...(machine.publicIp ? { publicIp: machine.publicIp } : {}),
        ...(machine.version ? { version: machine.version } : {}),
        ...(machine.platform ? { platform: machine.platform } : {}),
        ...(machine.arch ? { arch: machine.arch } : {}),
        modules: machine.modules ?? [],
        ...(newRunsOf(machine) ? { newRuns: newRunsOf(machine) } : {}),
        ...(defaultId === machine.id ? { default: true } : {}),
        ...(project?.defaultCiMachineId === machine.id
          ? { defaultCi: true }
          : {}),
        ...(machine.config ? { ingress: ingress.mode } : {}),
        ...(ingress.accountId ? { ingressAccountId: ingress.accountId } : {}),
        ...(target ? { targetVersion: target } : {}),
        upgradable: online && order !== undefined && order > 0,
        ...(machine.pendingUpgradeVersion
          ? { pendingUpgradeVersion: machine.pendingUpgradeVersion }
          : {}),
        ...(machine.pendingUpgradeAt
          ? { pendingUpgradeAt: machine.pendingUpgradeAt }
          : {}),
        ...(machine.pendingUpgradeAuto ? { pendingUpgradeAuto: true } : {}),
        ...(machine.upgradeAuto != null
          ? { upgradeAuto: machine.upgradeAuto }
          : {}),
        ...(machine.upgradeChannel
          ? { upgradeChannel: machine.upgradeChannel }
          : {}),
        ...(machine.upgradeSkipped
          ? { upgradeSkipped: machine.upgradeSkipped }
          : {}),
        ...(machine.configRevision !== undefined
          ? { configRevision: machine.configRevision }
          : {}),
        ...(machine.configAckRevision !== undefined
          ? { configAckRevision: machine.configAckRevision }
          : {}),
        ...(machine.configError ? { configError: machine.configError } : {}),
        ...(machine.alertDiskPercent != null
          ? { alertDiskPercent: machine.alertDiskPercent }
          : {}),
        ...(machine.alertMemoryPercent != null
          ? { alertMemoryPercent: machine.alertMemoryPercent }
          : {}),
        can: home
          ? (perms.get(machine.projectId) ?? {
              update: false,
              delete: false,
              lend: false,
            })
          : {
              update: false,
              delete: false,
              lend: false,
            },
      };
    });
  }

  protected async secretKeys(machine: Machine): Promise<string[]> {
    const secrets = await this.service.openSecrets(machine);
    return MACHINE_CONFIG_SECRET_KEYS.filter((key) => key in secrets);
  }

  protected read(tree: Tree, path: string[]): unknown {
    let node: unknown = tree;
    for (const key of path) {
      if (!node || typeof node !== "object") return undefined;
      node = (node as Tree)[key];
    }
    return node;
  }

  protected remove(tree: Tree, path: string[]): void {
    const parent = this.read(tree, path.slice(0, -1));
    if (parent && typeof parent === "object") {
      delete (parent as Tree)[path[path.length - 1]!];
    }
  }

  protected write(tree: Tree, path: string[], value: unknown): void {
    let node = tree;
    for (const key of path.slice(0, -1)) {
      if (!node[key] || typeof node[key] !== "object") node[key] = {};
      node = node[key] as Tree;
    }
    node[path[path.length - 1]!] = value;
  }
}
