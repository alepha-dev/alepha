import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError } from "alepha/server";

import type { HostJob } from "../entities/hostJobs.ts";
import { machineCommands } from "../entities/machineCommands.ts";
import { DEFAULT_AGENT } from "../schemas/agentRegistry.ts";
import type { HostJobTool } from "../schemas/hostInventoryJobsSchema.ts";
import { HostJobStateService } from "./HostJobStateService.ts";
import { MachineCommandService } from "./MachineCommandService.ts";

/**
 * Poking and chat message injection for running host jobs (#Q5470):
 * checks whether a running agent job accepts messages, dispatches
 * `job-message` commands for pokes and chat turns, and reads a job's
 * poke history.
 */
export class HostJobPokeService {
  protected readonly commandRows = $repository(machineCommands);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly state = $inject(HostJobStateService);

  /**
   * Whether a member can poke the job now (#Q4456): an agent job running
   * a stream run (never a chat-lane session or a JSON run) on a host whose
   * Bay says its agent reads messages while it runs.
   */
  public pokeable(job: HostJob, tools?: HostJobTool[]): boolean {
    if (job.kind !== "agent" || job.status !== "running" || !job.commandId) {
      return false;
    }
    if (this.state.lane(job) === "chat") return false;
    if (job.input.output === "json") return false;
    const agent = job.input.agent ?? DEFAULT_AGENT;
    return (
      tools?.some(
        (tool) => tool.kind === "agent" && tool.name === agent && tool.messages,
      ) ?? false
    );
  }

  /**
   * Enqueues a `job-message` for a running `chat`-lane job (#Q4893),
   * returning the command id so the chat session can detect async
   * finishing-job refusals and fall back to `--resume`.
   */
  public async sendChatMessage(
    jobId: string,
    message: string,
    by?: string,
  ): Promise<string> {
    const job = await this.state.getRow(jobId);
    if (
      job.kind !== "agent" ||
      this.state.lane(job) !== "chat" ||
      job.status !== "running" ||
      !job.commandId
    ) {
      throw new BadRequestError("Chat session job is no longer running");
    }
    const machine = await this.state.machineOf(job);
    const command = await this.commands.enqueue(
      machine,
      {
        kind: "job-message",
        payload: {
          app: "",
          environment: "",
          jobCommandId: job.commandId,
          message,
        },
      },
      by,
    );
    return command.id;
  }

  /**
   * Sends a member's message to a running agent job (#Q4456), as a
   * `job-message` Bay writes to the agent's stdin.
   */
  public async poke(
    jobId: string,
    message: string,
    by?: string,
  ): Promise<HostJob> {
    const job = await this.state.getRow(jobId);
    const machine = await this.state.machineOf(job);
    if (job.status !== "running" || !job.commandId) {
      throw new BadRequestError("Only a running job can be poked");
    }
    if (!this.pokeable(job, (await this.state.runnersOf(machine.id))?.tools)) {
      throw new BadRequestError(
        `This job's agent takes no message while it runs on machine "${machine.slug}": Poke needs an agent that reads messages while it runs`,
      );
    }
    await this.commands.enqueue(
      machine,
      {
        kind: "job-message",
        payload: {
          app: "",
          environment: "",
          jobCommandId: job.commandId,
          message: message.trim(),
        },
      },
      by,
    );
    return job;
  }

  /**
   * The pokes a job was sent (#Q4456), oldest first: who sent what, and
   * what became of it on the host.
   */
  public async pokesOf(job: HostJob): Promise<
    Array<{
      at: string;
      by?: string;
      message: string;
      status: string;
      reason?: string;
    }>
  > {
    if (!job.commandId || !job.startedAt) return [];
    if (!job.machineId) return [];
    const rows = await this.commandRows.findMany({
      where: {
        machineId: { eq: job.machineId },
        kind: { eq: "job-message" },
        createdAt: { gte: job.startedAt },
      },
      orderBy: { column: "createdAt", direction: "asc" },
      limit: 200,
    });
    return rows
      .filter((row) => row.payload.jobCommandId === job.commandId)
      .map((row) => ({
        at: row.createdAt,
        ...(row.requestedBy ? { by: row.requestedBy } : {}),
        message: row.payload.message ?? "",
        status: row.status,
        ...(row.reason ? { reason: row.reason } : {}),
      }));
  }
}
