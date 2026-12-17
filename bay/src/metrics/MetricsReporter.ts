import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";

import { ConfigStore } from "../config/ConfigStore.ts";
import { parseDuration } from "../config/duration.ts";
import { StateStore } from "../config/StateStore.ts";
import type { BayPathSet } from "../core/BayPaths.ts";
import { ServiceManager } from "../core/ServiceManager.ts";
import { BayDaemon } from "../daemon/BayDaemon.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { MachineLink } from "../link/MachineLink.ts";
import { HostGauges } from "./HostGauges.ts";
import { UnitWatcher, unitChanges } from "./UnitWatcher.ts";

/**
 * The `metrics` module: every `metrics:interval` (1m by default) it sends
 * the machine's gauges as a `stats` frame, its inventory on start and every
 * six hours, and polls the systemd units `metrics:units` names, reporting
 * each change of state as a `unit.changed` event (spooled while the link is
 * down; stats are not, a later reading replaces them).
 *
 * `bay set metrics false` stops it at once, and a new interval or unit list
 * applies on the next tick: the module reconciles on every config change.
 */
export class MetricsReporter {
  public static readonly INVENTORY_EVERY_MILLIS = 6 * 3_600_000;

  /** Units are polled at least this often, whatever the stats interval. */
  public static readonly UNITS_EVERY_MILLIS = 30_000;

  protected readonly log = $logger();
  protected readonly daemon = $inject(BayDaemon);
  protected readonly config = $inject(ConfigStore);
  protected readonly state = $inject(StateStore);
  protected readonly link = $inject(MachineLink);
  protected readonly gauges = $inject(HostGauges);
  protected readonly watcher = $inject(UnitWatcher);
  protected readonly services = $inject(ServiceManager);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected paths?: BayPathSet;
  protected statsTimer?: ReturnType<typeof setInterval>;
  protected unitsTimer?: ReturnType<typeof setInterval>;
  protected interval?: number;

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.inventory.register("host", () => this.gauges.inventory());
      this.daemon.register({
        name: "metrics",
        start: ({ paths }) => {
          this.paths = paths;
          this.reconcile();
        },
        stop: () => this.halt(),
      });
      this.config.onChange(() => {
        if (this.paths) this.reconcile();
      });
    },
  });

  /** The units to watch, as Lore sends them: a bare name is a `.service`. */
  public units(): string[] {
    return this.watcher.units(this.config.current.metrics.units);
  }

  protected reconcile(): void {
    const { enabled, interval } = this.config.current.metrics;
    const every = parseDuration(interval) ?? 60_000;
    if (!enabled) {
      this.halt();
      return;
    }
    if (this.statsTimer && this.interval === every) return;
    this.halt();
    this.interval = every;
    this.statsTimer = setInterval(() => void this.tick(), every);
    this.unitsTimer = setInterval(
      () => void this.pollUnits(),
      Math.min(every, MetricsReporter.UNITS_EVERY_MILLIS),
    );
    void this.tick();
    void this.pollUnits();
  }

  protected halt(): void {
    if (this.statsTimer) clearInterval(this.statsTimer);
    if (this.unitsTimer) clearInterval(this.unitsTimer);
    this.statsTimer = undefined;
    this.unitsTimer = undefined;
    this.interval = undefined;
  }

  /** One reading: the gauges, and the inventory when it is due. */
  public async tick(): Promise<void> {
    try {
      const at = this.dateTime.nowISOString();
      const gauges = await this.gauges.read(
        this.config.current.apps.dataDir ?? "/",
      );
      this.link.send({ type: "stats", at, gauges });

      const last = this.state.current.metrics.inventoryAt;
      if (
        this.link.connected &&
        (!last ||
          this.dateTime.nowMillis() - Date.parse(last) >=
            MetricsReporter.INVENTORY_EVERY_MILLIS)
      ) {
        await this.inventory.send(at);
        if (this.link.connected) {
          await this.state.update((state) => {
            state.metrics.inventoryAt = at;
          });
        }
      }
    } catch (error) {
      this.log.warn("Reading the machine's gauges failed", { error });
    }
  }

  /** Poll the watched units and report what changed since the last poll. */
  public async pollUnits(): Promise<void> {
    if (!this.paths || this.services.supervisor() !== "systemd") return;
    const units = this.units();
    const previous = this.state.current.metrics.units;
    if (units.length === 0) {
      if (Object.keys(previous).length > 0) {
        await this.state.update((state) => {
          state.metrics.units = {};
        });
      }
      return;
    }
    try {
      const current = await this.watcher.read(units, this.paths.mode);
      const changes = unitChanges(previous, current);
      const at = this.dateTime.nowISOString();
      for (const change of changes) {
        this.link.send({
          type: "event",
          id: crypto.randomUUID(),
          kind: "unit.changed",
          at,
          data: { ...change },
        });
      }
      if (
        changes.length > 0 ||
        Object.keys(previous).length !== Object.keys(current).length
      ) {
        await this.state.update((state) => {
          state.metrics.units = current;
        });
      }
    } catch (error) {
      this.log.warn("Reading the watched units failed", { error });
    }
  }
}
