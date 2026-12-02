import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";

import { hostJobs } from "../entities/hostJobs.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { projects } from "../entities/projects.ts";
import type { PullRequestRow } from "../entities/pullRequests.ts";
import {
  JOB_MERGE_POLICY_DEFAULT,
  type JobMergePolicy,
} from "../schemas/jobMergePolicy.ts";
import { AgentJobs } from "./AgentJobs.ts";
import { GitHubClient } from "./GitHubClient.ts";
import { GitHubTokenService } from "./GitHubTokenService.ts";
import {
  type JobPullRequest,
  JobPullRequestService,
} from "./JobPullRequestService.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";
import { PullRequestStateService } from "./PullRequestStateService.ts";

/**
 * What Lore did with one job pull request.
 */
export type JobPullRequestLanding =
  | "merged"
  | "rebasing"
  | "waiting"
  | "kept-open"
  | "skipped";

/**
 * Lore lands the pull requests its agent jobs open (#Q4690).
 *
 * A job ended with its pull request open: the repository refused auto-merge
 * (a private one on GitHub Free does), or main moved and it conflicts, or
 * the job ended before CI did. Landing must not hang on a paid GitHub
 * feature, nor on an agent staying alive through a ten-minute CI run, so
 * Lore does it, through its GitHub App, under the project's merge policy:
 *
 * - `lore` (the default): a job's pull request that is ready (not a draft),
 *   every check green and GitHub's mergeable state `clean` is rebase-merged
 *   by the App, at the head sha the checks passed on. One that conflicts
 *   with its base (`dirty`, or `behind` where the branch must be up to
 *   date) gets a short follow-up job on its branch that rebases it, pushes
 *   with `--force-with-lease` and waits for CI; at most
 *   {@link MAX_FOLLOW_UPS} of them, after which it stays open.
 * - `github`: Lore leaves landing to GitHub's auto-merge, which the job
 *   turned on.
 * - `leave for review`: Lore merges nothing.
 *
 * A pull request kept open (a CI still red, the follow-ups spent, or the
 * policy) is what "Needs you" lists as "PR open, job finished" (#Q4691).
 *
 * ## Whose pull requests
 *
 * Only a job's, on the project's connected repository: its head is the
 * branch Lore gave a write job (`JobPullRequestService`), not a fork's, its
 * base is the repository's default branch, its author is on the team or a
 * member trusted it, and no job of the branch is still queued or running
 * (a running job lands its own). A person's pull request is never touched.
 *
 * ## When
 *
 * On every change to a pull request row (a check, a status, a push, ready
 * for review) for that one, and every five minutes for all of them: the
 * job's end, and GitHub's mergeable state, which no delivery announces,
 * are only seen by looking.
 */
export class JobPullRequestLander {
  /**
   * How many follow-up jobs rebase one pull request before Lore leaves it
   * open for a person.
   */
  public static readonly MAX_FOLLOW_UPS = 3;

  /**
   * The subject of a follow-up job: one per pull request row, counted.
   */
  public static readonly SUBJECT = "pull_request_land";

  /**
   * What the App asks for a merge: no more.
   */
  public static readonly MERGE_PERMISSIONS = {
    metadata: "read",
    contents: "write",
    pull_requests: "write",
  } as const;

