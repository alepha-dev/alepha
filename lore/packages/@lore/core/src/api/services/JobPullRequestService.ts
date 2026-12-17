import { $inject } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";

import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { type PullRequestRow, pullRequests } from "../entities/pullRequests.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";

/**
 * A pull request an agent job opened, still open, with the job that last
 * worked its branch.
 */
export interface JobPullRequest {
  row: PullRequestRow;
  /**
   * The newest job of the branch: ended when {@link JobPullRequestService.open}
   * lists it, since a branch a job still works is the job's to land.
   */
  job: HostJob;
}

/**
 * The pull requests agent jobs opened and left open (#Q4691, #Q4690).
 *
 * A job's pull request is one on the project's connected repository whose
 * head is the branch Lore gave a write job (`lore/q<n>`, `lore/job-<id>`):
 * matched on the branch, as `PullRequestStateService.ofJobs` does, never by
 * reading the agent's output. A fork's branch never matches (its head reads
 * `owner:branch`), and a job reviewing someone's pull request at
 * `pull/<n>/head` opened nothing.
 *
 * "Left open" is open or draft while no job of the branch is queued or
 * running: the run that opened it ended (succeeded, failed, timed out or
 * cancelled) without it merging.
 */
export class JobPullRequestService {
  /**
   * How far back a job is read: a pull request a job opened longer ago and
   * nobody touched since is not the attention view's to list.
   */
  public static readonly WINDOW_DAYS = 30;

  protected readonly jobs = $repository(hostJobs);
  protected readonly rows = $repository(pullRequests);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * The project's job pull requests still open after their job ended, the
   * one whose job ended first first.
   */
  async open(
    projectId: number,
    preloaded?: ProjectRepository,
  ): Promise<JobPullRequest[]> {
    const connection =
      preloaded ?? (await this.repositories.connectionOf(projectId));
    if (!connection) return [];
    const openRows = await this.rows.findMany({
      where: {
        projectId: { eq: projectId },
        ...this.repositories.keyWhere(connection),
        state: { inArray: ["open", "draft"] },
        headRef: { startsWith: "lore/" },
      },
      limit: 200,
    });
    const candidates = openRows;
    if (candidates.length === 0) return [];
    const since = this.dateTime
      .now()
      .subtract(JobPullRequestService.WINDOW_DAYS, "day")
      .toISOString();
    const jobs = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        kind: { eq: "agent" },
        queuedAt: { gte: since },
      },
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit: 500,
    });
    const byBranch = new Map<string, HostJob[]>();
    for (const job of jobs) {
      const source = job.input.source;
      if (source?.mode !== "write" || !source.branch) continue;
      const list = byBranch.get(source.branch) ?? [];
      list.push(job);
      byBranch.set(source.branch, list);
    }
    const out: JobPullRequest[] = [];
    for (const row of candidates) {
      const branchJobs = byBranch.get(row.headRef);
      if (!branchJobs?.length) continue;
      if (
        branchJobs.some(
          (job) => job.status === "queued" || job.status === "running",
        )
      ) {
        continue;
      }
      // Newest first, as read.
      out.push({ row, job: branchJobs[0]! });
    }
    return out.sort((a, b) =>
      (a.job.endedAt ?? a.job.queuedAt).localeCompare(
        b.job.endedAt ?? b.job.queuedAt,
      ),
    );
  }
}
