import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { type Machine, machines } from "../entities/machines.ts";
import { ProjectEventCatalog } from "./ProjectEventCatalog.ts";
import { ProjectEventFilters } from "./ProjectEventFilters.ts";

/**
 * The `machine.*` project events (#Q4947): a machine goes offline, comes
 * back, outlives its time to live, has a watched systemd unit fail and
 * recover, or crosses a disk or memory threshold. A filter narrows each to
 * one machine of the project.
 *
 * Read under `machine:read` (#Q4951).
 */
export class MachineProjectEvents {
  public static readonly PERMISSION = "machine:read";

  protected static readonly TITLES: Record<string, string> = {
    "machine.expired": "is past its time to live",
    "machine.offline": "is offline",
    "machine.online": "is back online",
    "machine.unit_failed": "has a watched unit that failed",
    "machine.unit_recovered": "has a watched unit running again",
    "machine.resource_high": "is over a resource threshold",
    "machine.resource_ok": "is back under a resource threshold",
  };
  protected static readonly TEXTS: Record<string, string> = {
    "machine.expired": "Its time to live ran out.",
    "machine.offline": "It stopped reporting past its grace period.",
    "machine.online": "It is reporting again.",
    "machine.unit_failed": "A systemd unit the machine watches stopped.",
    "machine.unit_recovered": "The unit that failed is active again.",
    "machine.resource_high":
      "Free some room, or raise the threshold in the machine's settings.",
    "machine.resource_ok": "The reading is back under the threshold.",
  };
  protected readonly catalog = $inject(ProjectEventCatalog);
  protected readonly filters = $inject(ProjectEventFilters);
  protected readonly machines = $repository(machines);

  constructor() {
    this.filters.register("machine", async (projectId) =>
      (
        await this.machines.findMany({
          where: { projectId: { eq: projectId } },
          orderBy: "slug",
          limit: 500,
        })
      ).map((machine) => ({
        value: machine.id,
        label: machine.label ?? machine.slug,
      })),
    );
    const title = (name: string) => (it: Record<string, unknown>) =>
      `${typeof it.machine === "string" ? it.machine : ""} ${MachineProjectEvents.TITLES[name]}`;
    const common = {
      // Grouped with the hosts on the Notifications page: machines replace
      // them, and the group keeps its name until #Q4968 retires hosts.
      resource: "hosts",
      subject: "machine",
      permission: MachineProjectEvents.PERMISSION,
      filter: { field: "machine_id", resource: "machine" },
    } as const;

    for (const [name, label, badge] of [
      [
        "machine.expired",
        "Machine past its TTL",
        { tone: "warning", label: "Host expired" },
      ],
      [
        "machine.offline",
        "Machine offline",
        { tone: "error", label: "Host offline" },
      ],
      [
        "machine.online",
        "Machine back online",
        { tone: "success", label: "Host online" },
      ],
    ] as const)
      this.catalog.register({
        ...common,
        name,
        label,
        badge,
        fields: {
          machine_id: "text",
          machine: "text",
          state: "text",
          since: "text",
        },
        message: (it) => ({
          title: title(name)(it),
          text: MachineProjectEvents.TEXTS[name],
        }),
      });
    for (const [name, label, badge] of [
      [
        "machine.unit_failed",
        "Watched unit failed on a machine",
        { tone: "error", label: "Unit failed" },
      ],
      [
        "machine.unit_recovered",
        "Watched unit recovered on a machine",
        { tone: "success", label: "Recovered" },
      ],
    ] as const)
      this.catalog.register({
        ...common,
        name,
        label,
        badge,
        fields: {
          machine_id: "text",
          machine: "text",
          unit: "text",
          state: "text",
          since: "text",
        },
        message: (it) => ({
          title: title(name)(it),
          text: `${typeof it.unit === "string" && it.unit ? `${it.unit}: ` : ""}${MachineProjectEvents.TEXTS[name]}`,
        }),
      });
    for (const [name, label, badge] of [
      [
        "machine.resource_high",
        "Machine over a resource threshold",
        { tone: "warning", label: "Resource high" },
      ],
      [
        "machine.resource_ok",
        "Machine back under a resource threshold",
        { tone: "success", label: "Recovered" },
      ],
    ] as const)
      this.catalog.register({
        ...common,
        name,
        label,
        badge,
        fields: {
          machine_id: "text",
          machine: "text",
          resource: "text",
          percent: "number",
          limit: "number",
          since: "text",
        },
        message: (it) => ({
          title: title(name)(it),
          text:
            typeof it.resource === "string" &&
            typeof it.percent === "number" &&
            typeof it.limit === "number"
              ? `${it.resource} ${it.percent}% (limit ${it.limit}%). ${MachineProjectEvents.TEXTS[name]}`
              : MachineProjectEvents.TEXTS[name],
        }),
      });
  }

  /**
   * The fields every `machine.*` event carries, as data: the machine's id
   * and slug, the state (the part of the name after the dot), since when,
   * and a link.
   */
  public fields(
    project: { id: number; slug?: string | null; title: string },
    machine: Machine,
    state: string,
    since: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const home = project.slug || `project-${project.id}`;
    return {
      project: project.title,
      title: machine.slug,
      machine_id: machine.id,
      machine: machine.slug,
      state,
      since,
      url: `/${home}/settings/machines/${machine.slug}`,
      ...extra,
    };
  }
}
