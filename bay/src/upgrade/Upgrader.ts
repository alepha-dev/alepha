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
import { ServiceFiles } from "./ServiceFiles.ts";
import { VersionInstaller } from "./VersionInstaller.ts";

export type UpgradeOutcome = "current" | "handed-over" | "restarting";

/**
 * Bay's self-upgrade, from Lore's `upgrade` command or `bay upgrade`.
 *
 * Unconditional once asked: Lore sends a strict `x.y.z` and nothing else (no
 * URL, registry or checksum: the machine trusts its own registry and the
 * provenance check). A version below the running one is refused; the running
 * one is a no-op.
 *
 * Refused while the {@link Ledger} holds work (a deploy, a backup, a
 * restore, a write-lane runner job), with an error that says to retry.
 * Otherwise the version is installed beside the current one
 * ({@link VersionInstaller}), then:
 *
 * - **A handoff** ({@link Handoff}), under systemd or no supervisor: the
 *   links move to the new version only once it serves; a successor not ready
 *   within 60 s is stopped and the links never moved.
 * - **A restart**, under launchd (macOS runs no apps to keep serving, and
 *   launchd would not follow a successor): the links move and the agent
 *   restarts.
 *
 * From the moment it starts, no new job is taken (#Q5290): the stop that
 * follows would kill it, so a `job-run` is refused busy and Lore queues it
 * again; a failed upgrade takes jobs again.
 *
 * Either way, every failure is reported to Lore as an `upgrade-failed`
 * event, and after a success everything older than the previous version
 * (and the Buns nobody pins any more) is removed.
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
        const { version } = machineUpgradePayloadSchema.parse(command.payload);
        const outcome = await this.upgrade(version, command.id, (step) =>
          ack("running", { step }),
        );
        // The new Bay acknowledges once it is up (see MachineLink).
        return outcome === "current" ? undefined : "deferred";
      });

      this.control.route("POST", "/v1/upgrade", async ({ body }) => {
        const version = (body as { version?: unknown } | undefined)?.version;
        if (typeof version !== "string") {
          throw new ControlRefusal("version is required");
        }
        try {
          return { outcome: await this.upgrade(version) };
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
    commandId?: string,
    progress: (step: string) => void = () => {},
  ): Promise<UpgradeOutcome> {
    // The daemon's: the link may hand this command over before this part's
    // own start has run (a fresh boot, or right after a handoff).
    const paths = this.paths ?? this.daemon.pathSet;
    if (!paths) {
      throw new AlephaError("Bay is not running");
    }
    if (!VersionInstaller.EXACT_VERSION.test(version)) {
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
    try {
      const install = this.layout.resolve(paths.mode);
      const previous = await this.layout.active(install);
      progress("install");
      const target = await this.installer.install(install, version);
      const bun = this.layout.bunBinary(install, target.bun);

      await this.state.update((state) => {
        state.upgrade = {
          from: this.info.version,
          to: version,
          at: this.dateTime.nowISOString(),
          commandId,
        };
      });

      if (this.services.underLaunchd()) {
        progress("restart");
        await this.layout.activate(install, version, target.bun);
        await this.prune(install, [version, previous]);
        const restart = this.services.command("restart", paths.mode);
        if (restart) {
          // launchd stops this process; the new one reports to Lore. One
          // that does not leaves this Bay taking jobs again.
          void this.services.run(restart).catch((error) => {
            this.runners.reopen(Upgrader.UPGRADING_REASON);
            this.ledger.unfreeze();
            this.log.warn("launchd did not restart Bay after its upgrade", {
              error,
            });
          });
        }
        return "restarting";
      }

      progress("handoff");
      await this.handoff.handOver(paths, [
        bun,
        this.layout.entry(target.dir),
        "start",
        "--foreground",
        ...(paths.mode === "user" ? ["--user"] : []),
      ]);
      await this.layout.activate(install, version, target.bun);
      await this.prune(install, [version, previous]);
      // Answer first (the ack, the control reply), then drain and leave.
      setTimeout(() => void this.daemon.stop(), 50);
      return "handed-over";
    } catch (error) {
      this.runners.reopen(Upgrader.UPGRADING_REASON);
      this.ledger.unfreeze();
      await this.failed(version, error);
      throw error;
    } finally {
      this.busy = false;
    }
  }

  protected async failed(version: string, error: unknown): Promise<void> {
    const reason = (
      error instanceof Error ? error.message : String(error)
    ).slice(0, 2000);
    this.log.error(`Upgrade to ${version} failed: ${reason}`);
    if (this.state.current.upgrade && !this.state.isFrozen) {
      await this.state.update((state) => {
        state.upgrade = undefined;
      });
    }
    this.link.send({
      type: "event",
      id: crypto.randomUUID(),
      kind: "upgrade-failed",
      at: this.dateTime.nowISOString(),
      data: { from: this.info.version, to: version, reason },
    });
  }

  /**
   * Remove every version but `keep`, and every Bun none of them pins.
   */
  public prune(
    install: InstallPaths,
    keep: Array<string | undefined>,
  ): Promise<void> {
    return this.installer.prune(install, keep);
  }
}
