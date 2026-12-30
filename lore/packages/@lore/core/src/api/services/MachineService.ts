import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider } from "alepha/orm";

import {
  MACHINE_CONFIG_SECRET_KEYS,
  MACHINE_LOCAL_CONFIG_SECTION,
} from "../../machine/constants.ts";
import { machineUpgradePolicySchema } from "../../machine/schemas/machineConfigSchema.ts";
import type {
  MachineConfigAckFrame,
  MachineConfigFrame,
  MachineEventFrame,
  MachineHelloFrame,
  MachineInventoryFrame,
  MachineStatsFrame,
} from "../../machine/schemas/machineFrameSchemas.ts";
import { machineEvents } from "../entities/machineEvents.ts";
import { machineInventories } from "../entities/machineInventories.ts";
import { machineProjects } from "../entities/machineProjects.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { BayUpgrade } from "../schemas/BayUpgrade.ts";
import { CredentialSealService } from "./CredentialSealService.ts";
import { MachineCommandTransport } from "./MachineCommandTransport.ts";
import { MachineGaugeSeries } from "./MachineGaugeSeries.ts";
import { MachineTokenService } from "./MachineTokenService.ts";
import { MachineUsageRegistry } from "./MachineUsageRegistry.ts";

type Tree = Record<string, unknown>;

/**
 * A machine's life on Lore's side: created with an enrolment token, enrolled,
 * connected, and what it reports. The member-facing surface (pages, CLI,
 * MCP) calls into this.
 */
export class MachineService {
  /** Events kept per machine, oldest dropped first. */
  public static readonly KEEP_EVENTS = 1000;

  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly tokens = $inject(MachineTokenService);
  protected readonly seal = $inject(CredentialSealService);
  protected readonly transport = $inject(MachineCommandTransport);
  protected readonly usage = $inject(MachineUsageRegistry);
  protected readonly series = $inject(MachineGaugeSeries);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly machines = $repository(machines);
  protected readonly projects = $repository(machineProjects);
  protected readonly events = $repository(machineEvents);
  protected readonly inventories = $repository(machineInventories);

  /**
   * A machine in a project, waiting for its Bay: the answer carries the
   * one-time enrolment token, shown this once.
   */
  async create(input: {
    projectId: number;
    slug: string;
    label?: string;
    createdBy?: string;
  }): Promise<{ machine: Machine; enrolmentToken: string }> {
    const enrolment = await this.tokens.mintEnrolment();
    // The machine and its home row commit together: a machine in no
    // project is one nobody can see.
    const machine = await this.database.transactional(async () => {
      const created = await this.machines.create({
        projectId: input.projectId,
        slug: input.slug,
        label: input.label,
        createdBy: input.createdBy,
        enrolmentHash: enrolment.hash,
        enrolmentExpiresAt: enrolment.expiresAt,
      });
      await this.projects.create({
        machineId: created.id,
        projectId: input.projectId,
        createdBy: input.createdBy,
      });
      return created;
    });
    return { machine, enrolmentToken: enrolment.secret };
  }

  /**
   * Trades an enrolment token for the machine's bearer, and retires the
   * token: a copy left in a shell history cannot mint a second bearer (and
   * lock the real Bay out). A Bay that crashed before writing its bearer
   * is given a new token from Settings > Machines (re-enrol).
   */
  async enrol(
    machine: Machine,
    input: { version: string; platform: string; arch: string },
  ): Promise<string> {
    const minted = await this.tokens.mint();
    await this.machines.updateById(machine.id, {
      secretHash: minted.hash,
      secretPrefix: minted.prefix,
      version: input.version,
      platform: input.platform,
      arch: input.arch,
      enrolmentHash: null,
      enrolmentExpiresAt: null,
    });
    this.log.info("Machine enrolled", { machineId: machine.id });
    return minted.secret;
  }

  /**
   * A new one-time token for a machine: its bearer is retired now, so a Bay
   * still holding it is refused at its next link and must enrol again.
   */
  async reenrol(
    machine: Machine,
  ): Promise<{ secret: string; expiresAt: string }> {
    const enrolment = await this.tokens.mintEnrolment();
    await this.machines.updateById(machine.id, {
      enrolmentHash: enrolment.hash,
      enrolmentExpiresAt: enrolment.expiresAt,
      secretHash: null,
      secretPrefix: null,
    });
    this.log.info("Machine re-enrolment token minted", {
      machineId: machine.id,
    });
    return { secret: enrolment.secret, expiresAt: enrolment.expiresAt };
  }

  /** What still names the machine: app instances, stacks, jobs. */
  async usages(machineId: string): Promise<string[]> {
    return this.usage.references(machineId);
  }

