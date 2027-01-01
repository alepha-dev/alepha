import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

import { type BuildReport, buildReports } from "../entities/buildReports.ts";
import { hostJobs } from "../entities/hostJobs.ts";
import { machines } from "../entities/machines.ts";
import type { BuildReportPush } from "../schemas/buildReportPushSchema.ts";
import type { BuildReportResource } from "../schemas/buildReportSchema.ts";
import { RunKeyService } from "./RunKeyService.ts";

/**
 * Everything that writes or removes a build report (#Q6817).
 */
export class BuildReportService {
  /**
   * How many rows one sweep removes per project: the next night goes on.
   */
  protected static readonly MAX_PRUNE_PER_SWEEP = 200;

  protected readonly reports = $repository(buildReports);
  protected readonly jobs = $repository(hostJobs);
  protected readonly machines = $repository(machines);
  protected readonly runKeys = $inject(RunKeyService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Stores a report, replacing the one of its branch and day.
   */
  public async record(
    projectId: number,
    push: BuildReportPush,
    user: UserAccountToken | undefined,
  ): Promise<BuildReport> {
    const measured = {
      commitSha: push.commitSha,
      durationMs: push.durationMs,
      steps: push.steps,
      apps: push.apps,
    };
    const machine = (await this.machineOf(user)) ?? push.machine;
    return this.reports.upsert(
      {
        projectId,
        day: this.dateTime.nowISOString().slice(0, 10),
        branch: push.branch,
        machine,
        ...measured,
      },
      {
        target: ["projectId", "branch", "day"],
        // Null, not `undefined`, which would keep the earlier push's.
        set: { ...measured, machine: machine ?? null },
      },
    );
  }

  /**
   * The machine whose job pushes, when a job's run key does: what it runs on
   * is known here, and its word is not needed.
   */
  protected async machineOf(
    user: UserAccountToken | undefined,
  ): Promise<string | undefined> {
    const key = await this.runKeys.keyOf(user);
    if (!key) return undefined;
    const job = await this.jobs.findOne({
      where: { id: { eq: key.jobId } },
    });
    if (!job?.machineId) return undefined;
    const machine = await this.machines.findOne({
      where: { id: { eq: job.machineId } },
    });
    return machine?.slug;
  }

  /**
   * Keeps a project's newest `cap` reports, and answers how many went.
   */
  public async prune(projectId: number, cap: number): Promise<number> {
    const doomed = await this.reports.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["id"],
      orderBy: [{ column: "day", direction: "desc" }],
      offset: cap,
      limit: BuildReportService.MAX_PRUNE_PER_SWEEP,
    });
    if (doomed.length === 0) return 0;
    await this.reports.deleteMany({
      id: { inArray: doomed.map((it) => it.id) },
    });
    return doomed.length;
  }

  public async projectsWithReports(): Promise<number[]> {
    const rows = await this.reports.findMany({
      columns: ["projectId"],
      distinct: ["projectId"],
    });
    return rows.map((it) => it.projectId);
  }

  public resource(report: BuildReport): BuildReportResource {
    return {
      id: report.id,
      createdAt: report.createdAt,
      updatedAt: report.updatedAt,
      projectId: report.projectId,
      day: report.day,
      commitSha: report.commitSha,
      branch: report.branch,
      machine: report.machine ?? undefined,
      durationMs: report.durationMs,
      steps: report.steps,
      apps: report.apps,
    };
  }
}
