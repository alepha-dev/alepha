import {
  AgentJobs,
  CodeForgeRegistry,
  type DashboardAttentionItem,
  DashboardAttentionRegistry,
  type DashboardAttentionItems,
  type DashboardReadShare,
  JobPullRequestLander,
  JobPullRequestService,
  LandingBatchService,
  ProjectRepositoryService,
  ProjectSecurityService,
  PromptRegistry,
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
 * - `unfinished`, `failed`, `idle`: what the lander calls stalled
 *   (#Q5203, #Q5205), a pull request nothing moved for hours.
 * - `workflows`: modifies `.github/workflows/`, which Lore's GitHub App has no
 *   permission to push or merge (#Q5413).
 */
type Waiting =
  | "skipped"
  | "review"
  | "abandoned"
  | "landing"
  | "unfinished"
  | "failed"
  | "idle"
  | "workflows";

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
    unfinished: "jobPullRequestUnfinished",
    failed: "jobPullRequestFailed",
    idle: "jobPullRequestIdle",
    workflows: "jobPullRequestWorkflows",
  };

  protected readonly attention = $inject(DashboardAttentionRegistry);
  protected readonly jobPullRequests = $inject(JobPullRequestService);
  protected readonly batches = $inject(LandingBatchService);
  protected readonly lander = $inject(JobPullRequestLander);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly promptRegistry = $inject(PromptRegistry);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly forges = $inject(CodeForgeRegistry);

  constructor() {
    this.attention.register({
      key: "jobPullRequests",
      needs: { capability: "prompts" },
      requires: "machine:read",
      read: (project, context) =>
        this.read(project, context.reads, context.viewerId),
    });
  }

  async read(
    project: Project,
    reads?: DashboardReadShare,
    viewerId?: string,
  ): Promise<DashboardAttentionItems> {
    const load = () => this.compute(project, viewerId);
    return reads
      ? reads.once(
          `attention:jobPullRequests:${project.id}:${viewerId ?? ""}`,
          load,
        )
      : load();
  }

  protected async compute(
    project: Project,
    viewerId?: string,
  ): Promise<DashboardAttentionItems> {
    const slug = project.slug ?? "";
    const hasFixPrompt = Boolean(
      this.promptRegistry.get(JobPullRequestLander.FIX_PR_PROMPT),
    );
    const [
      open,
      lastBatchOf,
      connection,
      activeWrites,
      canQuestUpdate,
      choices,
    ] = await Promise.all([
      this.jobPullRequests.open(project.id),
      this.lastBatchOf(project.id),
      this.repositories.connectionOf(project.id),
      this.lander.activeWriteJobs(project.id),
      viewerId
        ? this.security.holds(project.id, viewerId, "quest:update")
        : Promise.resolve(true),
      hasFixPrompt
        ? this.agentJobs.choices(project.id).catch(() => [])
        : Promise.resolve([]),
    ]);
    const forgeSupportsFix = connection
      ? this.forges.get(connection.codeProvider)?.supportsLanding === true
      : false;
    const projectCanFix =
      hasFixPrompt && canQuestUpdate && forgeSupportsFix && choices.length > 0;
    const nonLanding = open.filter(
      ({ row }) => row.headRef !== JobPullRequestLander.LANDING_BRANCH,
    );
    const skipped = await this.batches.skippedPullRequestIds(
      nonLanding.map(({ row }) => ({ id: row.id, headSha: row.headSha ?? "" })),
    );
    const waiting: Array<{
      entry: {
        row: (typeof open)[number]["row"];
        job?: (typeof open)[number]["job"];
      };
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
      if (skipped.has(row.id)) {
        waiting.push({ entry, why: "skipped", reason: last?.reason });
      } else if (project.jobMergePolicy === "review") {
        waiting.push({ entry, why: "review" });
      } else if (last?.status === "abandoned") {
        waiting.push({ entry, why: "abandoned", reason: last.reason });
      }
    }
    // What nothing moves (#Q5203, #Q5205): a job's draft its job left, a
    // job that did not succeed, a ready pull request no wait took, members'
    // own included.
    const listed = new Set(waiting.map((it) => it.entry.row.id));
    for (const stalled of await this.lander.stalled(project.id)) {
      if (listed.has(stalled.row.id)) continue;
      waiting.push({
        entry: {
          row: stalled.row,
          ...(stalled.job ? { job: stalled.job } : {}),
        },
        why: stalled.why,
        reason: stalled.reason,
      });
    }
    return {
      items: waiting
        .slice(0, 10)
        .map(({ entry: { row, job }, why, reason }) => {
          const stuck =
            why === "skipped" ||
            why === "abandoned" ||
            why === "unfinished" ||
            why === "failed" ||
            row.checks === "failing" ||
            row.mergeableState === "dirty";
          const link: DashboardAttentionItem["row"]["link"] = !slug
            ? undefined
            : job
              ? {
                  route: "projectJob",
                  params: { projectSlug: slug, jobId: job.id },
                  // Opens Land the PR on the job's page (#Q4696), which a
                  // draft, a landing pull request and one modifying workflows
                  // do not offer.
                  ...(row.state === "open" &&
                  why !== "landing" &&
                  why !== "workflows"
                    ? { query: { land: String(row.number) } }
                    : {}),
                }
              : {
                  route: "projectSettingsPromptJobs",
                  params: { projectSlug: slug },
                };
          const fixJobId = this.lander.fixJobIdFor(row, activeWrites);
          const otherWriteActive =
            !fixJobId && activeWrites.byBranch.has(row.headRef);
          const canFix =
            projectCanFix &&
            !otherWriteActive &&
            row.state === "open" &&
            why !== "landing" &&
            why !== "workflows" &&
            !row.workflows &&
            row.headRef !== JobPullRequestLander.LANDING_BRANCH &&
            !row.headRef.includes(":") &&
            (!connection?.defaultBranch ||
              row.baseRef === connection.defaultBranch) &&
            (why === "skipped" ||
              row.mergeableState === "dirty" ||
              row.checks === "failing");
          const action: DashboardAttentionItem["row"]["action"] =
            canFix || fixJobId
              ? {
                  kind: "fixPr",
                  projectId: project.id,
                  number: row.number,
                  ...(fixJobId ? { jobId: fixJobId } : {}),
                  ...(slug ? { projectSlug: slug } : {}),
                }
              : undefined;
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
              ...(job?.endedAt ? { at: job.endedAt } : {}),
              ...(link ? { link } : {}),
              ...(action ? { action } : {}),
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
    const recent = await this.batches.recent(projectId, 10);
    if (recent.length === 0) return last;
    const sourcesByBatch = await this.batches.sourcesOfMany(
      recent.map((batch) => batch.id),
    );
    for (const batch of recent) {
      for (const source of sourcesByBatch.get(batch.id) ?? []) {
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
