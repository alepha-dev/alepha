import { realpathSync } from "node:fs";
import { sep } from "node:path";

import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";
import { StateStore } from "../config/StateStore.ts";
import { BayInfo } from "../core/BayInfo.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { LedgerBusy } from "../daemon/Ledger.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { InstallLayout } from "./InstallLayout.ts";
import { UpgradeMemory } from "./UpgradeMemory.ts";
import { Upgrader } from "./Upgrader.ts";
import { VersionInstaller } from "./VersionInstaller.ts";

/**
 * Bay upgrading itself with nobody asking (#Q6578), unless `upgrade:auto` is
 * false.
 *
 * **Linked to Lore**, this only reports what applies here (`auto`, `channel`)
 * in the inventory, and Lore sends the `upgrade` command: it holds the job
 * queue, and keeps a Bay from running ahead of its Lore. So a linked Bay
 * never reads the registry for itself, even while Lore is unreachable.
 *
 * **With no Lore link**, it reads its channel's newest version from the
 * registry's dist-tags, about once an hour, and upgrades when it is behind:
 * `latest` (the last release) on `stable`; on `latest`, the newer of that and
 * `main`, the build of the last push. npm's `latest` tag is the release one:
 * the channel's name and the tag's are not the same thing.
 *
 * A Bay that does not run from its install folder (a checkout, a spec) is
 * never upgraded by itself, and reports `auto` as false: its version is the
 * one of `main`'s `package.json`, which is behind every release.
 */
export class AutoUpgrade {
  public static readonly INTERVAL_MILLIS = 60 * 60_000;
  /** Spread over this much more, so machines do not all ask at once. */
  public static readonly JITTER_MILLIS = 10 * 60_000;
  /** The soonest a check runs after a start. */
  public static readonly FIRST_MILLIS = 60_000;

  /** The dist-tag CI moves to every push's build. */
  public static readonly LATEST_TAG = "main";
  public static readonly STABLE_TAG = "latest";

  protected readonly log = $logger();
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly info = $inject(BayInfo);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly layout = $inject(InstallLayout);
  protected readonly installer = $inject(VersionInstaller);
  protected readonly memory = $inject(UpgradeMemory);
  protected readonly upgrader = $inject(Upgrader);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected paths?: BayPathSet;
  protected timer?: ReturnType<typeof setTimeout>;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.inventory.register("upgrade", async () => ({
        auto: this.enabled,
        channel: this.config.current.upgrade.channel,
      }));

      // Lore acts on what the inventory says: turned off, or moved to another
      // channel, it is told at once, not at the next inventory (#Q6580).
      this.config.onChange((next, previous) => {
        if (
          !this.paths ||
          !this.linked ||
          (next.upgrade.auto === previous?.upgrade.auto &&
            next.upgrade.channel === previous?.upgrade.channel)
        ) {
          return;
        }
        void this.inventory
          .send()
          .catch((error) =>
            this.log.warn("Could not send the inventory", { error }),
          );
      });

      this.daemon.register({
        name: "auto-upgrade",
        start: async ({ paths }) => {
          this.paths = paths;
          await this.memory.started(this.info.version);
          if (!this.linked && this.state.current.upgrade) {
            // Lore is told how it went on the first welcome; with no Lore,
            // nothing else reads it.
            await this.state.update((state) => {
              state.upgrade = undefined;
            });
          }
          this.schedule();
        },
        stop: () => {
          clearTimeout(this.timer);
          this.timer = undefined;
          this.paths = undefined;
        },
      });
    },
  });

  /** Whether this machine upgrades itself, as it reports it to Lore. */
  public get enabled(): boolean {
    return this.config.current.upgrade.auto && this.installed();
  }

  protected get linked(): boolean {
    const { url, token } = this.config.current.lore;
    return Boolean(url && token);
  }

  /**
   * Whether this process runs from the folder `bay install` fills.
   */
  protected installed(entry: string = Bun.main): boolean {
    const mode = (this.paths ?? this.daemon.pathSet)?.mode;
    if (!mode) return false;
    try {
      const root = realpathSync(this.layout.resolve(mode).root);
      return realpathSync(entry).startsWith(root + sep);
    } catch {
      return false;
    }
  }

  /** At most hourly, whatever restarts in between. */
  protected schedule(): void {
    const last = Date.parse(this.state.current.autoUpgrade.checkedAt ?? "");
    const due = Number.isNaN(last)
      ? 0
      : last + AutoUpgrade.INTERVAL_MILLIS - this.dateTime.nowMillis();
    this.timer = setTimeout(
      () => {
        void this.check()
          .catch((error) =>
            this.log.warn("Could not check for a new Bay", { error }),
          )
          .finally(() => {
            if (this.paths) this.schedule();
          });
      },
      Math.max(AutoUpgrade.FIRST_MILLIS, due) +
        Math.random() * AutoUpgrade.JITTER_MILLIS,
    );
    this.timer.unref();
  }

  /**
   * Upgrade to the channel's newest version when this Bay is behind it, and
   * answer the version it went for.
   */
  public async check(): Promise<string | undefined> {
    await this.state.update((state) => {
      state.autoUpgrade.checkedAt = this.dateTime.nowISOString();
    });
    if (this.linked || !this.enabled) return undefined;
    const target = await this.target();
    if (
      !target ||
      Bun.semver.order(target, this.info.version) <= 0 ||
      this.memory.skips(target)
    ) {
      return undefined;
    }
    try {
      this.log.info(`Bay ${target} is out: upgrading`);
      await this.upgrader.upgrade(target, { onlyIdle: true });
    } catch (error) {
      if (!(error instanceof LedgerBusy)) throw error;
      this.log.info(`Not upgrading to ${target} now: ${error.message}`);
      return undefined;
    }
    return target;
  }

  protected async target(): Promise<string | undefined> {
    const release = await this.installer.tagged(AutoUpgrade.STABLE_TAG);
    const stable =
      release && VersionInstaller.EXACT_VERSION.test(release)
        ? release
        : undefined;
    if (this.config.current.upgrade.channel !== "latest") return stable;
    const build = await this.installer.tagged(AutoUpgrade.LATEST_TAG);
    if (!build || !VersionInstaller.BAY_VERSION.test(build)) return stable;
    return stable && Bun.semver.order(stable, build) > 0 ? stable : build;
  }
}
