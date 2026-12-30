import { $inject, Alepha } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { $channel, $websocket } from "alepha/websocket";

import { MACHINE_WS_PATH } from "../../machine/constants.ts";
import {
  machineClientFrameSchema,
  machineServerFrameSchema,
} from "../../machine/schemas/machineFrameSchemas.ts";
import { type Machine, machines } from "../entities/machines.ts";
import { HostJobService, type HostLogJob } from "../services/HostJobService.ts";
import { MachineAlerts } from "../services/MachineAlerts.ts";
import { MachineAutoUpgrade } from "../services/MachineAutoUpgrade.ts";
import { MachineCommandService } from "../services/MachineCommandService.ts";
import { MachineService } from "../services/MachineService.ts";
import { MachineTokenService } from "../services/MachineTokenService.ts";

/**
 * The link a machine holds open to Lore: one outbound WebSocket, a room per
 * machine. On `hello` Lore answers `welcome`, then the configuration it
 * holds when the machine runs an older revision, then every command the
 * machine has not acknowledged, under their own ids, then the jobs it
 * acked busy, offered again (#Q5313).
 *
 * A disconnect only counts when it is the link that holds the machine now
 * (`connectionId`): a reconnect racing the old socket's close is not marked
 * offline.
 */
export class MachineSocketController {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly machines = $repository(machines);
  protected readonly tokens = $inject(MachineTokenService);
  protected readonly service = $inject(MachineService);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly alerts = $inject(MachineAlerts);
  protected readonly upgrades = $inject(MachineAutoUpgrade);
  protected readonly jobs = $inject(HostJobService);

  /**
   * The jobs each machine's log frames already resolved, command id to job
   * (#Q4757): a steady frame then costs one write and no read. A lookup
   * only, bounded by `HostJobService.KNOWN_JOBS` per machine.
   */
  protected readonly known = new Map<string, Map<string, HostLogJob>>();

  protected knownOf(machine: Machine): Map<string, HostLogJob> {
    let map = this.known.get(machine.id);
    if (!map) {
      map = new Map();
      this.known.set(machine.id, map);
    }
    return map;
  }

  channel = $channel({
    path: MACHINE_WS_PATH,
    description: "The connection a machine holds open to Lore",
    // As the client sees it: `in` is what Lore sends, `out` what the
    // machine sends.
    schema: {
      in: machineServerFrameSchema,
      out: machineClientFrameSchema,
    },
  });

  socket = $websocket({
    channel: this.channel,
    rules: {
      "db.repeated-query": {
        limit: 100,
        reason:
          "A message that ends a job cancels its children, one end at a time: each is a conditional write of its row, a log file, a key and an event of its own, so that one failing leaves the others ended. 3 reads of one shape per job at most, 33 jobs a message (#Q6091).",
      },
    },
    authorize: async ({ headers, ip }) => {
      const machine = await this.tokens.verify(
        this.tokens.bearer(headers.authorization),
      );
      if (!machine) {
        return undefined;
      }
      this.rememberIp(machine.id, this.publicIpOf(ip));
      return { roomId: machine.id };
    },
    onConnect: async ({ connectionId, roomIds }) => {
      const roomId = roomIds[0];
      const ip = roomId ? this.ipOf.get(roomId) : undefined;
      if (roomId) this.ipOf.delete(roomId);
      const machine = await this.machineOf(roomId);
      if (!machine) return;
      await this.service.connected(machine, connectionId, ip);
    },
    onDisconnect: async ({ connectionId, roomIds }) => {
      const machineId = roomIds[0];
      if (!machineId) return;
      this.known.delete(machineId);
      await this.service.disconnected(machineId, connectionId);
    },
    handler: async ({ roomId, message, reply }) => {
      const machine = await this.machineOf(roomId);
      if (!machine) return;

      switch (message.type) {
        case "hello": {
          await this.service.hello(machine, message);
          await reply({
            message: { type: "welcome", machineId: machine.id },
          });
          const config = await this.service.configFrame(machine);
          if (config && config.revision !== message.configRevision) {
            await reply({ message: config });
          }
          for (const command of await this.commands.pendingFor(machine.id)) {
            const sent = await this.commands.markSent(command);
            // Withdrawn since it was listed (#Q6536). One listed as `sent` is
            // not read again: the machine is refused its pull.
            if (sent.status === "done" || sent.status === "failed") continue;
            await reply({ message: this.commands.frameOf(command) });
          }
          // A new Bay (#Q5313): what the old one refused busy during its
          // handoff is offered now, not after the sweep's wait.
          await this.jobs.resume(machine.id).catch((error) =>
            this.log.warn("The jobs a Bay acked busy were not offered", {
              machineId: machine.id,
              error,
            }),
          );
          await this.alepha.events
            .emit("machine:hello", { machineId: machine.id })
            .catch((error) =>
              this.log.warn("machine:hello hook failed", {
                machineId: machine.id,
                error,
              }),
            );
          return;
        }
        case "ack":
          await this.commands.ack(machine.id, message);
          return;
        case "event":
          if (await this.service.recordEvent(machine, message)) {
            await this.alerts.unitChanged(machine, message);
            await this.upgrades.failed(machine, message);
          }
          return;
        case "stats":
          // Marks the machine seen in the same write (#Q5310).
          await this.service.recordStats(machine, message);
          await this.alerts.stats(machine, message);
          return;
        case "inventory":
          await this.service.recordInventory(machine, message);
          await this.alepha.events
            .emit("machine:inventory", { machineId: machine.id })
            .catch((error) =>
              this.log.warn("machine:inventory hook failed", {
                machineId: machine.id,
                error,
              }),
            );
          return;
        case "config-ack":
          await this.service.configAcked(machine, message);
          return;
        case "log":
          // A job's output (#Q4968), kept on its job's `host_job_logs`,
          // matched by the job-run command id and this machine.
          await this.jobs.appendLog(machine, message, this.knownOf(machine));
          return;
      }
    },
  });

  protected static readonly MAX_PENDING_IPS = 256;

  /** The address seen at authorize, held until the connect is recorded. */
  protected readonly ipOf = new Map<string, string | undefined>();

  protected rememberIp(machineId: string, ip: string | undefined): void {
    this.ipOf.delete(machineId);
    while (this.ipOf.size >= MachineSocketController.MAX_PENDING_IPS) {
      const oldest = this.ipOf.keys().next().value;
      if (oldest === undefined) break;
      this.ipOf.delete(oldest);
    }
    this.ipOf.set(machineId, ip);
  }

  protected async machineOf(
    roomId: string | undefined,
  ): Promise<Machine | undefined> {
    if (!roomId) return undefined;
    return await this.machines.findOne({ where: { id: { eq: roomId } } });
  }

  protected publicIpOf(raw: string | undefined): string | undefined {
    const ip = raw?.trim();
    if (!ip || ip.length > 45) {
      return undefined;
    }
    return /^[0-9.]+$|^[0-9a-f:]+$/i.test(ip) ? ip : undefined;
  }
}
