import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { hostJobs } from "../entities/hostJobs.ts";
import type { SignedBot } from "../schemas/signedBotSchema.ts";
import { BotSignatures } from "./BotSignatures.ts";
import { HostJobs } from "./HostJobs.ts";
import { MachineReadAccess } from "./MachineReadAccess.ts";

/**
 * The agent jobs at work on a project's branches (#E257), for one reader:
 * running or queued, by the branch each was given. A job the reader may not
 * open is left out, as everywhere a job is named.
 */
export class BranchJobs {
  protected readonly jobs = $repository(hostJobs);
  protected readonly port = $inject(HostJobs);
  protected readonly access = $inject(MachineReadAccess);
  protected readonly signatures = $inject(BotSignatures);

  public async atWork(
    projectId: number,
    reader: UserAccountToken | undefined,
  ): Promise<Map<string, BranchJob>> {
    const found = new Map<string, BranchJob>();
    if (!reader || !(await this.access.canRead(projectId, reader))) {
      return found;
    }
    const rows = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        kind: { eq: "agent" },
        status: { inArray: ["queued", "running"] },
      },
      columns: [
        "id",
        "projectId",
        "kind",
        "status",
        "input",
        "startedBy",
        "subjectType",
        "subjectId",
      ],
      limit: 500,
    });
    const readable = await this.port.canReadJobs(rows, reader.id);
    const working = rows.filter(
      (row) => readable.has(row.id) && row.input.source?.branch,
    );
    const bots = await this.signatures.ofJobs(
      projectId,
      reader,
      working.map((row) => row.id),
    );
    for (const row of working) {
      const branch = row.input.source!.branch!;
      // A running job is said before one waiting for the same branch.
      if (found.get(branch)?.status === "running") continue;
      found.set(branch, {
        jobId: row.id,
        status: row.status === "running" ? "running" : "queued",
        ...(bots.has(row.id) ? { bot: bots.get(row.id) } : {}),
      });
    }
    return found;
  }

  /**
   * How a job went, by its id. The caller holds an id a signature gave its
   * reader (`BotSignatures`), which is the access check.
   */
  public async outcome(jobId: string): Promise<BranchJobOutcome | undefined> {
    const [row] = await this.jobs.findMany({
      where: { id: { eq: jobId } },
      columns: ["id", "status", "turns", "startedAt", "endedAt"],
      limit: 1,
    });
    return row
      ? {
          jobId: row.id,
          status: row.status,
          turns: row.turns,
          startedAt: row.startedAt,
          endedAt: row.endedAt,
        }
      : undefined;
  }
}

export interface BranchJobOutcome {
  jobId: string;
  status: string;
  turns?: number;
  startedAt?: string;
  endedAt?: string;
}

export interface BranchJob {
  jobId: string;
  status: "queued" | "running";
  bot?: SignedBot;
}
