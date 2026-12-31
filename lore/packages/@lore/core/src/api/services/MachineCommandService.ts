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
import {
  HOST_COMMAND_STEP_WITHDRAWN,
  type HostCommandKind,
} from "../schemas/hostCommandValues.ts";
import { MachineCommandTransport } from "./MachineCommandTransport.ts";

declare module "alepha" {
  interface Hooks {
    /**
     * A machine command's status or step moved on an ack: what a deploy row
     * riding on it (a stack deploy, a stack member's deploy) follows. The
     * machine twin of `host:command:progressed`.
     */
    "machine:command:progressed": {
      command: MachineCommand;
      /** What ended a job, as the terminal ack said (#Q5280). */
      killedBy?: "memory";
      /** Resolved source commit reported on a `running` ack (#Q5416). */
      commit?: string;
      /** Resolved source ref reported on a `running` ack (#Q5416). */
      ref?: string;
    };
  }
}

/**
 * The command queue of the machines: enqueue, deliver over the link, settle
 * on the machine's acks. The rules are the host queue's (the id is the
 * contract, a terminal ack for a settled id is ignored), and so are the
 * timeouts, {@link MachineCommandService.RUN_TIMEOUT_SECONDS}.
 */
export class MachineCommandService {
  /**
   * How long each kind may spend `running`. A restart is a stop and a start;
   * a deploy downloads, verifies and boots, and a large artifact on a slow
   * link needs the room.
   *
   * `start` is given more than `stop` because it waits for readiness: the
   * machine's `readyTimeout` is 60 s and a cold Node boot can use most of it,
   * while a stop is one `systemctl disable --now` bounded by a 30 s grace.
   *
   * ⚠️ A number too small here is not a harmless approximation. The sweep
   * fails a `running` command past its stamp and IGNORES the later `done`, so
   * the queue would say "failed" about work the machine finished.
   *
   * The `Record<HostCommandKind, number>` type is what stops a new kind
   * shipping without one: it refuses to compile until every variant has a
   * number.
   */
  public static readonly RUN_TIMEOUT_SECONDS: Record<HostCommandKind, number> =
    {
      restart: 120,
      deploy: 900,
      // Pulls every image of the stack before Compose applies it, so the
      // longest of the deploys.
      "stack-deploy": 1800,
      stop: 120,
      start: 180,
      // ⚠️ A placeholder until `time bay backup <largest app>/production` is run
      // once on the OVH box and this is set to double it (the owner's Q3
      // ruling). `deploy`'s number, because a snapshot plus a verify plus an
      // upload is the same order of work as a download plus an unpack plus a
      // boot. Too small here is the failure that matters: the sweep marks the
      // row failed, ignores the later `done`, and the console then says a
      // backup failed while `lastBackupAt` moved.
      backup: 900,
      // A bounded tail of a journal, answered over the pull route. Short
      // because it is a read: if it has not come back in a minute, nobody is
      // still looking at the page that asked.
      logs: 60,
      // A listing of the bucket under one prefix: seconds, unless the bucket
      // is slow or down, which is what `target-probe` is for.
      "backups-list": 120,
      // Downloads the backup and opens every database in it.
      "backup-verify": 900,
      "target-probe": 60,
      "backup-policy": 60,
      // Fetches, verifies, takes a pre-restore backup, stops the app, swaps
      // the databases and starts it again.
      restore: 1800,
      // Stops one instance and unregisters it, as `stop` does plus a write.
      remove: 120,
      // `compose down` on every service of the environment.
      "stack-remove": 600,
      // New replicas start and pass their health check; removed ones drain.
      scale: 300,
      // A download of some tens of megabytes, a checksum, and a handoff that
      // gives the new Bay 60 s to say it is ready.
      upgrade: 300,
      // A job's own deadline is in its spec and enforced by the machine, up
      // to Bay's ceiling of twelve hours. The dispatcher times each job-run
      // by that job's own time plus a margin (#Q4718); this, the ceiling plus
      // the clone and a margin, is only for a command enqueued without one.
      "job-run": 12 * 3600 + 600,
      // A kill of a process group.
      "job-cancel": 60,
      // One line written to a job's stdin.
      "job-message": 60,
      // An `rm -rf` of a clone or two.
      "job-workspace-remove": 300,
      // A write of one small file.
      "jobs-limits": 60,
      // A stop, a start by the supervisor and a new link: the new Bay
      // acknowledges once it is welcomed.
      "bay-restart": 120,
    };

  /**
   * A command no machine has picked up: queued, or sent and not answered.
   */
  public static readonly UNCLAIMED: MachineCommand["status"][] = [
    "pending",
    "sent",
  ];

  /**
   * A command that has not ended.
   */
  public static readonly OPEN: MachineCommand["status"][] = [
    ...MachineCommandService.UNCLAIMED,
    "running",
  ];

  protected readonly log = $logger();
  protected readonly alepha = $inject(Alepha);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly commands = $repository(machineCommands);

