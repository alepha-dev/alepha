import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository, DatabaseProvider } from "alepha/orm";

import type { MachineEventFrame } from "../../machine/schemas/machineFrameSchemas.ts";
import { hostJobs } from "../entities/hostJobs.ts";
import {
  type MachineCommand,
  machineCommands,
} from "../entities/machineCommands.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { BayUpgrade } from "../schemas/BayUpgrade.ts";
import { BayRegistry } from "./BayRegistry.ts";
import { BayReleaseTarget } from "./BayReleaseTarget.ts";
import { HostJobQueueService } from "./HostJobQueueService.ts";
import { LoreAudits } from "./LoreAudits.ts";
import { MachineCommandService } from "./MachineCommandService.ts";
import { MachineConsoleService } from "./MachineConsoleService.ts";
import { MachineService } from "./MachineService.ts";

/**
 * Upgrades the machines that upgrade themselves (#E267, #Q6580): the ones
 * whose Bay reports `upgrade:auto`, to the newest version of their channel
 * ({@link BayReleaseTarget}), with nobody pressing anything.
 *
 * Looked at every five minutes, when a machine reports in, and when a job of
 * its ends:
 *
 * - **Never over a running job**, of any lane, where the button only waits for
 *   the write ones. Bay is told so too (`onlyIdle`) and refuses otherwise.
 * - **Behind for {@link HOLD_MILLIS} and never idle**: the machine's queue is
 *   held, with the pending upgrade the button records too, marked automatic,
 *   until every running job ended.
 * - **A version that does not work is not sent twice** (`upgradeSkipped`):
 *   one that did not take over, one that did not install three times, one a
 *   person rolled back from. The button still sends it, and a newer version is
 *   tried.
 *
 * A pending upgrade somebody asked for is theirs, and left alone.
 */
export class MachineAutoUpgrade {
  /** How long a machine may be behind before its queue is held. */
  public static readonly HOLD_MILLIS = 24 * 60 * 60_000;
  /**
   * The least time between two automatic tries, whatever happens in between:
   * a refusal or a failed install is tried again at the next sweep, not at
   * the inventory that follows it.
   */
  public static readonly RETRY_MILLIS = 4 * 60_000;
  /** npm being down for a minute costs no machine a whole release. */
  public static readonly INSTALL_TRIES = 3;

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly machines = $repository(machines);
  protected readonly jobs = $repository(hostJobs);
  protected readonly commandRows = $repository(machineCommands);
  protected readonly service = $inject(MachineService);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly target = $inject(BayReleaseTarget);
  protected readonly registry = $inject(BayRegistry);
  protected readonly audits = $inject(LoreAudits);

  /**
   * What it upgrades, and how, is in the inventory: turned off there, a
   * pending automatic upgrade goes and the queue reopens.
   */
  protected readonly onInventory = $hook({
    on: "machine:inventory",
    handler: ({ machineId }) => this.tryConsider(machineId),
  });

  /** Every machine that upgrades itself, one after the other. */
  public async sweep(): Promise<number> {
    const rows = await this.machines.findMany({
      where: {
        or: [
          { upgradeAuto: { eq: true } },
          { pendingUpgradeAuto: { eq: true } },
        ],
      },
      columns: ["id"],
    });
    let sent = 0;
    for (const { id } of rows) {
      if (await this.tryConsider(id)) sent++;
    }
    return sent;
  }