  /** The configuration secrets Lore holds for a machine, opened. */
  async openSecrets(machine: Machine): Promise<Record<string, string>> {
    if (!machine.configSecrets) return {};
    return JSON.parse(
      await this.seal.open(
        machine.configSecrets,
        CredentialSealService.MACHINE_PURPOSE,
      ),
    ) as Record<string, string>;
  }

  async connected(
    machine: Machine,
    connectionId: string,
    publicIp: string | undefined,
  ): Promise<void> {
    const now = this.now();
    await this.machines.updateById(machine.id, {
      connectedAt: now,
      lastSeenAt: now,
      connectionId,
      disconnectedAt: null,
      offlineSince: null,
      ...(publicIp ? { publicIp } : {}),
      // The first link opened with the bearer retires the enrolment token.
      ...(machine.enrolmentHash
        ? { enrolmentHash: null, enrolmentExpiresAt: null }
        : {}),
    });
  }

  async disconnected(machineId: string, connectionId: string): Promise<void> {
    await this.machines.updateMany(
      { id: { eq: machineId }, connectionId: { eq: connectionId } },
      { disconnectedAt: this.now() },
    );
  }

  /** The longest reported config Lore takes as its copy, as JSON. */
  public static readonly MAX_REPORTED_CONFIG = 64 * 1024;

  /**
   * Keys only Lore writes, whatever the machine reports: the Cloudflare
   * tunnel Lore made and the Account it made it with. Lore acts on them
   * with the project's credentials, so a machine never picks them.
   */
  public static readonly LORE_OWNED_KEYS = [
    "apps:ingress:cloudflare:tunnelId",
    "apps:ingress:cloudflare:accountId",
  ] as const;

  /**
   * Keys that are facts of the machine's host, kept by Bay over every push,
   * so never part of Lore's copy.
   */
  public static readonly HOST_LOCAL_KEYS = [
    "runners:user",
    "runners:path",
    "runners:workDir",
  ] as const;

  /**
   * Records what the machine says it is. A hello carrying its `config` at
   * the revision Lore holds (0 for both, before Lore ever pushed one) is
   * what the machine runs, its local `bay set` included: Lore takes it as
   * its copy, so a later push (an ingress, a `machine config set`) starts
   * from it instead of dropping what the machine turned on (#Q5123). A
   * machine at another revision has a push still to apply, and Lore's copy
   * wins; the write is conditional on the revision, so a push committed
   * meanwhile is never written over.
   */
  async hello(machine: Machine, frame: MachineHelloFrame): Promise<void> {
    await this.machines.updateById(machine.id, {
      ...this.versionMoved(machine, frame.version),
      version: frame.version,
      platform: frame.platform,
      arch: frame.arch,
      modules: frame.modules,
      lastSeenAt: this.now(),
    });
    if (
      frame.config === undefined ||
      (machine.configRevision ?? 0) !== frame.configRevision ||
      JSON.stringify(frame.config).length > MachineService.MAX_REPORTED_CONFIG
    ) {
      return;
    }
    await this.machines.updateMany(
      frame.configRevision === 0
        ? {
            id: { eq: machine.id },
            or: [
              { configRevision: { isNull: true } },
              { configRevision: { eq: 0 } },
            ],
          }
        : {
            id: { eq: machine.id },
            configRevision: { eq: frame.configRevision },
          },
      { config: this.reported(frame.config as Tree, machine) },
    );
  }

  /**
   * What a Bay that came back as another version says of its automatic
   * upgrades (#Q6580). A newer one went through: the machine starts being
   * behind over again. An older one is a rollback by hand, which the next
   * sweep must not undo: the version it left is not sent again by itself.
   */
  protected versionMoved(machine: Machine, version: string): Partial<Machine> {
    const order = BayUpgrade.compare(version, machine.version);
    if (!order) return {};
    if (order < 0) {
      return {
        upgradeSkipped: {
          version: machine.version!,
          reason: "rolled-back",
          at: this.now(),
        },
      };
    }
    const skipped = machine.upgradeSkipped?.version;
    return {
      upgradeBehindSince: null as never,
      upgradeInstallFailures: null as never,
      ...(skipped && (BayUpgrade.compare(version, skipped) ?? -1) >= 0
        ? { upgradeSkipped: null as never }
        : {}),
    };
  }

  /**
   * A machine's reported config, as Lore keeps it: never the machine's own
   * `lore` section, its host-local keys or a secret (which Lore seals apart
   * and only takes from a member), and the keys Lore owns as Lore has them.
   */
  protected reported(config: Tree, machine: Machine): Tree {
    const plain = structuredClone(config);
    delete plain[MACHINE_LOCAL_CONFIG_SECTION];
    for (const key of [
      ...MACHINE_CONFIG_SECRET_KEYS,
      ...MachineService.HOST_LOCAL_KEYS,
      ...MachineService.LORE_OWNED_KEYS,
    ]) {
      this.take(plain, key.split(":"));
    }
    const held = (machine.config ?? {}) as Tree;
    for (const key of MachineService.LORE_OWNED_KEYS) {
      const path = key.split(":");
      let node: unknown = held;
      for (const part of path) {
        node =
          node && typeof node === "object" ? (node as Tree)[part] : undefined;
      }
      if (node !== undefined) this.put(plain, path, node);
    }
    return this.prune(plain);
  }

