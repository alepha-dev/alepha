import { $hook, $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { BayDaemon } from "../daemon/BayDaemon.ts";
import { MachineInventory } from "../link/MachineInventory.ts";
import { BayDoctor, type DoctorCheck, type DoctorResult } from "./BayDoctor.ts";

/** One line of the inventory's `doctor` part. */
export interface DoctorWarning {
  check: string;
  module: string;
  level: "warn" | "fail";
  line: string;
}

/**
 * The doctor's warnings in the inventory (#Q5280): what `bay doctor` would
 * print at `warn` or `fail`, so Lore shows a machine's health without an
 * ssh session. Each check's result is cached, never run on every frame,
 * and a check that probes the network keeps its own last result longer.
 * An empty `checks` is a healthy Bay; no part at all is an older one.
 */
export class DoctorInventory {
  /** A local check's result is kept this long before it runs again. */
  public static readonly TTL_MILLIS = 10 * 60_000;

  /** A check that reaches past the machine keeps its result this long. */
  public static readonly NETWORK_TTL_MILLIS = 6 * 60 * 60_000;

  protected readonly doctor = $inject(BayDoctor);
  protected readonly inventory = $inject(MachineInventory);
  protected readonly daemon = $inject(BayDaemon);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly cache = new Map<
    string,
    { at: number; result: DoctorResult }
  >();

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.inventory.register("doctor", () => this.part());
    },
  });

  public async part(): Promise<{ checks: DoctorWarning[] }> {
    const checks: DoctorWarning[] = [];
    for (const check of this.doctor.list()) {
      const result = await this.result(check);
      if (result.status !== "warn" && result.status !== "fail") continue;
      checks.push({
        check: check.name,
        module: BayDoctor.module(check),
        level: result.status,
        line: BayDoctor.line({ name: check.name, ...result }),
      });
    }
    return { checks };
  }

  protected async result(check: DoctorCheck): Promise<DoctorResult> {
    const ttl = check.network
      ? DoctorInventory.NETWORK_TTL_MILLIS
      : DoctorInventory.TTL_MILLIS;
    const cached = this.cache.get(check.name);
    if (cached && this.dateTime.nowMillis() - cached.at < ttl)
      return cached.result;
    // On the daemon's own paths: a check never reads another Bay's config,
    // nor resets the one this daemon runs on.
    const result = await this.doctor.runOne(check, {
      paths: this.daemon.pathSet,
    });
    this.cache.set(check.name, { at: this.dateTime.nowMillis(), result });
    return result;
  }
}