  /** {@link consider}, whose failure is one machine's and is only logged. */
  public async tryConsider(machineId: string): Promise<boolean> {
    try {
      return await this.consider(machineId);
    } catch (error) {
      this.log.warn("Could not look at a machine's automatic upgrade", {
        machineId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  /**
   * Sends one machine the upgrade it is due, or holds its queue for it.
   * Answers whether a command was sent.
   */
  public async consider(machineId: string): Promise<boolean> {
    const machine = await this.machines.findById(machineId);
    if (!machine) return false;
    if (!machine.upgradeAuto) {
      await this.drop(machine);
      return false;
    }
    if (machine.pendingUpgradeVersion && !machine.pendingUpgradeAuto) {
      return false;
    }
    if (
      !this.service.isOnline(machine) ||
      !BayUpgrade.isRunning(machine.version)
    ) {
      return false;
    }
    const wanted = await this.wanted(machine);
    if (!wanted) {
      await this.drop(machine);
      return false;
    }
    if (!(await this.registry.has(wanted))) return false;

    const now = this.dateTime.nowMillis();
    const since = machine.upgradeBehindSince ?? this.dateTime.nowISOString();
    if (await this.send(machine, wanted, since)) return true;
    if (now - Date.parse(since) < MachineAutoUpgrade.HOLD_MILLIS) return false;
    await this.hold(machine, wanted);
    // The last job may have ended while its queue was being held.
    return await this.send(machine, wanted, since);
  }

  /**
   * The version the machine is behind of and may be sent, undefined for none.
   */
  protected async wanted(machine: Machine): Promise<string | undefined> {
    const behind = (version: string | undefined) =>
      (BayUpgrade.compare(version, machine.version) ?? 0) > 0;
    const skipped = machine.upgradeSkipped?.version;
    const works = (version: string | undefined) =>
      skipped === undefined || (BayUpgrade.compare(version, skipped) ?? 1) > 0;

    const target = await this.target.of(machine.upgradeChannel);
    if (behind(target)) return works(target) ? target : undefined;
    // On `latest` the target falls back to the release while npm's build waits
    // for Lore's next deploy: what was already pending still stands.
    const pending = machine.pendingUpgradeVersion;
    if (machine.upgradeChannel === "latest" && behind(pending)) {
      return works(pending) ? pending : undefined;
    }
    return undefined;
  }

  /**
   * Queues the `upgrade` command, when nothing runs on the machine and no
   * other upgrade or restart is under way.
   *
   * ⚠️ Several Lore replicas sweep at once. The first write takes the
   * machine's row for the transaction, so the second waits, then reads the
   * command the first one queued.
   */
  protected async send(
    machine: Machine,
    version: string,
    since: string,
  ): Promise<boolean> {
    const created = await this.database.transactional(async () => {
      const taken = await this.machines.updateMany(
        {
          id: { eq: machine.id },
          version: { eq: machine.version! },
          upgradeAuto: { eq: true },
          or: [
            { pendingUpgradeVersion: { isNull: true } },
            { pendingUpgradeAuto: { eq: true } },
          ],
        },
        { upgradeBehindSince: since },
      );
      if (taken.length === 0) return undefined;
      if (await this.busy(machine.id)) return undefined;
      const running = await this.jobs.count({
        machineId: { eq: machine.id },
        status: { eq: "running" },
      });
      if (running > 0) return undefined;
      await this.machines.updateById(
        machine.id,
        MachineConsoleService.NO_PENDING_UPGRADE,
      );
      return await this.commands.createPending(machine, {
        kind: "upgrade",
        payload: {
          app: "",
          environment: "",
          version,
          fromVersion: machine.version,
          onlyIdle: true,
        },
      });
    });
    if (!created) return false;
    this.log.info("A machine is upgraded automatically", {
      machineId: machine.id,
      from: machine.version,
      to: version,
    });
    await this.audits.machine.logSuccess("upgrade", {
      ...this.audits.scope(machine.projectId),
      resourceType: "machine",
      resourceId: machine.id,
      description: machine.slug,
      metadata: { from: machine.version, to: version, automatic: true },
    });
    await this.commands.deliver(machine, created);
    return true;
  }

  /** Whether an upgrade or a restart is under way, or an upgrade just was. */
  protected async busy(machineId: string): Promise<boolean> {
    const open: MachineCommand | undefined = await this.commandRows.findOne({
      where: {
        machineId: { eq: machineId },
        or: [
          {
            kind: { inArray: [...HostJobQueueService.STOPPING_KINDS] },
            status: { inArray: MachineCommandService.OPEN },
          },
          {
            kind: { eq: "upgrade" },
            createdAt: {
              gt: new Date(
                this.dateTime.nowMillis() - MachineAutoUpgrade.RETRY_MILLIS,
              ).toISOString(),
            },
          },
        ],
      },
    });
    return open !== undefined;
  }

  /** Holds the machine's queue until its running jobs ended. */
  protected async hold(machine: Machine, version: string): Promise<void> {
    if (machine.pendingUpgradeVersion === version) return;
    const held = await this.machines.updateMany(
      {
        id: { eq: machine.id },
        upgradeAuto: { eq: true },
        or: [
          { pendingUpgradeVersion: { isNull: true } },
          { pendingUpgradeAuto: { eq: true } },
        ],
      },
      {
        pendingUpgradeVersion: version,
        pendingUpgradeAuto: true,
        pendingUpgradeAt:
          machine.pendingUpgradeAt ?? this.dateTime.nowISOString(),
      },
    );
    if (held.length > 0 && !machine.pendingUpgradeVersion) {
      this.log.info("A machine behind for a day takes no new job", {
        machineId: machine.id,
        version,
      });
    }
  }

  /**
   * Nothing to upgrade to, or not automatically any more: the machine is not
   * behind, and a queue held for it reopens. An upgrade somebody asked for
   * stays.
   */
  protected async drop(machine: Machine): Promise<void> {
    // On `latest`, "nothing for now" may be a build newer than Lore: the
    // machine is behind still, and its day goes on. A version that went
    // through clears it, at the hello.
    if (
      machine.upgradeBehindSince &&
      !(machine.upgradeAuto && machine.upgradeChannel === "latest")
    ) {
      await this.machines.updateById(machine.id, {
        upgradeBehindSince: null as never,
      });
    }
    if (!machine.pendingUpgradeVersion || !machine.pendingUpgradeAuto) return;
    const dropped = await this.machines.updateMany(
      { id: { eq: machine.id }, pendingUpgradeAuto: { eq: true } },
      MachineConsoleService.NO_PENDING_UPGRADE,
    );
    if (dropped.length > 0) {
      await this.alepha.inject(MachineConsoleService).reopenQueue(machine.id);
    }
  }

  /**
   * What a machine says of an upgrade that failed: the version it did not
   * take is not sent again by itself.
   */
  public async failed(
    machine: Machine,
    frame: MachineEventFrame,
  ): Promise<void> {
    if (frame.kind !== "upgrade-failed") return;
    const { to, step } = frame.data as { to?: unknown; step?: unknown };
    if (typeof to !== "string" || !BayUpgrade.isVersion(to)) return;
    if (step === "handoff" || step === "restart") {
      await this.skip(machine, to, step);
      return;
    }
    if (step !== "install") return;
    const before = machine.upgradeInstallFailures;
    const count = before?.version === to ? before.count + 1 : 1;
    if (count >= MachineAutoUpgrade.INSTALL_TRIES) {
      await this.skip(machine, to, "install");
      return;
    }
    await this.machines.updateById(machine.id, {
      upgradeInstallFailures: { version: to, count },
    });
  }

  protected async skip(
    machine: Machine,
    version: string,
    reason: NonNullable<Machine["upgradeSkipped"]>["reason"],
  ): Promise<void> {
    this.log.warn("A Bay version is not sent to a machine again by itself", {
      machineId: machine.id,
      version,
      reason,
    });
    await this.machines.updateById(machine.id, {
      upgradeSkipped: { version, reason, at: this.dateTime.nowISOString() },
      upgradeInstallFailures: null as never,
    });
  }
}
