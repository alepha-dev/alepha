import {
  DashboardAttentionRegistry,
  type DashboardAttentionItems,
  JobPullRequestLander,
  JobPullRequestService,
  LandingBatchService,
} from "@lore/core/api";
import type { Project } from "@lore/core/schemas";
import { $inject } from "alepha";

/**
 * Why a job pull request is waiting on a person (#Q5103).
 *
 * - `skipped`: a landing job left it out of its batch; its quests carry
 *   `needs-answer` and the landing job's comment.
 * - `review`: the project's merge policy is `review`, so nobody lands it.
 * - `abandoned`: the last batch that took it was abandoned.
 * - `landing`: a landing pull request still open after its run ended.
 */
type Waiting = "skipped" | "review" | "abandoned" | "landing";

/**
 * Job pull requests waiting on a person, in the project's attention view
 * (#Q4691, narrowed by #Q5103). Lore lands every other open job pull request
 * in batches (#Q5101), so listing them all would list every batch waiting to
 * land: only the four cases `Waiting` names are a person's to act on.
 *
 * Each row names the pull request, its checks and GitHub's mergeable state
 * as the webhooks last said them, and links to the job's page, which shows
 * the pull request beside the run, with its Land the PR dialog open
 * (#Q4696). Heavier when its checks fail or it conflicts.
 */
export class JobPullRequestAttention {
  /**
   * Each case's badge, a `dashboard.badge.*` key.
   */
  protected static readonly BADGE: Record<Waiting, string> = {
    skipped: "jobPullRequestSkipped",
    review: "jobPullRequestReview",
    abandoned: "jobPullRequestAbandoned",
    landing: "jobPullRequestLanding",
  };

  protected readonly attention = $inject(DashboardAttentionRegistry);
  protected readonly jobPullRequests = $inject(JobPullRequestService);
  protected readonly batches = $inject(LandingBatchService);

  constructor() {
    this.attention.register({
      key: "jobPullRequests",
      needs: { capability: "prompts" },
      requires: "machine:read",
      read: (project) => this.read(project),
    });
  }

  async read(project: Project): Promise<DashboardAttentionItems> {
    const slug = project.slug ?? "";
    const open = await this.jobPullRequests.open(project.id);
    const lastBatchOf = await this.lastBatchOf(project.id);
    const waiting: Array<{
      entry: (typeof open)[number];
      why: Waiting;
      reason?: string;
    }> = [];
    for (const entry of open) {
      const { row, job } = entry;
      if (row.headRef === JobPullRequestLander.LANDING_BRANCH) {
        const batch = await this.batches.ofLandingPullRequest(row.id);
        if (job.endedAt && batch?.status === "open") {
          waiting.push({ entry, why: "landing" });
        }
        continue;
      }
      const last = lastBatchOf.get(row.id);
      if (await this.batches.skippedAt(row.id, row.headSha ?? "")) {
        waiting.push({ entry, why: "skipped", reason: last?.reason });
      } else if (project.jobMergePolicy === "review") {
        waiting.push({ entry, why: "review" });
      } else if (last?.status === "abandoned") {
        waiting.push({ entry, why: "abandoned", reason: last.reason });
      }
    }
    return {
      items: waiting
        .slice(0, 10)
        .map(({ entry: { row, job }, why, reason }) => {
          const stuck =
            why === "skipped" ||
            why === "abandoned" ||
            row.checks === "failing" ||
            row.mergeableState === "dirty";
          return {
            weight: stuck ? 35 : 25,
            row: {
              id: `#${row.number}`,
              title: row.title,
              // GitHub's own values and the landing job's reason, data rather
              // than copy, as a row's meta is.
              meta: [
                ...(reason ? [reason] : []),
                row.checks,
                ...(row.mergeableState ? [row.mergeableState] : []),
              ].join(" · "),
              badge: JobPullRequestAttention.BADGE[why],
              state: stuck ? ("bad" as const) : ("warn" as const),
              ...(job.endedAt ? { at: job.endedAt } : {}),
              ...(slug
                ? {
                    link: {
                      route: "projectJob",
                      params: { projectSlug: slug, jobId: job.id },
                      // Opens Land the PR on the job's page (#Q4696), which
                      // a draft and a landing pull request do not offer.
                      ...(row.state === "open" && why !== "landing"
                        ? { query: { land: String(row.number) } }
                        : {}),
                    },
                  }
                : {}),
            },
          };
        }),
      total: waiting.length,
    };
  }

  /**
   * Each pull request's latest landing batch, newest first: its status, and
   * the reason its source row or the batch carries.
   */
  protected async lastBatchOf(
    projectId: number,
  ): Promise<Map<string, { status: string; reason?: string }>> {
    const last = new Map<string, { status: string; reason?: string }>();
    for (const batch of await this.batches.recent(projectId, 10)) {
      for (const source of await this.batches.sourcesOf(batch.id)) {
        if (last.has(source.pullRequestId)) continue;
        last.set(source.pullRequestId, {
          status: batch.status,
          reason: source.reason ?? batch.reason,
        });
      }
    }
    return last;
  }
}
