import { $inject } from "alepha";

import { type DashboardCardValue } from "../schemas/dashboardCardValueSchema.ts";
import type { HostUnitsCardFilters } from "../schemas/hostUnitsCardFiltersSchema.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import {
  type DashboardMetricResolver,
  type DashboardResolvable,
} from "./DashboardMetricResolver.ts";
import { MachineMetrics } from "./MachineMetrics.ts";

type CardValue = Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">;

/**
 * `hostUnits` (#Q4425): the systemd units a machine watches (#E205), as it
 * last read them, one status pill each. Green `active`, red `failed` or missing,
 * amber in between (a restart or a deploy under way). The value is how many
 * are active.
 */
export class HostUnitsMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "hostUnits";

  protected readonly machineMetrics = $inject(MachineMetrics);

  async resolveAll(
    cards: DashboardResolvable[],
  ): Promise<Map<number, CardValue>> {
    const out = new Map<number, CardValue>();
    for (const entry of cards) {
      out.set(entry.card.id, await this.resolve(entry));
    }
    return out;
  }

  protected async resolve(entry: DashboardResolvable): Promise<CardValue> {
    const project = entry.scope.projects[0];
    if (!project) return { empty: "noData", detail: {} };
    return await this.resolveMachine(
      entry,
      entry.filters as HostUnitsCardFilters,
    );
  }

  /**
   * The card on a machine (#Q5091): the units its configuration watches
   * (`metrics.units`), each in the state its last `unit.changed` reported.
   * A unit that never changed since it was watched reads as unknown.
   */
  protected async resolveMachine(
    entry: DashboardResolvable,
    filters: HostUnitsCardFilters,
  ): Promise<CardValue> {
    const project = entry.scope.projects[0];
    if (!project) return { empty: "noData", detail: {} };
    const machine = await this.machineMetrics.pick(project.id, filters.host);
    if (!machine) return { empty: "noData", detail: {} };
    const units = await this.machineMetrics.units(machine);
    if (units.length === 0) {
      return { empty: "noData", detail: { host: machine.slug } };
    }
    const slug = project.slug ?? "";
    const link = slug
      ? {
          route: "machine",
          params: { projectSlug: slug, machineSlug: machine.slug },
        }
      : undefined;
    const rows = units.map((unit) => ({
      id: unit.name,
      title: unit.name,
      meta: unit.state ?? "unknown",
      ...(unit.since ? { at: unit.since } : {}),
      state:
        unit.state === "active"
          ? ("ok" as const)
          : unit.state === "failed" || unit.state === "not-found"
            ? ("bad" as const)
            : ("warn" as const),
      ...(link ? { link } : {}),
    }));
    return {
      value: rows.filter((row) => row.state === "ok").length,
      rows,
      detail: { host: machine.slug, units: rows.length },
      ...(link ? { link } : {}),
    };
  }
}
