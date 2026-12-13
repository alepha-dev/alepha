import { $inject } from "alepha";

import type { Machine } from "../entities/machines.ts";
import { type DashboardCardValue } from "../schemas/dashboardCardValueSchema.ts";
import { DashboardMetricCatalog } from "../schemas/DashboardMetricCatalog.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import {
  type DashboardMetricResolver,
  type DashboardResolvable,
} from "./DashboardMetricResolver.ts";
import { MachineMetrics } from "./MachineMetrics.ts";

/**
 * The Hosts card (#Q3781): the project's machines (#E205), the ones it is
 * home to and the ones lent to it, each with its state and when it was last
 * heard from. A row of a machine this project is home to links to its
 * console; a lent machine's console belongs to its home project, which the
 * reader may not be a member of, so that row links nowhere rather than to a
 * 403. Gated by `machine:read` in the catalogue.
 */
export class HostsMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "hosts";

  protected readonly catalog = $inject(DashboardMetricCatalog);
  protected readonly machineMetrics = $inject(MachineMetrics);

  async resolveAll(
    cards: DashboardResolvable[],
  ): Promise<
    Map<number, Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">>
  > {
    const out = new Map<
      number,
      Omit<DashboardCardValue, "cardId" | "ok" | "scopeNames">
    >();
    for (const entry of cards) {
      const project = entry.scope.projects[0];
      if (!project) {
        out.set(entry.card.id, { empty: "noData", detail: {} });
        continue;
      }
      const slug = project.slug ?? "";
      const onMachines = await this.machineMetrics.ofProject(project.id);
      if (onMachines.owned.length + onMachines.lent.length === 0) {
        out.set(entry.card.id, { empty: "noData", detail: {} });
        continue;
      }
      const machineRow = (machine: Machine, home: boolean) => {
        const online = this.machineMetrics.isOnline(machine);
        return {
          // By id: a machine's slug is unique only in its home project.
          id: `machine:${machine.id}`,
          title: machine.label ?? machine.slug,
          badge: online ? "online" : "offline",
          state: online ? ("ok" as const) : ("bad" as const),
          ...(machine.lastSeenAt ? { at: machine.lastSeenAt } : {}),
          ...(home && slug
            ? {
                link: {
                  route: "machine",
                  params: { projectSlug: slug, machineSlug: machine.slug },
                },
              }
            : {}),
        };
      };
      const rows = [
        ...onMachines.owned.map((machine) => machineRow(machine, true)),
        ...onMachines.lent.map((machine) => machineRow(machine, false)),
      ];
      out.set(entry.card.id, {
        value: rows.filter((it) => it.state === "ok").length,
        rows,
        detail: { hosts: rows.length },
        link: this.catalog.get(this.metric).link(entry.card.scope, {
          projectSlug: slug,
        }),
      });
    }
    return out;
  }
}