  /**
   * Inserts a pending `machine_commands` row without pushing it over the wire
   * yet. Pair with {@link deliver} after a surrounding DB transaction commits
   * so the machine never pulls a command before its row is visible (#Q5729).
   */
  async createPending(
    machine: Machine,
    input: {
      kind: HostCommandKind;
      payload: HostCommandPayload;
      timeoutSeconds?: number;
    },
    requestedBy?: string,
  ): Promise<MachineCommand> {
    return await this.commands.create({
      machineId: machine.id,
      kind: input.kind,
      payload: input.payload,
      requestedBy,
      timeoutSeconds:
        input.timeoutSeconds ??
        MachineCommandService.RUN_TIMEOUT_SECONDS[input.kind],
    });
  }

  /**
   * Pushes an already-committed command row to `machine` and marks it `sent`
   * when delivered.
   */
  async deliver(
    machine: Machine,
    created: MachineCommand,
  ): Promise<MachineCommand> {
    const transport = this.alepha.inject(MachineCommandTransport);
    const pushed = await transport.push(machine, this.frameOf(created));
    this.log.info("Machine command enqueued", {
      commandId: created.id,
      kind: created.kind,
      machineId: machine.id,
      pushed,
    });
    if (pushed) {
      return await this.markSent(created);
    }
    return created;
  }