  protected readonly log = $logger();
  protected readonly projects = $repository(projects);
  protected readonly jobs = $repository(hostJobs);
  protected readonly jobPullRequests = $inject(JobPullRequestService);
  protected readonly states = $inject(PullRequestStateService);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly client = $inject(GitHubClient);
  protected readonly tokens = $inject(GitHubTokenService);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly starting = new Set<string>();

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.states.onPullRequest(async (change) => {
        if (change.silent) return;
        const { row } = change;
        if (row.state !== "open" || !row.headRef.startsWith("lore/")) return;
        await this.landProject(change.connection.projectId, row.id).catch(
          (error) =>
            this.log.warn("Job pull request not landed", {
              projectId: change.connection.projectId,
              number: row.number,
              error,
            }),
        );
      });
    },
  });

  /**
   * The policy of a project: absent, Lore merges.
   */
  async policyOf(projectId: number): Promise<JobMergePolicy> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return project?.jobMergePolicy ?? JOB_MERGE_POLICY_DEFAULT;
  }

  /**
   * Every project with a job pull request open, landed (the sweep).
   */
  async sweep(): Promise<Record<JobPullRequestLanding, number>> {
    const counts: Record<JobPullRequestLanding, number> = {
      merged: 0,
      rebasing: 0,
      waiting: 0,
      "kept-open": 0,
      skipped: 0,
    };
    const rows = await this.states.openJobBranchProjects();
    for (const projectId of rows) {
      try {
        const done = await this.landProject(projectId);
        for (const it of done) counts[it]++;
      } catch (error) {
        this.log.warn("Job pull requests of a project not landed", {
          projectId,
          error,
        });
      }
    }
    return counts;
  }

  /**
   * A project's job pull requests left open, each landed if it can be, or
   * only the one whose row id is given.
   */
  async landProject(
    projectId: number,
    rowId?: string,
  ): Promise<JobPullRequestLanding[]> {
    if ((await this.policyOf(projectId)) !== "lore") return [];
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection) return [];
    const open = (await this.jobPullRequests.open(projectId)).filter(
      (it) => rowId === undefined || it.row.id === rowId,
    );
    const out: JobPullRequestLanding[] = [];
    for (const it of open) out.push(await this.land(connection, it));
    return out;
  }

  /**
   * One job pull request: merged, rebased by a follow-up job, waited for,
   * or kept open.
   */
  async land(
    connection: ProjectRepository,
    { row, job }: JobPullRequest,
  ): Promise<JobPullRequestLanding> {
    if (!this.eligible(connection, row)) return "skipped";
    // Only the work of a run that finished: a job that failed, timed out
    // or was cancelled may have stopped before its review, or on purpose.
    if (job.status !== "succeeded") return "kept-open";
    if (row.checks === "failing") return "kept-open";
    const repo = { owner: connection.owner, name: connection.name };
    // GitHub's mergeable state, read now: no delivery says when it settles.
    const fresh = await this.client.getPullRequest(
      await this.repositories.readToken(connection),
      repo,
      row.number,
    );
    // Kept on the row, silently (no event, and no second landing): Needs
    // you shows the state the lander saw, and a close no delivery brought
    // stops reading as open.
    if (fresh && typeof fresh === "object" && fresh.number === row.number) {
      await this.states.upsertFrom(connection, fresh, {
        event: "pull_request",
        action: "refreshed",
        silent: true,
      });
    }
    if (fresh?.state !== "open" || fresh?.draft === true) return "skipped";
    if (String(fresh?.head?.sha ?? "") !== row.headSha) return "waiting";
    const mergeable = String(fresh?.mergeable_state ?? "unknown");
    if (mergeable === "dirty" || mergeable === "behind") {
      return await this.rebase(connection, row, job);
    }
    if (row.checks !== "passing" || mergeable !== "clean") return "waiting";
    const token = await this.tokens.installationToken({
      installationId: connection.installationId,
      repositoryId: connection.repositoryId,
      permissions: { ...JobPullRequestLander.MERGE_PERMISSIONS },
    });
    try {
      const merged = await this.client.mergePullRequest(
        token.token,
        repo,
        row.number,
        { sha: row.headSha, merge_method: "rebase" },
      );
      if (!merged.merged) return "waiting";
      this.log.info("Job pull request merged", {
        projectId: connection.projectId,
        number: row.number,
      });
      return "merged";
    } catch (error) {
      // Merged meanwhile (by the job, or a delivery handled twice), the
      // head moved, or a rule GitHub enforces (a merge queue, a review):
      // nothing to land now. The next change or sweep looks again.
      this.log.info("Job pull request not merged", {
        projectId: connection.projectId,
        number: row.number,
        error,
      });
      return "waiting";
    }
  }

  /**
   * Lore merges a job's pull request only: on the repository's own branch
   * (a fork's head reads `owner:branch`), into its default branch, ready,
   * and not from outside the team.
   */
  eligible(connection: ProjectRepository, row: PullRequestRow): boolean {
    return (
      row.state === "open" &&
      row.repositoryId === connection.repositoryId &&
      row.headRef.startsWith("lore/") &&
      !row.headRef.includes(":") &&
      row.baseRef === connection.defaultBranch &&
      !this.states.outside(row)
    );
  }

  /**
   * A follow-up job that rebases a conflicting pull request, unless one is
   * at work on it or the rounds are spent.
   */
  protected async rebase(
    connection: ProjectRepository,
    row: PullRequestRow,
    job: JobPullRequest["job"],
  ): Promise<JobPullRequestLanding> {
    const followUps = await this.jobs.findMany({
      where: {
        projectId: { eq: connection.projectId },
        subjectType: { eq: JobPullRequestLander.SUBJECT },
        subjectId: { eq: row.id },
      },
      columns: ["id", "status"],
      limit: 20,
    });
    if (
      followUps.some((it) => it.status === "queued" || it.status === "running")
    ) {
      return "rebasing";
    }
    // Two deliveries, or a delivery and the sweep, landing the same pull
    // request at once in this process: one follow-up, not two.
    if (this.starting.has(row.id)) return "rebasing";
    if (followUps.length >= JobPullRequestLander.MAX_FOLLOW_UPS) {
      return "kept-open";
    }
    this.starting.add(row.id);
    try {
      await this.agentJobs.start({
        projectId: connection.projectId,
        prompt: [
          AgentJobs.PREAMBLE_MARKER,
          "",
          this.rebasePrompt(connection, row, followUps.length + 1),
        ].join("\n"),
        source: { mode: "write", branch: row.headRef },
        lane: "write",
        workspace: `land-${row.number}`,
        ...(job.startedBy ? { startedBy: job.startedBy } : {}),
        subjectType: JobPullRequestLander.SUBJECT,
        subjectId: row.id,
        timeoutSeconds: 3_600,
      });
      return "rebasing";
    } catch (error) {
      // No Agent host, Prompts off or paused: the pull request stays open,
      // listed under Needs you.
      this.log.info("Job pull request rebase not started", {
        projectId: connection.projectId,
        number: row.number,
        error,
      });
      return "kept-open";
    } finally {
      this.starting.delete(row.id);
    }
  }

  /**
   * The follow-up's words: rebase, push, watch CI, never merge (Lore does).
   */
  rebasePrompt(
    connection: ProjectRepository,
    row: PullRequestRow,
    round: number,
  ): string {
    const base = connection.defaultBranch;
    return `Pull request #${row.number} "${row.title}" (${row.url}) conflicts with ${base}, or is behind it where the repository requires it up to date. Lore opened it through an agent job; this run only makes it mergeable again (round ${round} of ${JobPullRequestLander.MAX_FOLLOW_UPS}).

1. You are on its branch \`${row.headRef}\`. Fetch, and rebase it onto the latest \`origin/${base}\`. Resolve each conflict keeping what both sides meant: read the commits on both sides, never drop one side's change to make the rebase pass. Keep the branch's commits as they are, one per quest: never squash them, never merge ${base} into the branch.
2. Run the checks the repository's agent instructions (AGENTS.md or CLAUDE.md) name, and fix what the rebase broke, in the commit it belongs to.
3. Push with \`--force-with-lease\`, then watch the checks (\`gh pr checks ${row.number} --watch\`). A red check: fix it in the commit it belongs to, push, and watch again.
4. Do not merge it, and do not turn on auto-merge: Lore merges it once every check is green.

If a conflict cannot be resolved without a decision that is not yours (two changes that contradict each other), stop without pushing, and write a comment with \`quest_comment_add\` on each quest the pull request names: the conflict, the two sides, and what it would take. Add the tag \`needs-answer\` to them with \`quest_update\`, keeping their other tags.`;
  }
}
