import { $inject } from "alepha";
import { FileService } from "alepha/api/files";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $action, NotFoundError, UnauthorizedError } from "alepha/server";

import {
  machineEnrolSchema,
  machineGitTokenSchema,
  machineJobSchema,
  machineResultSchema,
} from "../../machine/schemas/machineApiSchemas.ts";
import type { MachineCommand } from "../entities/machineCommands.ts";
import { $machineAuth } from "../security/$machineAuth.ts";
import { CoreBuckets } from "../services/CoreBuckets.ts";
import { HostJobService } from "../services/HostJobService.ts";
import { MachineAuth } from "../services/MachineAuth.ts";
import { MachineCommandService } from "../services/MachineCommandService.ts";
import { MachineService } from "../services/MachineService.ts";

/**
 * The machine API, its core half: enrolment, a job's spec and forge token,
 * and a command's uploaded answer. Ship serves the deploy half
 * (`MachinePullController`).
 *
 * Every action here is under `/machines/`, so `/api/_links` lists it to a
 * machine and to nobody else (`MachineAuth`). Past the bearer, a command the
 * machine may not pull, a foreign one and an absent one are the same 404.
 */
export class MachineController {
  /** How long an uploaded answer is kept. */
  public static readonly RESULT_TTL_HOURS = 24;

  protected readonly log = $logger();
  protected readonly auth = $inject(MachineAuth);
  protected readonly machines = $inject(MachineService);
  protected readonly commands = $inject(MachineCommandService);
  protected readonly hostJobs = $inject(HostJobService);
  protected readonly files = $inject(FileService);
  protected readonly buckets = $inject(CoreBuckets);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Trades a one-time enrolment token (the bearer of this one call) for the
   * machine's own bearer.
   */
  machineEnrol = $action({
    method: "POST",
    path: "/machines/enrol",
    rules: {
      "security.open-write": {
        enabled: false,
        reason:
          "Verified by a single-use enrolment bearer token before minting the machine's own bearer",
      },
    },
    schema: machineEnrolSchema,
    handler: async ({ headers, body }) => {
      const machine = await this.auth.tokens.verifyEnrolment(
        this.auth.tokens.bearer(headers.authorization),
      );
      if (!machine) {
        throw new UnauthorizedError("Invalid or expired enrolment token");
      }
      const token = await this.machines.enrol(machine, body);
      return { machineId: machine.id, token };
    },
  });

  /**
   * The spec of the job a `job-run` command runs.
   */
  machineJob = $action({
    use: [$machineAuth()],
    method: "GET",
    path: "/machines/commands/:id/job",
    rules: {
      "request.slow-action": {
        limit: 5_000,
        reason:
          "mints a fresh git forge token via outbound HTTPS calls to GitHub or GitLab when building the job spec",
      },
    },
    schema: machineJobSchema,
    handler: async ({ params, reply, url }) => {
      const command = await this.command(params.id);
      const job = await this.jobOf(command);
      if (job.status !== "running") {
        throw this.refused();
      }
      // The pull is the pickup (#Q6536): from here the job is this machine's,
      // and one cancelled or moved before it is refused.
      if (!(await this.commands.claim(command))) {
        throw this.refused();
      }
      reply.setHeader("cache-control", "no-store");
      return {
        id: params.id,
        ...(await this.hostJobs.spec(job, url.origin)),
      };
    },
  });

  /**
   * A fresh forge token for a running job, forge neutral.
   */
  machineGitToken = $action({
    use: [$machineAuth()],
    method: "GET",
    path: "/machines/commands/:id/git-token",
    rules: {
      "request.slow-action": {
        limit: 5_000,
        reason:
          "renews a running job's git forge token via outbound HTTPS calls to GitHub or GitLab",
      },
    },
    schema: machineGitTokenSchema,
    handler: async ({ params, reply }) => {
      const job = await this.jobOf(await this.command(params.id));
      const token = await this.hostJobs.renewGitToken(job);
      if (!token) {
        throw this.refused();
      }
      reply.setHeader("cache-control", "no-store");
      return token;
    },
  });

  /**
   * A command's answer, one multipart file, accepted once and before the
   * terminal ack.
   */
  machineResult = $action({
    use: [$machineAuth()],
    method: "POST",
    path: "/machines/commands/:id/result",
    schema: machineResultSchema,
    handler: async ({ params, body }) => {
      const command = await this.command(params.id);
      if (command.resultFileId) {
        throw this.refused();
      }
      const stored = await this.files.uploadFile(body.file, {
        bucket: CoreBuckets.RESULT_BUCKET,
        expirationDate: new Date(
          this.dateTime.nowMillis() +
            MachineController.RESULT_TTL_HOURS * 3600_000,
        ).toISOString(),
      });
      await this.commands.storeResult(command, stored.id);
      return { stored: true };
    },
  });

  protected async command(id: string): Promise<MachineCommand> {
    const machine = this.auth.current();
    const command = await this.commands.openFor(machine.id, id);
    if (!command) {
      throw this.refused();
    }
    return command;
  }

  protected async jobOf(command: MachineCommand) {
    const jobId = command.payload.jobId;
    if (command.kind !== "job-run" || !jobId) {
      throw this.refused();
    }
    const job = await this.hostJobs.getRow(jobId).catch(() => undefined);
    if (!job || job.machineId !== command.machineId) {
      throw this.refused();
    }
    return job;
  }

  protected refused(): NotFoundError {
    return new NotFoundError("No such command");
  }
}
