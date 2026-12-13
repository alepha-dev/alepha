import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import type {
  MachineEventFrame,
  MachineStatsFrame,
} from "../../machine/schemas/machineFrameSchemas.ts";
import { machineEvents } from "../entities/machineEvents.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { projects } from "../entities/projects.ts";
import { LoreDatabase } from "./LoreDatabase.ts";
import { MachineProjectEvents } from "./MachineProjectEvents.ts";
import { ProjectEvents } from "./ProjectEvents.ts";

/**
 * The project events a machine's own frames raise (#Q4947).
 *
 * **Watched units.** Bay reports each change of a watched systemd unit as a
 * `unit.changed` event (`{ unit, from, to }`). `machine.unit_failed` when it
 * goes `failed` or `not-found`; `machine.unit_recovered` when it is `active`
 * again after one of those (a plain restart raises nothing). Called only for
 * an event the store kept, so a frame sent twice raises once.
 *
 * **Thresholds.** A machine may set `alertDiskPercent` and
 * `alertMemoryPercent`. A reading at or above one raises
 * `machine.resource_high` once; the alert stays on the row
 * (`resourceAlerts`) until a reading falls {@link HYSTERESIS} points under
 * the limit, which raises `machine.resource_ok`.
 */
export class MachineAlerts {
  public static readonly FAILED = ["failed", "not-found"];
  public static readonly HYSTERESIS = 5;
  protected static readonly LOOKBACK = 100;

  protected readonly database = $inject(LoreDatabase);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly projectEvents = $inject(ProjectEvents);
  protected readonly definitions = $inject(MachineProjectEvents);
  protected readonly machines = $repository(machines);
  protected readonly events = $repository(machineEvents);
  protected readonly projects = $repository(projects);

  public async unitChanged(
    machine: Machine,
    frame: MachineEventFrame,
  ): Promise<void> {
    if (frame.kind !== "unit.changed") return;
    const unit = typeof frame.data?.unit === "string" ? frame.data.unit : "";
    const to = typeof frame.data?.to === "string" ? frame.data.to : "";
    if (!unit || !to) return;
    if (MachineAlerts.FAILED.includes(to)) {
      await this.emit(machine, "machine.unit_failed", to, frame.at, { unit });
      return;
    }
    if (
      to === "active" &&
      (await this.failedSinceActive(machine, unit, frame))
    ) {
      await this.emit(machine, "machine.unit_recovered", to, frame.at, {
        unit,
      });
    }
  }

  public async stats(
    machine: Machine,
    frame: MachineStatsFrame,
  ): Promise<void> {
    const readings = {
      disk: {
        value: frame.gauges["disk.percent"],
        limit: machine.alertDiskPercent,
      },
      memory: {
        value: frame.gauges["memory.percent"],
        limit: machine.alertMemoryPercent,
      },
    };
    const alerts = { ...machine.resourceAlerts };
    let changed = false;
    for (const resource of ["disk", "memory"] as const) {
      const { value, limit } = readings[resource];
      const raised = alerts[resource];
      if (limit === undefined || limit === null) {
        if (raised) {
          delete alerts[resource];
          changed = true;
        }
        continue;
      }
      if (typeof value !== "number") continue;
      const percent = Math.round(value);
      if (!raised && value >= limit) {
        const since = this.dateTime.nowISOString();
        alerts[resource] = since;
        changed = true;
        await this.emit(machine, "machine.resource_high", "high", since, {
          resource,
          percent,
          limit,
        });
      } else if (raised && value < limit - MachineAlerts.HYSTERESIS) {
        delete alerts[resource];
        changed = true;
        await this.emit(machine, "machine.resource_ok", "ok", raised, {
          resource,
          percent,
          limit,
        });
      }
    }
    if (changed) {
      await this.machines.updateById(machine.id, { resourceAlerts: alerts });
    }
  }

  protected async failedSinceActive(
    machine: Machine,
    unit: string,
    frame: MachineEventFrame,
  ): Promise<boolean> {
    const earlier = await this.events.findMany({
      where: {
        machineId: { eq: machine.id },
        kind: { eq: "unit.changed" },
        at: { lte: frame.at },
      },
      orderBy: [{ column: "at", direction: "desc" }],
      limit: MachineAlerts.LOOKBACK,
    });
    for (const event of earlier) {
      if (event.eventId === frame.id) continue;
      const data = (event.data ?? {}) as Record<string, unknown>;
      if (data.unit !== unit) continue;
      const to = typeof data.to === "string" ? data.to : "";
      if (MachineAlerts.FAILED.includes(to)) return true;
      if (to === "active") return false;
    }
    return false;
  }

  protected async emit(
    machine: Machine,
    name: string,
    state: string,
    since: string,
    extra: Record<string, unknown>,
  ): Promise<void> {
    const project = await this.projects.getById(machine.projectId);
    const recorded = await this.projectEvents.emit({
      projectId: project.id,
      name,
      subjectId: machine.id,
      fields: this.definitions.fields(project, machine, state, since, extra),
    });
    await this.database.batch(recorded.statements);
    await recorded.committed();
  }
}
