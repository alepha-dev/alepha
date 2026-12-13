import { $inject } from "alepha";
import { $job } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { ConflictError } from "alepha/server";

import { type Machine, machines } from "../entities/machines.ts";
import { projects } from "../entities/projects.ts";
import { MachineProjectEvents } from "../services/MachineProjectEvents.ts";
import { MachineService } from "../services/MachineService.ts";
import { SourceRepository } from "../services/SourceRepository.ts";

/**
 * The machine sweeps (#Q4947), as the host ones (#Q3733, #Q3627) did them:
 *
 * - **offline / online**: `machine.offline` once per outage, when a machine
 *   has been gone past {@link GRACE_MS} (a Bay restart or upgrade reconnects
 *   in seconds and pages nobody), and `machine.online` when it is back.
 * - **expired**: `machine.expired` once, when a machine is past its time to
 *   live. Deletes and stops nothing. An expired machine is not also reported
 *   offline: going away is what its TTL said it would do.
 *
 * ⚠️ The claim IS the update: `offlineSince` and `notifiedExpiredAt` are set
 * by the guarded UPDATE that records the event, so two sweeps racing never
 * raise one twice, and a machine that reconnects between the read and the
 * write (`connectedAt` changed) is never reported offline.
 */
export class MachineAlertJobs {
  public static readonly GRACE_MS = 5 * 60 * 1000;

  protected readonly definitions = $inject(MachineProjectEvents);
  protected readonly log = $logger();
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly machines = $repository(machines);
  protected readonly projects = $repository(projects);
  protected readonly sources = $inject(SourceRepository.of(machines));
  protected readonly service = $inject(MachineService);

  public readonly notifyOffline = $job({
    name: "machines.notify-offline",
    description:
      "Raises machine.offline once per outage for a machine gone past its grace period, and machine.online when it is back.",
    cron: "* * * * *",
    timeout: [60, "seconds"],
    retry: { retries: 2 },
    handler: async () => {
      await this.sweepOffline();
    },
  });

  public readonly notifyExpired = $job({
    name: "machines.notify-expired",
    description:
      "Raises machine.expired, once, for a machine past its time to live. Stops and deletes nothing.",
    cron: "*/10 * * * *",
    timeout: [60, "seconds"],
    retry: { retries: 2 },
    handler: async () => {
      await this.sweepExpired();
    },
  });

  public async sweepOffline(): Promise<{ offline: number; online: number }> {
    const now = this.dateTime.nowMillis();
    const rows = await this.machines.findMany({
      where: { connectedAt: { isNotNull: true } },
      limit: 1000,
    });
    const raised = { offline: 0, online: 0 };
    for (const machine of rows) {
      const online = this.service.isOnline(machine, now);
      if (machine.offlineSince) {
        if (
          online &&
          (await this.raise(
            machine,
            { offlineSince: { eq: machine.offlineSince } },
            { offlineSince: null },
            "online",
            machine.offlineSince,
          ))
        )
          raised.online++;
        continue;
      }
      if (online) continue;
      if (machine.expiresAt && Date.parse(machine.expiresAt) <= now) continue;
      const since = this.service.offlineSince(machine);
      if (now - Date.parse(since) < MachineAlertJobs.GRACE_MS) continue;
      if (
        await this.raise(
          machine,
          { offlineSince: { isNull: true } },
          { offlineSince: since },
          "offline",
          since,
        )
      )
        raised.offline++;
    }
    if (raised.offline || raised.online)
      this.log.info("Raised machine.offline / machine.online", raised);
    return raised;
  }

  public async sweepExpired(): Promise<number> {
    const now = this.dateTime.nowISOString();
    const due = await this.machines.findMany({
      where: { expiresAt: { lte: now }, notifiedExpiredAt: { isNull: true } },
      limit: 100,
    });
    let claimed = 0;
    for (const machine of due) {
      try {
        await this.sources.sourceUpdate(
          { id: machine.id, notifiedExpiredAt: { isNull: true } } as never,
          { notifiedExpiredAt: now } as never,
          {
            projectId: machine.projectId,
            resourceId: machine.id,
            name: "machine.expired",
            subjectId: machine.id,
            fields: this.definitions.fields(
              await this.projects.getById(machine.projectId),
              machine,
              "expired",
              machine.expiresAt ?? now,
            ),
          },
        );
        claimed++;
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
      }
    }
    return claimed;
  }

  protected async raise(
    machine: Machine,
    where: Record<string, unknown>,
    data: { offlineSince: string | null },
    kind: "offline" | "online",
    since: string,
  ): Promise<boolean> {
    try {
      await this.sources.sourceUpdate(
        {
          id: machine.id,
          connectedAt: { eq: machine.connectedAt! },
          ...where,
        } as never,
        data as never,
        {
          projectId: machine.projectId,
          resourceId: machine.id,
          name: `machine.${kind}`,
          subjectId: machine.id,
          fields: this.definitions.fields(
            await this.projects.getById(machine.projectId),
            machine,
            kind,
            since,
          ),
        },
      );
      return true;
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      return false;
    }
  }
}
