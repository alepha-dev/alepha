import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { hostProjects } from "../entities/hostProjects.ts";
import { type Host, hosts } from "../entities/hosts.ts";
import type { Machine } from "../entities/machines.ts";
import { type DashboardCardValue } from "../schemas/dashboardCardValueSchema.ts";
import { DashboardMetricCatalog } from "../schemas/DashboardMetricCatalog.ts";
import { DashboardMetricRegistry } from "./DashboardMetricRegistry.ts";
import {
  type DashboardMetricResolver,
  type DashboardResolvable,
} from "./DashboardMetricResolver.ts";
import { HostService } from "./HostService.ts";
import { HostTypeRegistry } from "./HostTypeRegistry.ts";
import { MachineMetrics } from "./MachineMetrics.ts";

/**
 * The Hosts card (#Q3781): the project's hosts, the ones it is home to and
 * the ones lent to it, each with its state and when it was last heard from.
 *
 * Online is the host page's own rule (`HostService.isOnline`), never a
 * second one. A Cloudflare host never connects, so its state comes from its
 * credential (`HostTypeRegistry.credentialStatus`, #Q4920): valid reads
 * "connected" (`ok`), invalid reads "invalid" (`bad`), and `at` carries its
 * last credential check rather than `lastSeenAt`. A row of a Bay host this
 * project is home to links to its console; a lent host's console belongs to
 * its home project, which the reader may not be a member of, so that row
 * links nowhere rather than to a 403. Gated by `host:read` in the catalogue.
 */
export class HostsMetric implements DashboardMetricResolver {
  protected readonly dashboard = $inject(DashboardMetricRegistry);

  constructor() {
    this.dashboard.register(this);
  }

  readonly metric = "hosts";

  protected readonly catalog = $inject(DashboardMetricCatalog);
  protected readonly hostService = $inject(HostService);
  protected readonly hostTypes = $inject(HostTypeRegistry);
  protected readonly hosts = $repository(hosts);
  protected readonly loans = $repository(hostProjects);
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
      const [owned, grants, onMachines] = await Promise.all([
        this.hosts.findMany({
          where: { projectId: { eq: project.id } },
          orderBy: [{ column: "slug", direction: "asc" }],
        }),
        this.loans.findMany({ where: { projectId: { eq: project.id } } }),
        // The machines too (#Q5091): the TypeScript Bay, home or lent.
        this.machineMetrics.ofProject(project.id),
      ]);
      // A host homed here is usually lent here too: that grant is what
      // makes it a deploy target of its own project. It is listed once, as
      // a home host (#Q3821).
      const homed = new Set(owned.map((host) => host.id));
      const lentIds = grants
        .map((grant) => grant.hostId)
        .filter((id) => !homed.has(id));
      const lent = lentIds.length
        ? await this.hosts.findMany({
            where: { id: { inArray: lentIds } },
            orderBy: [{ column: "slug", direction: "asc" }],
          })
        : [];
      const machineCount = onMachines.owned.length + onMachines.lent.length;
      if (owned.length + lent.length + machineCount === 0) {
        out.set(entry.card.id, { empty: "noData", detail: {} });
        continue;
      }
      const row = (host: Host, home: boolean) => {
        if (host.type === "cloudflare") {
          const valid = this.hostTypes.credentialStatus(host) === "valid";
          return {
            id: host.slug,
            title: host.label ?? host.slug,
            badge: valid ? "connected" : "invalid",
            state: valid ? ("ok" as const) : ("bad" as const),
            ...(host.credentialCheckedAt
              ? { at: host.credentialCheckedAt }
              : {}),
          };
        }
        const online = this.hostService.isOnline(host);
        return {
          id: host.slug,
          title: host.label ?? host.slug,
          badge: online ? "online" : "offline",
          state: online ? ("ok" as const) : ("bad" as const),
          ...(host.lastSeenAt ? { at: host.lastSeenAt } : {}),
          ...(home && host.type === "bay" && slug
            ? {
                link: {
                  route: "bay",
                  params: { projectSlug: slug, hostSlug: host.slug },
                },
              }
            : {}),
        };
      };
      const machineRow = (machine: Machine, home: boolean) => {
        const online = this.machineMetrics.isOnline(machine);
        return {
          // By id: a machine's slug is unique only in its home project, and
          // a host of the same slug may sit beside it.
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
        ...owned.map((host) => row(host, true)),
        ...lent.map((host) => row(host, false)),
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