  /** `tree` without the sections left empty. */
  protected prune(tree: Tree): Tree {
    for (const [key, value] of Object.entries(tree)) {
      if (value && typeof value === "object" && !Array.isArray(value)) {
        if (Object.keys(this.prune(value as Tree)).length === 0) {
          delete tree[key];
        }
      }
    }
    return tree;
  }

  /**
   * Whether the machine's link is open now. A Bay with `metrics` off sends
   * no frame for hours, so silence is not absence: the socket's own close
   * (the runtime's pings find a dead peer) is what marks it gone.
   */
  isOnline(machine: Machine, _now = this.dateTime.nowMillis()): boolean {
    if (!machine.connectedAt) return false;
    const connected = Date.parse(machine.connectedAt);
    const disconnected = machine.disconnectedAt
      ? Date.parse(machine.disconnectedAt)
      : 0;
    return connected > disconnected;
  }

  /** Since when an offline machine has been gone: its link's close. */
  offlineSince(machine: Machine): string {
    return (
      machine.disconnectedAt ??
      machine.lastSeenAt ??
      machine.connectedAt ??
      this.now()
    );
  }

  async seen(machineId: string): Promise<void> {
    await this.machines.updateById(machineId, { lastSeenAt: this.now() });
  }

  /**
   * Records an event once: a replay of the same id is a no-op.
   */
  async recordEvent(
    machine: Machine,
    frame: MachineEventFrame,
  ): Promise<boolean> {
    const known = await this.events.findOne({
      where: { machineId: { eq: machine.id }, eventId: { eq: frame.id } },
    });
    if (known) {
      return false;
    }
    await this.events.create({
      machineId: machine.id,
      eventId: frame.id,
      kind: frame.kind,
      at: frame.at,
      data: frame.data,
    });
    await this.trimEvents(machine.id);
    return true;
  }

  /**
   * A `stats` frame (#Q5310): the current reading on the machine's row, in
   * the same write that marks it seen, then a point into the
   * `machine_gauges` series. A frame older than the reading held moves the
   * series, never the reading. The reading's time is the machine's, but
   * never past Lore's clock: one frame from a clock running ahead would
   * otherwise hold every later reading as older. The series is best effort:
   * a lost point costs one sample of a mean.
   */
  async recordStats(machine: Machine, frame: MachineStatsFrame): Promise<void> {
    const now = this.dateTime.nowMillis();
    const taken = Date.parse(frame.at);
    const at = Number.isFinite(taken) ? Math.min(taken, now) : now;
    const stale =
      machine.gaugesAt !== undefined && at < Date.parse(machine.gaugesAt);
    await this.machines.updateById(machine.id, {
      lastSeenAt: this.now(),
      ...(stale
        ? {}
        : {
            gauges: frame.gauges,
            gaugesAt: at === taken ? frame.at : new Date(at).toISOString(),
          }),
    });
    try {
      await this.series.record(machine.id, frame);
    } catch (error) {
      this.log.warn("A stats frame was not recorded in the series", {
        machineId: machine.id,
        error,
      });
    }
  }

  async recordInventory(
    machine: Machine,
    frame: MachineInventoryFrame,
  ): Promise<void> {
    // One row per machine, written in one statement (#Q6422).
    await this.inventories.upsert(
      { machineId: machine.id, at: frame.at, data: frame.data },
      { target: ["machineId"], set: { at: frame.at, data: frame.data } },
    );
    await this.recordUpgradePolicy(machine, frame.data.upgrade);
  }

  /**
   * How the machine's Bay is upgraded, from its inventory (#Q6580), on its
   * row: the sweep looks for it. A day behind one channel says nothing of
   * another.
   */
  protected async recordUpgradePolicy(
    machine: Machine,
    reported: unknown,
  ): Promise<void> {
    const said = machineUpgradePolicySchema.safeParse(reported);
    const auto = said.success ? said.data.auto : undefined;
    const channel = said.success ? said.data.channel : undefined;
    if (
      (machine.upgradeAuto ?? undefined) === auto &&
      (machine.upgradeChannel ?? undefined) === channel
    ) {
      return;
    }
    await this.machines.updateById(machine.id, {
      upgradeAuto: auto ?? (null as never),
      upgradeChannel: channel ?? (null as never),
      ...((machine.upgradeChannel ?? undefined) !== channel
        ? { upgradeBehindSince: null as never }
        : {}),
    });
  }