  async enqueue(
    machine: Machine,
    input: {
      kind: HostCommandKind;
      payload: HostCommandPayload;
      timeoutSeconds?: number;
    },
    requestedBy?: string,
    options: {
      /**
       * Writes what the machine's pulls for this command resolve from (a
       * deploy row carrying its id), after the command row exists and
       * before its frame is pushed (#Q5261): the machine pulls within
       * milliseconds of the frame, and a row written after the push was not
       * there yet, so the pull was answered "No such command". A throw
       * fails the command, never sent, and is thrown again.
       */
      beforeSend?: (command: MachineCommand) => Promise<void>;
    } = {},
  ): Promise<MachineCommand> {
    const created = await this.createPending(machine, input, requestedBy);
    if (options.beforeSend) {
      try {
        await options.beforeSend(created);
      } catch (error) {
        // Failed, so no hello redelivers a command nothing was written for,
        // and said, so a deploy row `beforeSend` wrote before it threw is
        // failed with it rather than left queued.
        const failed = await this.commands.updateById(created.id, {
          status: "failed",
          reason: `Not sent: ${(error as Error).message}`.slice(0, 2000),
          finishedAt: this.now(),
        });
        await this.alepha.events.emit("machine:command:progressed", {
          command: failed,
        });
        throw error;
      }
    }
    return await this.deliver(machine, created);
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

  /**
   * Moves a command from `pending` to `sent`, only while it is still
   * pending: {@link enqueue} pushes the frame before it writes this, and the
   * machine's `running` ack can land in between, which an unconditional
   * write would set back to `sent` (#Q5140).
   */
  async markSent(command: MachineCommand): Promise<MachineCommand> {
    if (command.status !== "pending") {
      return command;
    }
    const sentAt = this.now();
    const sent = await this.commands.updateMany(
      { id: { eq: command.id }, status: { eq: "pending" } },
      { status: "sent", sentAt },
    );
    if (sent.length > 0) return { ...command, status: "sent", sentAt };
    return await this.commands.getOne({ where: { id: { eq: command.id } } });
  }

  /**
   * The machine takes a command (#Q6536): `running` from its first pull, in
   * one conditional write, so it and {@link withdraw} never both win. The
   * pull can beat the `running` ack, which then finds it running. False for
   * a command withdrawn or ended meanwhile: the machine is answered nothing,
   * and runs nothing.
   */
  async claim(command: MachineCommand): Promise<boolean> {
    if (command.status === "running") return true;
    const claimed = await this.commands.updateMany(
      {
        id: { eq: command.id },
        status: { inArray: MachineCommandService.UNCLAIMED },
      },
      { status: "running", runningAt: this.now() },
    );
    const now = await this.commands.findOne({
      where: { id: { eq: command.id } },
    });
    if (now?.status !== "running") return false;
    if (claimed.length > 0) {
      await this.alepha.events.emit("machine:command:progressed", {
        command: now,
      });
    }
    return true;
  }

  /**
   * Takes back a command no machine has picked up (#Q6536), in one
   * conditional write: a machine that comes back is not sent it, and one
   * that was sent it already is refused its pull. False when a machine
   * picked it up first, or when it had ended.
   *
   * ⚠️ Emits nothing: the caller moves what rode on the command itself.
   */
  async withdraw(commandId: string, reason: string): Promise<boolean> {
    const withdrawn = await this.commands.updateMany(
      {
        id: { eq: commandId },
        status: { inArray: MachineCommandService.UNCLAIMED },
      },
      {
        status: "failed",
        step: HOST_COMMAND_STEP_WITHDRAWN,
        reason,
        finishedAt: this.now(),
      },
    );
    if (withdrawn.length === 0) return false;
    this.log.info("Machine command withdrawn", { commandId, reason });
    return true;
  }

  async ack(machineId: string, frame: MachineAckFrame): Promise<void> {
    const command = await this.commands.findOne({
      where: { id: { eq: frame.id }, machineId: { eq: machineId } },
    });
    if (!command || command.status === "done" || command.status === "failed") {
      // Logged, never silent (#Q5141): a dropped ack is how a job was once
      // left running with nothing to say why.
      this.log.warn("Machine ack ignored", {
        commandId: frame.id,
        machineId,
        status: frame.status,
        step: frame.step,
        why: command
          ? `the command is already ${command.status}`
          : "no such command on this machine",
      });
      return;
    }
    this.log.info("Machine ack", {
      commandId: command.id,
      kind: command.kind,
      machineId,
      status: frame.status,
      step: frame.step,
      ...(frame.status === "failed" && frame.reason
        ? { reason: frame.reason.slice(0, 400) }
        : {}),
    });
    const now = this.now();
    const values = {
      status: frame.status,
      // A command that ended with no step of its own keeps the stage it
      // reached (`downloading`, `deploying`: where a failure happened), but
      // not the bare `running` of an earlier ack, which is not where it ended
      // (#Q5214).
      ...(frame.step
        ? { step: frame.step }
        : frame.status !== "running" && command.step === "running"
          ? { step: null as never }
          : {}),
      ...(frame.reason
        ? { reason: MachineCommandService.reasonOf(command.kind, frame) }
        : {}),
      ...(frame.status === "running"
        ? { runningAt: command.runningAt ?? now }
        : { finishedAt: now }),
    };
    // Only while still open (#Q6536): a command withdrawn since the read
    // above stays withdrawn.
    const written = await this.commands.updateMany(
      {
        id: { eq: command.id },
        status: { inArray: MachineCommandService.OPEN },
      },
      values,
    );
    if (written.length === 0) {
      this.log.warn("Machine ack ignored", {
        commandId: command.id,
        machineId,
        status: frame.status,
        step: frame.step,
        why: "the command ended meanwhile",
      });
      return;
    }
    const updated = await this.commands.getOne({
      where: { id: { eq: command.id } },
    });
    await this.alepha.events.emit("machine:command:progressed", {
      command: updated,
      ...(frame.killedBy ? { killedBy: frame.killedBy } : {}),
      ...(frame.commit ? { commit: frame.commit } : {}),
      ...(frame.ref ? { ref: frame.ref } : {}),
    });
  }

  /**
   * A failure's reason as a member reads it: a Bay too old to know a kind
   * Lore added since (`bay-restart`, #Q5284) says it needs an upgrade.
   */
  public static reasonOf(kind: string, frame: MachineAckFrame): string {
    const reason = frame.reason ?? "";
    if (
      frame.status === "failed" &&
      kind === "bay-restart" &&
      reason.startsWith(`This Bay does not run "${kind}"`)
    ) {
      return MachineCommandService.NEEDS_UPGRADE;
    }
    return reason;
  }

  /** What an older Bay's refusal of `bay-restart` reads as. */
  public static readonly NEEDS_UPGRADE =
    "This machine's Bay is too old to restart from Lore: it needs a Bay upgrade";

  /**
   * The command a machine may pull for: its own, and still open. `pending`
   * counts (#Q5140): {@link enqueue} pushes the frame before it marks it
   * sent, and the machine pulls within milliseconds of receiving it, so a
   * pull can beat that write. A machine only knows a command's id once it
   * was sent the frame.
   */
  async openFor(
    machineId: string,
    id: string,
  ): Promise<MachineCommand | undefined> {
    return await this.commands.findOne({
      where: {
        id: { eq: id },
        machineId: { eq: machineId },
        status: { inArray: ["pending", "sent", "running"] },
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

  /**
   * Fails every open command past its time (#Q4968), so a lost ack never
   * leaves a deploy or a job running forever: its clock starts when it was
   * last moved (picked up, sent, created). A `job-run` the machine was still
   * running is failed with the step `timed_out`, which its job reads as
   * such. Answers how many it failed.
   */
  async sweep(now = this.dateTime.nowMillis()): Promise<number> {
    const open = await this.commands.findMany({
      where: { status: { inArray: ["pending", "sent", "running"] } },
    });
    let failed = 0;
    for (const command of open) {
      const since = Date.parse(
        command.runningAt ?? command.sentAt ?? command.createdAt,
      );
      if (now - since < command.timeoutSeconds * 1000) continue;
      const running = command.status === "running";
      // Only as it was read (#Q6536): one picked up, ended or withdrawn
      // meanwhile is not failed.
      const written = await this.commands.updateMany(
        { id: { eq: command.id }, status: { eq: command.status } },
        {
          status: "failed",
          finishedAt: new Date(now).toISOString(),
          ...(running && command.kind === "job-run"
            ? { step: "timed_out" }
            : {}),
          reason: running
            ? `The machine did not end the command within ${command.timeoutSeconds} s`
            : `The machine did not pick the command up within ${command.timeoutSeconds} s`,
        },
      );
      if (written.length === 0) continue;
      const updated = await this.commands.getOne({
        where: { id: { eq: command.id } },
      });
      await this.alepha.events.emit("machine:command:progressed", {
        command: updated,
      });
      failed += 1;
    }
    return failed;
  }

  protected now(): string {
    return new Date(this.dateTime.nowMillis()).toISOString();
  }
}
