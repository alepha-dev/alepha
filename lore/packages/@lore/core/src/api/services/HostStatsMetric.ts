import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";

import { type DashboardCardValue } from "../schemas/dashboardCardValueSchema.ts";
import type { HostStatsCardFilters } from "../schemas/hostStatsCardFiltersSchema.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import {
  type DashboardMetricResolver,
  type DashboardResolvable,
} from "./DashboardMetricResolver.ts";
import { MachineMetrics } from "./MachineMetrics.ts";

type CardValue = Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">;

/**
 * `hostStats` (#Q4425): one machine's CPU, memory, disk or load (#E205), its
 * current reading over a chart of daily means for the board's window.
 */
export class HostStatsMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "hostStats";

  protected readonly dateTime = $inject(DateTimeProvider);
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
      entry.filters as HostStatsCardFilters,
    );
  }

  /**
   * The card on a machine (#Q5091): the current reading on its row, and
   * the daily means of its `machine_gauges` series (#Q5310). A machine
   * always collects, so a series only stops where its frames do.
   */
  protected async resolveMachine(
    entry: DashboardResolvable,
    filters: HostStatsCardFilters,
  ): Promise<CardValue> {
    const project = entry.scope.projects[0];
    if (!project) return { empty: "noData", detail: {} };
    const machine = await this.machineMetrics.pick(project.id, filters.host);
    if (!machine) return { empty: "noData", detail: {} };
    const measure = filters.measure ?? "cpu";
    const gauge = (
      {
        cpu: "cpu.percent",
        memory: "memory.percent",
        disk: "disk.percent",
        load: "load.1",
      } as const
    )[measure];
    const since = new Date(
      this.dateTime.nowMillis() - entry.windowDays * 24 * 3600_000,
    ).toISOString();
    const last = this.machineMetrics.lastGauges(machine);
    const { series, estimated } = await this.machineMetrics.dailyMeans(
      machine.id,
      gauge,
      since,
    );
    const current = last?.gauges[gauge];
    if (current === undefined && series.length === 0) {
      return { empty: "noData", detail: { host: machine.slug, measure } };
    }
    const slug = project.slug ?? "";
    return {
      ...(current === undefined
        ? {}
        : { value: Math.round(current * 100) / 100 }),
      ...(measure === "load" ? {} : { unit: "percent" as const }),
      series,
      // The chart's means come from a sample on Analytics Engine (#Q5310).
      ...(estimated ? { estimated: true } : {}),
      detail: {
        host: machine.slug,
        measure,
        subtitle: measure,
        collecting: true,
      },
      ...(slug
        ? {
            link: {
              route: "machine",
              params: { projectSlug: slug, machineSlug: machine.slug },
            },
          }
        : {}),
    };
  }
}
