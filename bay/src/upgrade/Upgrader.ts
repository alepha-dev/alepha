import { machineUpgradePayloadSchema } from "@lore/core/machine";
import { AlephaError, $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { StateStore } from "../config/StateStore.ts";
import { ControlRefusal, ControlServer } from "../control/ControlServer.ts";
import { BayInfo } from "../core/BayInfo.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { Ledger, LedgerBusy } from "../daemon/Ledger.ts";
import { MachineLink } from "../link/MachineLink.ts";
import { Runners } from "../runners/Runners.ts";
import { Handoff } from "./Handoff.ts";
import { InstallLayout, type InstallPaths } from "./InstallLayout.ts";
import { RestartWatch, type VersionPair } from "./RestartWatch.ts";
import { ServiceFiles } from "./ServiceFiles.ts";
import { type UpgradeStep, UpgradeMemory } from "./UpgradeMemory.ts";
import { VersionInstaller } from "./VersionInstaller.ts";

export type UpgradeOutcome = "current" | "handed-over" | "restarting";

export interface UpgradeOptions {
  /** Lore's command, which the Bay that comes up acknowledges. */
  commandId?: string;
  progress?: (step: UpgradeStep) => void;
  /**
   * Refuse with a {@link LedgerBusy} while any job of any lane runs, rather
   * than stop the read and chat ones: an upgrade nobody asked for (#Q6578).
   */
  onlyIdle?: boolean;
  /** Told what did not go as it should in an upgrade that goes through. */
  warn?: (message: string) => void;
}

/**
 * Bay's self-upgrade, from Lore's `upgrade` command or `bay upgrade`.
 *
 * Unconditional once asked: Lore sends an exact version (`x.y.z`, or a
 * `latest` build's `x.y.z-latest.<n>`) and no URL, registry or checksum: the
 * machine trusts its own registry and the provenance check. A version below the running one is refused; the running
 * one is a no-op.
 *
 * Refused while the {@link Ledger} holds work (a deploy, a backup, a
 * restore, a write-lane runner job), with an error that says to retry.
 * With `onlyIdle`, any job refuses it. Otherwise the version is installed beside the current one
 * ({@link VersionInstaller}), then:
 *
 * - **A handoff** ({@link Handoff}), under systemd or no supervisor: the
 *   links move to the new version only once it serves; a successor not ready
 *   within 60 s is stopped and the links never moved. Once it is ready there
 *   is no way back: links that cannot be moved then are reported, and this
 *   Bay leaves all the same (#Q6928).
 * - **A restart**, under launchd (macOS runs no apps to keep serving, and
 *   launchd would not follow a successor): the links move and the agent
 *   restarts, watched from outside by a {@link RestartWatch} that moves them
 *   back when the new version does not serve.
 *
 * From the moment it starts, no new job is taken (#Q5290): the stop that
 * follows would kill it, so a `job-run` is refused busy and Lore queues it
 * again; a failed upgrade takes jobs again.
 *
 * Either way, every failure is reported to Lore as an `upgrade-failed`
 * event naming the step it failed at, and after a success everything older than the previous version
 * (and the Buns nobody pins any more) is removed; what cannot be removed is
 * only logged.
 */
export class Upgrader {
  /** Why a `job-run` sent while this Bay upgrades is refused (#Q5290). */
  public static readonly UPGRADING_REASON =
    "this bay is upgrading: it takes no new job until the new version is up";
  protected readonly log = $logger();
  protected readonly info = $inject(BayInfo);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly state = $inject(StateStore);
  protected readonly ledger = $inject(Ledger);
  protected readonly layout = $inject(InstallLayout);
  protected readonly installer = $inject(VersionInstaller);
  protected readonly handoff = $inject(Handoff);
  protected readonly services = $inject(ServiceManager);
  protected readonly files = $inject(ServiceFiles);
  protected readonly link = $inject(MachineLink);
  protected readonly control = $inject(ControlServer);
  protected readonly runners = $inject(Runners);
  protected readonly memory = $inject(UpgradeMemory);
  protected readonly watch = $inject(RestartWatch);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected paths?: BayPathSet;
  protected busy = false;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.daemon.register({
        name: "service-unit",
        start: ({ paths }) => this.files.refresh(paths),
        stop: () => {},
      });

      this.daemon.register({
        name: "upgrade",
        start: ({ paths }) => {
          this.paths = paths;
        },
        stop: () => {},
      });

      this.link.handle("upgrade", async (command, { ack }) => {
        const { version, onlyIdle } = machineUpgradePayloadSchema.parse(
          command.payload,
        );
        const outcome = await this.upgrade(version, {
          commandId: command.id,
          progress: (step) => ack("running", { step }),
          onlyIdle,
        });
        // The new Bay acknowledges once it is up (see MachineLink).
        return outcome === "current" ? undefined : "deferred";
      });

      this.control.route("POST", "/v1/upgrade", async ({ body }) => {
        const version = (body as { version?: unknown } | undefined)?.version;
        if (typeof version !== "string") {
          throw new ControlRefusal("version is required");
        }
        try {
          let warning: string | undefined;
          const outcome = await this.upgrade(version, {
            warn: (message) => {
              warning = message;
            },
          });
          return { outcome, ...(warning ? { warning } : {}) };
        } catch (error) {
          if (error instanceof LedgerBusy) {
            throw error;
          }
          throw new ControlRefusal((error as Error).message);
        }
      });
    },
  });

  public async upgrade(
    version: string,
    {
      commandId,
      progress = () => {},
      onlyIdle,
      warn = () => {},
    }: UpgradeOptions = {},
  ): Promise<UpgradeOutcome> {
    // The daemon's: the link may hand this command over before this part's
    // own start has run (a fresh boot, or right after a handoff).
    const paths = this.paths ?? this.daemon.pathSet;
    if (!paths) {
      throw new AlephaError("Bay is not running");
    }
    if (!VersionInstaller.BAY_VERSION.test(version)) {
      throw new AlephaError(`"${version}" is not an exact x.y.z version`);
    }
    const order = Bun.semver.order(version, this.info.version);
    if (order === 0) {
      return "current";
    }
    if (order < 0) {
      throw new AlephaError(
        `Bay ${this.info.version} does not downgrade to ${version}`,
      );
    }
    if (this.busy) {
      throw new LedgerBusy("an upgrade is already running");
    }
    // Frozen from here, not from the handoff: no deploy, backup or write
    // job may start during the install, nor before launchd's restart
    // (#Q5301). Throws, naming what runs, while the ledger holds work.
    this.ledger.freeze();

    this.busy = true;
    this.runners.close(Upgrader.UPGRADING_REASON);
    // Read once no job can start any more, so none slips in after it.
    const jobs = onlyIdle ? this.runners.activeIds() : [];
    if (jobs.length > 0) {
      this.runners.reopen(Upgrader.UPGRADING_REASON);
      this.ledger.unfreeze();
      this.busy = false;
      throw new LedgerBusy(
        `Bay does not upgrade by itself while ${jobs.length} job(s) run (${jobs.join(", ")})`,
      );
    }
    let step: UpgradeStep = "install";
    try {
      const install = this.layout.resolve(paths.mode);
      const previous = await this.layout.active(install);
      const previousBun = await this.layout.activeBun(install);
      progress(step);
      const target = await this.installer.install(install, version);
      const bun = this.layout.bunBinary(install, target.bun);

      const leavesBy = this.services.underLaunchd() ? "restart" : "handoff";
      await this.state.update((state) => {
        state.upgrade = {
          from: this.info.version,
          to: version,
          at: this.dateTime.nowISOString(),
          commandId,
          step: leavesBy,
        };
      });

      step = leavesBy;
      progress(step);
      if (step === "restart") {
        if (!previous || !previousBun) {
          throw new AlephaError(
            `no installed version to go back to under ${install.root}: run install.sh again`,
          );
        }
        await this.restartInto(
          paths,
          { version: previous, bun: previousBun },
          { version, bun: target.bun },
          commandId,
        );
        return "restarting";
      }

      await this.handoff.handOver(paths, [
        bun,
        this.layout.entry(target.dir),
        "start",
        "--foreground",
        ...(paths.mode === "user" ? ["--user"] : []),
      ]);
      // The new Bay serves and waits for this one to leave, then stops it by
      // force: nothing from here on may keep this one (#Q6928).
      const unmoved = await this.moveLinks(
        install,
        { version, bun: target.bun },
        { version: previous, bun: previousBun },
      );
      if (unmoved) warn(unmoved);
      await this.prune(install, [version, previous]);
      // Answer first (the ack, the control reply), then drain and leave.
      setTimeout(() => void this.daemon.stop(), 50);
      return "handed-over";
    } catch (error) {
      this.runners.reopen(Upgrader.UPGRADING_REASON);
      this.ledger.unfreeze();
      await this.failed(version, step, error);
      throw error;
    } finally {
      this.busy = false;
    }
  }

  /**
   * Move the links to the version that now serves. Answers what to tell when
   * they cannot be moved, the version and its Bun staying the pair they were.
   * The new Bay finds the same out for itself, and tells Lore (`MachineLink`).
   */
  protected async moveLinks(
    install: InstallPaths,
    to: VersionPair,
    from: Partial<VersionPair>,
  ): Promise<string | undefined> {
    try {
      await this.layout.activate(install, to.version, to.bun);
      return undefined;
    } catch (error) {
      this.log.error("The links could not be moved to the new Bay", error);
    }
    if (from.version && from.bun) {
      // The Bun's link moves first: it may have, alone.
      await this.layout
        .activate(install, from.version, from.bun)
        .catch((error) =>
          this.log.error("The links could not be moved back", error),
        );
    }
    return this.layout.unmoved(install, to.version, to.bun);
  }

  /**
   * Move the links and have launchd restart this Bay, with a watch outside it
   * to undo both. launchd stops this process, and the Bay that comes up
   * reports to Lore; when launchd does not, this one goes on as it was.
   */
  protected async restartInto(
    paths: BayPathSet,
    from: VersionPair,
    to: VersionPair,
    commandId?: string,
  ): Promise<void> {
    const install = this.layout.resolve(paths.mode);
    const restart = this.services.command("restart", paths.mode);
    if (!restart) throw new AlephaError("no supervisor restarts this Bay");
    await this.prune(install, [to.version, from.version]);
    const callOff = this.watch.start(paths, from, to);
    if (!callOff) {
      throw new AlephaError(
        `Bay ${from.version} could not start the watch that undoes a failed upgrade`,
      );
    }
    try {
      await this.layout.activate(install, to.version, to.bun);
    } catch (error) {
      callOff();
      await this.layout.activate(install, from.version, from.bun);
      throw error;
    }
    void this.services.run(restart).catch(async (error) => {
      // Killed with this Bay: the restart did happen, and the watch follows it.
      if (this.daemon.isStopping) return;
      callOff();
      // The disk that refuses this refuses the state too: nobody awaits this
      // handler, and Lore is still owed the failure (#Q6926).
      let links = "";
      try {
        await this.layout.activate(install, from.version, from.bun);
      } catch (cause) {
        this.log.error("The links could not be moved back", cause);
        links = `; the links could not be moved back to ${from.version}, so its next start may run ${to.version}`;
      }
      this.runners.reopen(Upgrader.UPGRADING_REASON);
      this.ledger.unfreeze();
      await this.failed(to.version, "restart", error);
      if (commandId) {
        this.link.settle(
          {
            type: "ack",
            id: commandId,
            status: "failed",
            reason:
              `launchd did not restart Bay: ${(error as Error).message}${links}`.slice(
                0,
                2000,
              ),
          },
          "upgrade",
        );
      }
    });
  }

  protected async failed(
    version: string,
    step: UpgradeStep,
    error: unknown,
  ): Promise<void> {
    const reason = (
      error instanceof Error ? error.message : String(error)
    ).slice(0, 2000);
    this.log.error(`Upgrade to ${version} failed: ${reason}`);
    if (this.state.current.upgrade && !this.state.isFrozen) {
      await this.state.record((state) => {
        state.upgrade = undefined;
      });
    }
    await this.memory.failed(version, step);
    this.link.send({
      type: "event",
      id: crypto.randomUUID(),
      kind: "upgrade-failed",
      at: this.dateTime.nowISOString(),
      data: { from: this.info.version, to: version, reason, step },
    });
  }

  /**
   * Remove every version but `keep`, and every Bun none of them pins. One
   * that cannot be removed only takes disk: it is logged, and the next
   * upgrade tries again.
   */
  public async prune(
    install: InstallPaths,
    keep: Array<string | undefined>,
  ): Promise<void> {
    try {
      await this.installer.prune(install, keep);
    } catch (error) {
      this.log.warn("Older versions could not be removed", { error });
    }
  }
}
