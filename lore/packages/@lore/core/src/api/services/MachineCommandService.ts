import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import type {
  MachineAckFrame,
  MachineCommandFrame,
} from "../../machine/schemas/machineFrameSchemas.ts";
import {
  type MachineCommand,
  machineCommands,
} from "../entities/machineCommands.ts";
import type { Machine } from "../entities/machines.ts";
import type { HostCommandPayload } from "../schemas/hostCommandPayloadSchema.ts";
import type { HostCommandKind } from "../schemas/hostCommandValues.ts";
import { HostCommandService } from "./HostCommandService.ts";
import { MachineCommandTransport } from "./MachineCommandTransport.ts";

declare module "alepha" {
  interface Hooks {
    /**
     * A machine command's status or step moved on an ack: what a deploy row
     * riding on it (a stack deploy, a stack member's deploy) follows. The
     * machine twin of `host:command:progressed`.
     */
    "machine:command:progressed": { command: MachineCommand };
  }
}

/**
 * The command queue of the machines: enqueue, deliver over the link, settle
 * on the machine's acks. The rules are the host queue's (the id is the
 * contract, a terminal ack for a settled id is ignored), and so are the
 * timeouts, read from {@link HostCommandService.RUN_TIMEOUT_SECONDS}.
 */
export class MachineCommandService {
  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly commands = $repository(machineCommands);

  async enqueue(
    machine: Machine,
    input: {
      kind: HostCommandKind;
      payload: HostCommandPayload;
      timeoutSeconds?: number;
    },
    requestedBy?: string,
  ): Promise<MachineCommand> {
    const created = await this.commands.create({
      machineId: machine.id,
      kind: input.kind,
      payload: input.payload,
      requestedBy,
      timeoutSeconds:
        input.timeoutSeconds ??
        HostCommandService.RUN_TIMEOUT_SECONDS[input.kind],
    });
    const transport = this.alepha.inject(MachineCommandTransport);
    if (await transport.push(machine, this.frameOf(created))) {
      return await this.markSent(created);
    }
    return created;
  }

  /**
   * What the machine has not been sent yet, or was sent and never
   * acknowledged: redelivered on every `hello`, under the same ids.
   */
  async pendingFor(machineId: string): Promise<MachineCommand[]> {
    return await this.commands.findMany({
      where: {
        machineId: { eq: machineId },
        status: { inArray: ["pending", "sent"] },
      },
      orderBy: { column: "createdAt", direction: "asc" },
    });
  }

  async markSent(command: MachineCommand): Promise<MachineCommand> {
    if (command.status !== "pending") {
      return command;
    }
    return await this.commands.updateById(command.id, {
      status: "sent",
      sentAt: this.now(),
    });
  }

  async ack(machineId: string, frame: MachineAckFrame): Promise<void> {
    const command = await this.commands.findOne({
      where: { id: { eq: frame.id }, machineId: { eq: machineId } },
    });
    if (!command || command.status === "done" || command.status === "failed") {
      return;
    }
    const now = this.now();
    const updated = await this.commands.updateById(command.id, {
      status: frame.status,
      ...(frame.step ? { step: frame.step } : {}),
      ...(frame.reason ? { reason: frame.reason } : {}),
      ...(frame.status === "running"
        ? { runningAt: command.runningAt ?? now }
        : { finishedAt: now }),
    });
    await this.alepha.events.emit("machine:command:progressed", {
      command: updated,
    });
  }

  /**
   * The command a machine may pull for: its own, and still open.
   */
  async openFor(
    machineId: string,
    id: string,
  ): Promise<MachineCommand | undefined> {
    return await this.commands.findOne({
      where: {
        id: { eq: id },
        machineId: { eq: machineId },
        status: { inArray: ["sent", "running"] },
      },
    });
  }

  /**
   * Records the uploaded answer of a command, once.
   */
  async storeResult(command: MachineCommand, fileId: string): Promise<void> {
    await this.commands.updateById(command.id, { resultFileId: fileId });
  }

  frameOf(command: MachineCommand): MachineCommandFrame {
    return {
      type: "command",
      id: command.id,
      kind: command.kind,
      payload: command.payload as Record<string, unknown>,
    };
  }

  protected now(): string {
    return new Date(this.dateTime.nowMillis()).toISOString();
  }
}
