import {
  AgentJobs,
  CodeForgeRegistry,
  type DashboardAttentionItem,
  DashboardAttentionRegistry,
  type DashboardAttentionItems,
  type DashboardReadShare,
  JobPullRequestLander,
  JobPullRequestService,
  JobSessions,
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
 * - `workflows`: modifies `.github/workflows/` while the GitHub App
 *   installation lacks `workflows: "write"` permission (#Q5413, #Q5570).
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
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly forges = $inject(CodeForgeRegistry);

  constructor() {
    this.attention.register({
      key: "jobPullRequests",
      needs: { capability: "prompts" },
      requires: "machine:read",
      read: (project, context) =>
        this.read(project, context.reads, context.viewerId, context.grants),
    });
  }

  async read(
    project: Project,
    reads?: DashboardReadShare,
    viewerId?: string,
    grants?: (permission: string) => boolean,
  ): Promise<DashboardAttentionItems> {
    const load = () => this.compute(project, viewerId, grants);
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
    grants?: (permission: string) => boolean,
  ): Promise<DashboardAttentionItems> {
    const slug = project.slug ?? "";
    const connection = await this.repositories.connectionOf(project.id);
    if (!connection) {
      return { items: [], total: 0 };
    }
    const open = await this.jobPullRequests.open(project.id, connection);
    const nonLanding = open.filter(
      ({ row }) => row.headRef !== JobPullRequestLander.LANDING_BRANCH,
    );
    const [lastBatchOf, skipped] =
      nonLanding.length > 0
        ? await Promise.all([
            this.lastBatchOf(project.id),
            this.batches.skippedPullRequestIds(
              nonLanding.map(({ row }) => ({
                id: row.id,
                headSha: row.headSha ?? "",
              })),
            ),
          ])
        : [
            new Map<string, { status: string; reason?: string }>(),
            new Set<string>(),
          ];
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
    for (const stalled of await this.lander.stalled(project.id, {
      project,
      connection,
      openJobs: open,
    })) {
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
    if (waiting.length === 0) {
      return { items: [], total: 0 };
    }
    const shown = waiting.slice(0, 10);
    const activeWrites = await this.lander.activeWriteJobs(project.id);
    const hasFixPrompt = Boolean(
      this.promptRegistry.get(JobPullRequestLander.FIX_PR_PROMPT),
    );
    const forgeSupportsFix =
      this.forges.get(connection.codeProvider)?.supportsLanding === true;
    const defaultBranch = connection.defaultBranch;
    const workflowsAllowed = shown.some(({ entry: { row } }) => row.workflows)
      ? await this.lander.canWriteWorkflows(connection)
      : true;
    const rowCanRequestFix = (
      row: (typeof open)[number]["row"],
      why: Waiting,
      fixJobId: string | undefined,
    ): boolean => {
      const otherWriteActive =
        !fixJobId && activeWrites.byBranch.has(row.headRef);
      return (
        !fixJobId &&
        !otherWriteActive &&
        row.state === "open" &&
        why !== "landing" &&
        why !== "workflows" &&
        (!row.workflows || workflowsAllowed) &&
        row.headRef !== JobPullRequestLander.LANDING_BRANCH &&
        !row.headRef.includes(":") &&
        (!defaultBranch || row.baseRef === defaultBranch) &&
        (why === "skipped" ||
          row.mergeableState === "dirty" ||
          row.checks === "failing")
      );
    };
    const hasFixableRow =
      hasFixPrompt &&
      forgeSupportsFix &&
      shown.some(({ entry: { row }, why }) =>
        rowCanRequestFix(row, why, this.lander.fixJobIdFor(row, activeWrites)),
      );
    const canQuestUpdate = hasFixableRow
      ? grants
        ? grants("quest:update")
        : viewerId
          ? await this.security.holds(project.id, viewerId, "quest:update")
          : true
      : false;
    const choices =
      hasFixableRow && canQuestUpdate
        ? await this.agentJobs.choices(project.id).catch(() => [])
        : [];
    const projectCanFix = hasFixableRow && canQuestUpdate && choices.length > 0;
    const roomIds = await this.jobSessions.roomIdsForJobs(
      shown.flatMap(({ entry: { row, job } }) => {
        const fixJobId = this.lander.fixJobIdFor(row, activeWrites);
        return [...(job ? [job.id] : []), ...(fixJobId ? [fixJobId] : [])];
      }),
    );
    return {
      items: shown.map(({ entry: { row, job }, why, reason }) => {
        const stuck =
          why === "skipped" ||
          why === "abandoned" ||
          why === "unfinished" ||
          why === "failed" ||
          row.checks === "failing" ||
          row.mergeableState === "dirty";
        const roomId = job ? roomIds.get(job.id) : undefined;
        const landQuery =
          row.state === "open" && why !== "landing" && why !== "workflows"
            ? { query: { land: String(row.number) } }
            : {};
        const link: DashboardAttentionItem["row"]["link"] = !slug
          ? undefined
          : job
            ? roomId
              ? {
                  route: "projectAgentConversation",
                  params: { projectSlug: slug, conversationId: roomId },
                  ...landQuery,
                }
              : {
                  route: "projectJob",
                  params: { projectSlug: slug, jobId: job.id },
                  // Opens Land the PR on the job's page (#Q4696), which a
                  // draft, a landing pull request and one modifying workflows
                  // do not offer.
                  ...landQuery,
                }
            : {
                route: "projectSettingsPromptJobs",
                params: { projectSlug: slug },
              };
        const fixJobId = this.lander.fixJobIdFor(row, activeWrites);
        const fixRoomId = fixJobId ? roomIds.get(fixJobId) : undefined;
        const canFix = projectCanFix && rowCanRequestFix(row, why, fixJobId);
        const action: DashboardAttentionItem["row"]["action"] =
          canFix || fixJobId
            ? {
                kind: "fixPr",
                projectId: project.id,
                number: row.number,
                ...(fixJobId ? { jobId: fixJobId } : {}),
                ...(fixRoomId ? { sessionRoomId: fixRoomId } : {}),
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
