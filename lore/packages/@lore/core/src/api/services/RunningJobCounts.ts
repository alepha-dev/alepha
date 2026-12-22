import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { hostJobs } from "../entities/hostJobs.ts";
import { HostJobs } from "./HostJobs.ts";
import { HostJobService } from "./HostJobService.ts";

/**
 * The agent jobs running in a list of projects, counted for one reader: the
 * project rail's dot and Home's figure, so the two never disagree.
 *
 * A chat's own session is not a job anyone follows, and a job the reader may
 * not read is not counted. Which projects' machines the reader's rank reads
 * is the caller's to narrow: both callers hold the ranks already.
 */
export class RunningJobCounts {
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly jobs = $repository(hostJobs);
  protected readonly jobsPort = $inject(HostJobs);

  /**
   * By project id; a project with nothing running has no entry. `stalled` is
   * a job still running that has said nothing for a while.
   */
  public async read(
    projectIds: readonly number[],
    userId: string,
  ): Promise<Map<number, RunningJobCount>> {
    const out = new Map<number, RunningJobCount>();
    // `inArray: []` throws.
    if (projectIds.length === 0) return out;

    const rows = await this.jobs.findMany({
      where: {
        projectId: { inArray: [...projectIds] },
        kind: { eq: "agent" },
        status: { eq: "running" },
        or: [
          { subjectType: { isNull: true } },
          { subjectType: { ne: "chat_session" } },
        ],
      },
      columns: [
        "id",
        "projectId",
        "kind",
        "input",
        "startedBy",
        "subjectType",
        "subjectId",
        "lastEventAt",
        "startedAt",
        "queuedAt",
      ],
      limit: 500,
    });
    const now = this.dateTime.nowMillis();
    const readable = await this.jobsPort.canReadJobs(rows, userId);
    for (const row of rows) {
      if (!readable.has(row.id)) continue;
      const count = out.get(row.projectId) ?? { active: 0, stalled: 0 };
      const last = Date.parse(row.lastEventAt ?? row.startedAt ?? row.queuedAt);
      if (now - last >= HostJobService.SILENT_MS) count.stalled++;
      else count.active++;
      out.set(row.projectId, count);
    }
    return out;
  }
}

export interface RunningJobCount {
  active: number;
  stalled: number;
}