  /**
   * Replaces the configuration Lore holds for a machine, and returns the
   * new revision. Secrets are sealed apart; the machine's own `lore`
   * section is refused, since the machine owns it.
   */
  async setConfig(
    machineId: string,
    config: Tree,
    base?: number,
  ): Promise<number | undefined> {
    if (MACHINE_LOCAL_CONFIG_SECTION in config) {
      throw new AlephaError(
        `The "${MACHINE_LOCAL_CONFIG_SECTION}" section is the machine's own and is never set from Lore`,
      );
    }
    const machine = await this.machines.findOne({
      where: { id: { eq: machineId } },
    });
    if (!machine) {
      throw new AlephaError(`No machine ${machineId}`);
    }
    const plain = structuredClone(config);
    const secrets: Record<string, string> = {};
    for (const key of MACHINE_CONFIG_SECRET_KEYS) {
      const value = this.take(plain, key.split(":"));
      if (typeof value === "string") {
        secrets[key] = value;
      }
    }
    if (base !== undefined && (machine.configRevision ?? 0) !== base) {
      return undefined;
    }
    const revision = (machine.configRevision ?? 0) + 1;
    // With a base, the write lands only on that revision (#Q5283): a patch
    // read on it and another write in between must not drop either's keys.
    const written = await this.machines.updateMany(
      base === undefined
        ? { id: { eq: machineId } }
        : base === 0
          ? {
              id: { eq: machineId },
              or: [
                { configRevision: { isNull: true } },
                { configRevision: { eq: 0 } },
              ],
            }
          : { id: { eq: machineId }, configRevision: { eq: base } },
      {
        config: plain,
        configSecrets: Object.keys(secrets).length
          ? await this.seal.seal(
              JSON.stringify(secrets),
              CredentialSealService.MACHINE_PURPOSE,
            )
          : null,
        configRevision: revision,
        configError: null,
      },
    );
    if (written.length === 0) return undefined;
    // A connected machine gets it now; any other on its next `hello`.
    const updated = await this.machines.findOne({
      where: { id: { eq: machineId } },
    });
    const frame = updated ? await this.configFrame(updated) : undefined;
    if (updated && frame) {
      await this.transport.push(updated, frame);
    }
    return revision;
  }

  /**
   * The configuration frame for a machine, secrets opened, or nothing when
   * Lore holds none.
   */
  async configFrame(machine: Machine): Promise<MachineConfigFrame | undefined> {
    if (!machine.config || !machine.configRevision) {
      return undefined;
    }
    const config = structuredClone(machine.config) as Tree;
    if (machine.configSecrets) {
      const secrets = JSON.parse(
        await this.seal.open(
          machine.configSecrets,
          CredentialSealService.MACHINE_PURPOSE,
        ),
      ) as Record<string, string>;
      for (const [key, value] of Object.entries(secrets)) {
        this.put(config, key.split(":"), value);
      }
    }
    return { type: "config", revision: machine.configRevision, config };
  }

  async configAcked(
    machine: Machine,
    frame: MachineConfigAckFrame,
  ): Promise<void> {
    if (frame.revision !== machine.configRevision) {
      return;
    }
    await this.machines.updateById(
      machine.id,
      frame.status === "applied"
        ? { configAckRevision: frame.revision, configError: null }
        : {
            configError: (frame.reason ?? "refused, no reason given").slice(
              0,
              2000,
            ),
          },
    );
  }

  protected async trimEvents(machineId: string): Promise<void> {
    const count = await this.events.count({ machineId: { eq: machineId } });
    if (count <= MachineService.KEEP_EVENTS) return;
    const oldest = await this.events.findMany({
      where: { machineId: { eq: machineId } },
      orderBy: { column: "at", direction: "asc" },
      limit: count - MachineService.KEEP_EVENTS,
    });
    await this.events.deleteMany({
      id: { inArray: oldest.map((it) => it.id) },
    });
  }

  protected now(): string {
    return new Date(this.dateTime.nowMillis()).toISOString();
  }

  /** Removes the value at `path` from `tree` and returns it. */
  protected take(tree: Tree, path: string[]): unknown {
    let node: unknown = tree;
    for (const key of path.slice(0, -1)) {
      if (!node || typeof node !== "object") return undefined;
      node = (node as Tree)[key];
    }
    if (!node || typeof node !== "object") return undefined;
    const last = path[path.length - 1];
    const value = (node as Tree)[last];
    delete (node as Tree)[last];
    return value;
  }

  /** Sets `value` at `path` in `tree`, making the sections on the way. */
  protected put(tree: Tree, path: string[], value: unknown): void {
    let node = tree;
    for (const key of path.slice(0, -1)) {
      if (!node[key] || typeof node[key] !== "object") node[key] = {};
      node = node[key] as Tree;
    }
    node[path[path.length - 1]] = value;
  }
}
