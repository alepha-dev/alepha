import { $inject } from "alepha";
import { $repository } from "alepha/orm";

import { machineEvents } from "../entities/machineEvents.ts";
import { machineInventories } from "../entities/machineInventories.ts";
import { machineProjects } from "../entities/machineProjects.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { MachineGaugeSeries } from "./MachineGaugeSeries.ts";
import { MachineService } from "./MachineService.ts";

type Tree = Record<string, any>;

/**
 * What the host tiles read of machines (#Q5091): the TypeScript Bay reports
 * through its own tables (`machine_inventories`, `machine_events`), its
 * current reading on its row and its gauges' series in `machine_gauges`
 * (#Q5310), so each tile asks here beside its host query. One
 * place, so the five tiles read one shape.
 */
export class MachineMetrics {
  protected readonly machines = $repository(machines);
  protected readonly loans = $repository(machineProjects);
  protected readonly inventories = $repository(machineInventories);
  protected readonly events = $repository(machineEvents);
  protected readonly service = $inject(MachineService);
  protected readonly series = $inject(MachineGaugeSeries);

  /**
   * The machines a project is home to, and those lent to it (home ones
   * listed once, as home), each by slug.
   */
  async ofProject(
    projectId: number,
  ): Promise<{ owned: Machine[]; lent: Machine[] }> {
    const [owned, loans] = await Promise.all([
      this.machines.findMany({
        where: { projectId: { eq: projectId } },
        orderBy: [{ column: "slug", direction: "asc" }],
      }),
      this.loans.findMany({ where: { projectId: { eq: projectId } } }),
    ]);
    const homed = new Set(owned.map((it) => it.id));
    const ids = loans.map((it) => it.machineId).filter((id) => !homed.has(id));
    const lent = ids.length
      ? await this.machines.findMany({
          where: { id: { inArray: ids } },
          orderBy: [{ column: "slug", direction: "asc" }],
        })
      : [];
    return { owned, lent };
  }

  /**
   * The machine a host tile names, by slug; the first by slug without one.
   * The project's own come first, then those lent to it (#Q5109): a
   * borrower sees a lent machine's readings in its console already
   * (`MachineConsoleService.find`), so its tiles read them too.
   */
  async pick(projectId: number, slug?: string): Promise<Machine | undefined> {
    const [own] = await this.machines.findMany({
      where: {
        projectId: { eq: projectId },
        ...(slug ? { slug: { eq: slug } } : {}),
      },
      orderBy: [{ column: "slug", direction: "asc" }],
      limit: 1,
    });
    if (own) return own;
    const { lent } = await this.ofProject(projectId);
    return slug ? lent.find((it) => it.slug === slug) : lent[0];
  }

  isOnline(machine: Machine): boolean {
    return this.service.isOnline(machine);
  }

  /**
   * The machine's current reading (`cpu.percent`, `memory.percent`,
   * `disk.percent`, `load.1`, ...), from its row (#Q5310); undefined when
   * it never sent any.
   */
  lastGauges(
    machine: Machine,
  ): { at: string; gauges: Record<string, number> } | undefined {
    return machine.gauges && machine.gaugesAt
      ? { at: machine.gaugesAt, gauges: machine.gauges }
      : undefined;
  }

  /**
   * One gauge's daily means since `since`, oldest first, from the
   * `machine_gauges` series (#Q5310), and whether they are estimated. Means
   * only: sum only while Lore runs on Workers (Analytics Engine samples);
   * min, max and last come back with #Q5311.
   */
  dailyMeans(
    machineId: string,
    gauge: string,
    since: string,
  ): Promise<{
    series: Array<{ at: string; value: number }>;
    estimated: boolean;
  }> {
    return this.series.dailyMeans(machineId, gauge, since);
  }

  /**
   * The units the machine watches (`metrics.units` in the configuration
   * Lore holds), each with the state its last `unit.changed` event
   * reported: undefined until one did.
   */
  async units(
    machine: Machine,
  ): Promise<Array<{ name: string; state?: string; since?: string }>> {
    const watched = (machine.config as Tree | undefined)?.metrics?.units;
    const names: string[] = Array.isArray(watched)
      ? watched.filter((it): it is string => typeof it === "string")
      : [];
    if (names.length === 0) return [];
    const events = await this.events.findMany({
      where: {
        machineId: { eq: machine.id },
        kind: { eq: "unit.changed" },
      },
      orderBy: [{ column: "at", direction: "desc" }],
      limit: 500,
    });
    return names.map((name) => {
      const last = events.find((it) => it.data?.unit === name);
      const to = typeof last?.data?.to === "string" ? last.data.to : undefined;
      return {
        name,
        ...(to ? { state: to } : {}),
        ...(last ? { since: last.at } : {}),
      };
    });
  }

  /**
   * The certificates Caddy holds on the machine, as its last inventory
   * reported them (the `ingress` part, caddy mode only).
   */
  async certificates(
    machineId: string,
  ): Promise<Array<{ domain: string; notAfter: string; issuer?: string }>> {
    const [row] = await this.inventories.findMany({
      where: { machineId: { eq: machineId } },
      orderBy: [{ column: "at", direction: "desc" }],
      limit: 1,
    });
    const certs = (row?.data as Tree | undefined)?.ingress?.certs;
    if (!Array.isArray(certs)) return [];
    return (certs as Tree[]).flatMap((it) =>
      typeof it.domain === "string" && typeof it.notAfter === "string"
        ? [
            {
              domain: it.domain,
              notAfter: it.notAfter,
              ...(typeof it.issuer === "string" ? { issuer: it.issuer } : {}),
            },
          ]
        : [],
    );
  }
}
