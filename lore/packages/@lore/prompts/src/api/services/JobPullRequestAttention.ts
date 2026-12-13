import {
  DashboardAttentionRegistry,
  type DashboardAttentionItems,
  JobPullRequestService,
} from "@lore/core/api";
import type { Project } from "@lore/core/schemas";
import { $inject } from "alepha";

/**
 * "PR open, job finished" in the project's attention view (#Q4691): a pull
 * request an agent job opened, still open or a draft after the job ended.
 * The job's work reads completed on its quests and epic, so without this
 * nobody is told the change never reached main (an epic read completed for
 * a night while its pull request sat in conflict).
 *
 * Each row names the pull request, its checks and GitHub's mergeable state
 * as the webhooks last said them, and links to the job's page, which shows
 * the pull request beside the run, with its Land the PR dialog open
 * (#Q4696). Heavier when its checks fail or it
 * conflicts, since nothing will land it on its own then.
 */
export class JobPullRequestAttention {
  protected readonly attention = $inject(DashboardAttentionRegistry);
  protected readonly jobPullRequests = $inject(JobPullRequestService);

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
    return {
      items: open.slice(0, 10).map(({ row, job }) => {
        const stuck =
          row.checks === "failing" || row.mergeableState === "dirty";
        return {
          weight: stuck ? 35 : 25,
          row: {
            id: `#${row.number}`,
            title: row.title,
            // GitHub's own values, data rather than copy, as a row's meta
            // is: the checks rollup, then the mergeable state when known.
            meta: [
              row.checks,
              ...(row.mergeableState ? [row.mergeableState] : []),
            ].join(" · "),
            badge: "jobPullRequestOpen",
            state: stuck ? ("bad" as const) : ("warn" as const),
            ...(job.endedAt ? { at: job.endedAt } : {}),
            ...(slug
              ? {
                  link: {
                    route: "projectJob",
                    params: { projectSlug: slug, jobId: job.id },
                    // Opens Land the PR on the job's page (#Q4696), which
                    // a draft does not offer.
                    ...(row.state === "open"
                      ? { query: { land: String(row.number) } }
                      : {}),
                  },
                }
              : {}),
          },
        };
      }),
      total: open.length,
    };
  }
}
