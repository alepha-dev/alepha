import { $inject } from "alepha";
import { RankService } from "alepha/api/organizations";
import { $repository, type PgQueryWhere } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "alepha/server";

import { MACHINE_CONFIG_SECRET_KEYS } from "../../machine/constants.ts";
import { hostJobs } from "../entities/hostJobs.ts";
import {
  type MachineCommand,
  machineCommands,
} from "../entities/machineCommands.ts";
import { machineEvents } from "../entities/machineEvents.ts";
import { machineInventories } from "../entities/machineInventories.ts";
import { machineProjects } from "../entities/machineProjects.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { machineStats } from "../entities/machineStats.ts";
import { projects } from "../entities/projects.ts";
import { BayUpgrade } from "../schemas/BayUpgrade.ts";
import { HOST_SLUG_PATTERN } from "../schemas/hostSlugSchema.ts";
import type { MachineCommandListQuery } from "../schemas/machineCommandListQuerySchema.ts";
import type {
  MachineCommandResource,
  MachineDetail,
  MachineIngress,
  MachineIngressBody,
  MachineResource,
  MachineUpgradeAll,
} from "../schemas/machineResourceSchema.ts";
import { AccountService } from "./AccountService.ts";
import { AgentHostService } from "./AgentHostService.ts";
import { BayReleaseTarget } from "./BayReleaseTarget.ts";
import { HostJobs } from "./HostJobs.ts";
import { MachineCommandService } from "./MachineCommandService.ts";
import { MachineService } from "./MachineService.ts";
import { MachineUsageRegistry } from "./MachineUsageRegistry.ts";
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
  protected readonly machines = $repository(machines);
  protected readonly loans = $repository(machineProjects);
  protected readonly projects = $repository(projects);
  protected readonly inventories = $repository(machineInventories);
  protected readonly stats = $repository(machineStats);
  protected readonly events = $repository(machineEvents);
  protected readonly commandRows = $repository(machineCommands);
  protected readonly service = $inject(MachineService);
  protected readonly accounts = $inject(AccountService);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly ranks = $inject(RankService);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly target = $inject(BayReleaseTarget);
  protected readonly jobs = $repository(hostJobs);
  protected readonly usage = $inject(MachineUsageRegistry);
  protected readonly agentHosts = $inject(AgentHostService);
  protected readonly hostJobs = $inject(HostJobs);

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
    return this.resources(rows, projectId, user);
  }

  /** Every machine of the instance, for the admin page. */
  async listAll(): Promise<MachineResource[]> {
    const rows = await this.machines.findMany({
      orderBy: [{ column: "createdAt", direction: "desc" }],
    });
    return this.resources(rows, undefined, undefined);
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
    return one!;
  }

  async detail(
    machine: Machine,
    projectId: number,
    user: UserAccountToken,
  ): Promise<MachineDetail> {
    const [resource, inventory, stats, events, commands] = await Promise.all([
      this.resource(machine, projectId, user),
      this.inventories.findOne({ where: { machineId: { eq: machine.id } } }),
      this.stats.findMany({
        where: { machineId: { eq: machine.id } },
        orderBy: [{ column: "at", direction: "desc" }],
        limit: 120,
      }),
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
      stats: stats.toReversed().map((it) => ({ at: it.at, gauges: it.gauges })),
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

  async rename(
    machine: Machine,
    input: { slug?: string; label?: string | null },
  ): Promise<Machine> {
    const patch: { slug?: string; label?: string | null } = {};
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
    if (!Object.keys(patch).length) return machine;
    const updated = await this.machines.updateById(machine.id, patch as never);
    if (patch.slug) {
      // What names the machine by slug (a prompt's pin, a monitor's grace
      // window) follows the rename in every project that reaches it.
      for (const projectId of await this.projectsOf(machine)) {
        if (await this.reachesSlug(projectId, machine)) continue;
        await this.usage.renamePins(machine.slug, patch.slug, projectId);
      }
    }
    return updated;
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
    await this.machines.deleteById(machine.id);
    await this.releasePins(machine, projectIds);
  }

  /**
   * Queues the upgrade of a machine's Bay to `version`, or to the one this
   * Lore installs (#Q4934: offered on every connected machine). Every
   * refusal is decided here, and decided again by Bay.
   */
  async upgrade(machine: Machine, version: string | undefined, by?: string) {
    if (!this.service.isOnline(machine)) {
      throw new BadRequestError(
        `Machine "${machine.slug}" is not connected right now, so its Bay cannot be upgraded: an upgrade waits for it to be back rather than running hours later`,
      );
    }
    const current = machine.version;
    if (!BayUpgrade.isVersion(current)) {
      throw new BadRequestError(
        current
          ? `Machine "${machine.slug}" runs a Bay with no release version (${current}), so Lore cannot tell an upgrade from a downgrade`
          : `Machine "${machine.slug}" has not said which Bay it runs yet`,
      );
    }
    const wanted = version ?? this.target.version();
    if (!wanted) {
      throw new BadRequestError(
        "This Lore was not built from a release, so it has no Bay version to install. Name one with a version",
      );
    }
    const order = BayUpgrade.compare(wanted, current);
    if (order === undefined) {
      throw new BadRequestError(
        `"${wanted}" is not a version: an upgrade names a release as x.y.z`,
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
    const command = await this.commands.enqueue(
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
    return { command, version: wanted };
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
   * Bay than this Lore installs, upgraded; the rest named with the reason.
   */
  async upgradeAll(projectId: number, by?: string): Promise<MachineUpgradeAll> {
    const rows = await this.machines.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "slug", direction: "asc" }],
    });
    const out: MachineUpgradeAll = { queued: [], skipped: [] };
    for (const machine of rows) {
      try {
        const { version } = await this.upgrade(machine, undefined, by);
        out.queued.push({ slug: machine.slug, version });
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
  async configure(machine: Machine, config: Tree): Promise<number> {
    const merged = structuredClone(config);
    // A secret left out of the new tree is kept, as `bay set` keeps it: the
    // page never holds one to send back.
    const current = await this.service.openSecrets(machine);
    for (const [key, value] of Object.entries(current)) {
      if (this.read(merged, key.split(":")) === undefined) {
        this.write(merged, key.split(":"), value);
      }
    }
    return this.service.setConfig(machine.id, merged);
  }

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
    // An Account and no token: Lore creates the tunnel (or finds the one it
    // made before) and hands the machine its token, never the API token.
    if (body.mode === "cloudflare" && body.accountId && !body.tunnelToken) {
      const tunnel = await this.usage.provisionIngress(machine, body.accountId);
      set(["apps", "ingress", "cloudflare", "tunnelId"], tunnel.tunnelId);
      set(["apps", "ingress", "cloudflare", "tunnelToken"], tunnel.tunnelToken);
    }
    set(["apps", "ingress", "mode"], body.mode);
    set(["apps", "ingress", "cloudflare", "accountId"], body.accountId);
    set(["apps", "ingress", "cloudflare", "tunnelToken"], body.tunnelToken);
    set(["apps", "ingress", "cloudflare", "replicas"], body.replicas);
    set(["apps", "ingress", "caddy", "acmeEmail"], body.acmeEmail);
    set(["apps", "ingress", "caddy", "httpPort"], body.httpPort);
    set(["apps", "ingress", "caddy", "httpsPort"], body.httpsPort);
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
    await this.projects.updateById(projectId, { defaultMachineId: machine.id });
    return machine;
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
  }

  /**
   * Takes a loan back; the home's own row stays. Refused while the borrower's
   * apps, stacks or jobs still name the machine.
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
    await this.loans.deleteMany({
      machineId: { eq: machine.id },
      projectId: { eq: projectId },
    });
    await this.releasePins(machine, [projectId]);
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
    const target = this.target.version();
    // The machine a run naming none takes (#Q5266): the one set by hand
    // while it still runs jobs, else the oldest that does, as runs pick it.
    const defaultId =
      projectId === undefined
        ? undefined
        : (
            await this.hostJobs.defaultAgentHost(
              projectId,
              (await this.projects.findById(projectId))?.defaultMachineId,
            )
          )?.id;
    const perms = new Map<
      number,
      { update: boolean; delete: boolean; lend: boolean }
    >();
    for (const home of new Set(rows.map((it) => it.projectId))) {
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
    return rows.map((machine) => {
      const ingress = this.ingress(machine);
      const online = this.service.isOnline(machine);
      const order =
        target && BayUpgrade.isVersion(machine.version)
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
        home: projectId === undefined || machine.projectId === projectId,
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
        ...(defaultId === machine.id ? { default: true } : {}),
        ...(machine.config ? { ingress: ingress.mode } : {}),
        ...(ingress.accountId ? { ingressAccountId: ingress.accountId } : {}),
        ...(target ? { targetVersion: target } : {}),
        upgradable: online && order !== undefined && order > 0,
        ...(machine.configRevision !== undefined
          ? { configRevision: machine.configRevision }
          : {}),
        ...(machine.configAckRevision !== undefined
          ? { configAckRevision: machine.configAckRevision }
          : {}),
        ...(machine.configError ? { configError: machine.configError } : {}),
        can: perms.get(machine.projectId) ?? {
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

  protected write(tree: Tree, path: string[], value: unknown): void {
    let node = tree;
    for (const key of path.slice(0, -1)) {
      if (!node[key] || typeof node[key] !== "object") node[key] = {};
      node = node[key] as Tree;
    }
    node[path[path.length - 1]!] = value;
  }
}
