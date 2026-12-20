import { $hook, $inject, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, NotFoundError } from "alepha/server";

import { type HostJob, hostJobs } from "../entities/hostJobs.ts";
import type { LandingBatch } from "../entities/landingBatches.ts";
import type { LandingBatchSource } from "../entities/landingBatchSources.ts";
import type { ProjectRepository } from "../entities/projectRepositories.ts";
import { type Project, projects } from "../entities/projects.ts";
import { type PullRequestRow, pullRequests } from "../entities/pullRequests.ts";
import {
  JOB_MERGE_POLICY_DEFAULT,
  type JobMergePolicy,
} from "../schemas/jobMergePolicy.ts";
import type { LandingBatchSummary } from "../schemas/landingBatchSummarySchema.ts";
import type { LandingBatchView } from "../schemas/landingBatchViewSchema.ts";
import { AgentJobs } from "./AgentJobs.ts";
import {
  type CodeForgeCompareResult,
  type CodeForgeProvider,
  type CodeForgePullRequest,
  CodeForgeRegistry,
} from "./CodeForgeRegistry.ts";
import type { HostJobSummary } from "./HostJobs.ts";
import { JobPullRequestApp } from "./JobPullRequestApp.ts";
import {
  type JobPullRequest,
  JobPullRequestService,
} from "./JobPullRequestService.ts";
import { LandingBatchService } from "./LandingBatchService.ts";
import { ProjectRepositoryService } from "./ProjectRepositoryService.ts";
import { PullRequestStateService } from "./PullRequestStateService.ts";

/**
 * What one decision of the lander did for a project.
 *
 * - `merged`: the App merged a lone pull request, or the landing pull
 *   request;
 * - `auto-merge`: the App turned GitHub's auto-merge on instead (the
 *   `github` policy, or a repository whose merge queue refused the App);
 * - `landing`: a batch opened and its landing job started;
 * - `waiting`: a lone pull request whose checks or mergeable state are not
 *   settled, or a landing pull request still running its checks;
 * - `nothing`: nothing ready, a batch already open, or the `review` policy.
 */
export type JobPullRequestLanding =
  | "merged"
  | "auto-merge"
  | "landing"
  | "waiting"
  | "nothing";

/**
 * A pull request the lander may land (#Q5189): a job's, with the job that
 * last worked its branch, or a member's own, with none.
 */
export interface LandablePullRequest {
  row: PullRequestRow;
  job?: HostJob;
}

/**
 * Why the lander will not take a pull request on its own (#Q5203, #Q5205,
 * #Q5413).
 *
 * - `unfinished`: a job's draft whose job ended, none after it.
 * - `failed`: a job's pull request whose job did not succeed.
 * - `idle`: ready, yet no wait armed and no batch open: its edge was lost.
 * - `workflows`: modifies `.github/workflows/` while the GitHub App
 *   installation lacks `workflows: "write"` permission.
 */
export type StalledReason = "unfinished" | "failed" | "idle" | "workflows";

/**
 * A pull request into the default branch nothing moves, past
 * {@link JobPullRequestLander.STALLED_HOURS}: what Needs you, `lore job
 * stalled` and `job_stalled` list.
 */
export interface StalledPullRequest {
  row: PullRequestRow;
  job?: HostJob;
  why: StalledReason;
  /**
   * The job's own reason, when it gave one.
   */
  reason?: string;
  /**
   * Since when nothing moved: the later of the row's last change and its
   * job's end.
   */
  since: string;
}

/**
 * What Land now, Land the PR, `job_pull_request_land` and `lore job land`
 * answer: what Lore did, and the landing job when one started.
 */
export interface LandNowOutcome {
  outcome: Exclude<JobPullRequestLanding, "nothing">;
  jobId?: string;
}

/**
 * A branch waiting to land in Quest Flow (#Q5777): an epic's `e/<n>` or a
 * loose quest's `q/<id>`, with the number and title the status bar links.
 */
export interface QuestFlowLandingBranch {
  kind: "epic" | "quest";
  number: number;
  branch: string;
  title: string;
}

/**
 * Lore lands the pull requests its agent jobs open (#Q4690), one batch at a
 * time (#Q5101, epic #E211): jobs never merge.
 *
 * ## Ready
 *
 * A pull request is ready to land when it is not a draft, its head is a
 * branch of the connected repository (never a fork's, never the landing
 * branch `lore/land`) into the default branch, and it was not skipped at its
 * current head sha (a landing run's `landing_skip`, until its branch moves
 * or a member asks to land it).
 *
 * A job's pull request (a `lore/*` branch a write job was given) is ready
 * once the newest job of its branch succeeded and none is queued or
 * running, or once it was marked ready after that job ended, whatever its
 * end (#Q5221): a member turning a job's draft ready is as good as Land the
 * PR, for the edge and for the daily re-arm alike. A member's own pull
 * request (#Q5189) has no job to wait for, so what they open, green, is
 * landed.
 *
 * ## The wait
 *
 * Only a new readiness edge arms it, five minutes ahead, persisted on the
 * project (`landingDueAt`) with a delayed job keyed by its due time: a write
 * job's end (never the landing job's own), a pull request opened, its new
 * head sha or its draft marked ready, and a batch's end while ready pull requests
 * remain. Each edge pushes it back, so three epics ending minutes apart
 * make one batch. Neither the five-minute sweep nor any other row change
 * arms it.
 *
 * ## The daily re-arm (#Q5176)
 *
 * An edge can be lost: one before a deploy that shipped a lander fix, a
 * delivery dropped, a skip cleared without a new push. Once a day, on the
 * shared 3 a.m. cron, {@link rearm} gives its wait to every project with a
 * ready job pull request, no wait armed and no batch open, exactly as an
 * edge would, and the decision below runs as usual. It leaves alone what an
 * edge would not start: the `review` policy, a project whose jobs are
 * frozen or whose Prompts are off, and a pull request skipped at its head
 * sha. A second pass the same day finds the wait armed, or what it armed
 * already landed or waiting, and arms nothing new beyond it.
 *
 * ## The decision
 *
 * When the wait runs out the server claims it (a conditional write on the
 * due time) and, with no batch open:
 *
 * - one ready pull request, green and `clean`, is merged by the App
 *   (`lore`) or given GitHub's auto-merge (`github`), and no job starts;
 *   pending checks wait for their delivery, which decides again, and the
 *   wait reads them again from GitHub for a few hours in case it was
 *   lost; red, `dirty` or `behind` gets the landing job, as a batch of
 *   one;
 * - more, and that one when it needs work, open a batch (the one open batch
 *   per project is the claim across isolates) and start the
 *   `land` built-in on it. A refused start (no Agent host,
 *   Prompts off, jobs frozen) ends the batch `abandoned`.
 *
 * While a batch is open nothing else merges, lone pull requests included:
 * each merge to the base would put the landing pull request behind again.
 *
 * ## A batch held on the base's red (#Q5118)
 *
 * A landing run that finds its red is the base's (the base fails the same
 * check) records it with `landing_hold` and ends. The batch stays open and
 * held: no run is counted for it, nothing is given up, and a green and
 * clean pull request outside it still merges beside it (the base's fix
 * among them). The next merge into the base releases it: its landing
 * pull request is looked at again, and run again when still not
 * mergeable.
 *
 * ## The landing pull request
 *
 * Once its job ended, a green and `clean` landing pull request is merged by
 * the App or given auto-merge, by the same policy. One that stopped being
 * mergeable (the base moved, a check went red on a rerun, a merge queue
 * ejected it) gets the landing job again on the same batch, at most
 * {@link LandingBatchService.MAX_RUNS} runs in all; past that the App
 * closes it with a comment, the batch ends `abandoned`, its sources are
 * skipped at their head sha, and Plan comments on and tags their quests.
 * The merge itself completes the quests (Plan's merge hook, #Q5099).
 *
 * ## Policy
 *
 * `lore` (the default) merges through the App, and turns auto-merge on when
 * a merge queue refuses it; `github` turns auto-merge on; `review` starts
 * nothing and merges nothing.
 */
export class JobPullRequestLander {
  /**
   * The wait between the last readiness edge and the batch.
   */
  public static readonly WAIT_MINUTES = 5;

  /**
   * The landing job's fixed branch (#Q5100): never a source.
   */
  public static readonly LANDING_BRANCH = "lore/land";

  /**
   * The built-in that lands a batch.
   */
  public static readonly LANDING_PROMPT = "land";

  /**
   * The built-in that repairs a conflicting, failing, or skipped pull request
   * (#Q5545).
   */
  public static readonly FIX_PR_PROMPT = "fix-pr";

  /**
   * The subject of a landing job, as its `prepare` plans it.
   */
  public static readonly LANDING_SUBJECT = "landing_batch";

  /**
   * The reason shown when a pull request modifies `.github/workflows/` and the
   * installation has not granted `workflows: "write"` (#Q5413, #Q5570).
   */
  public static readonly WORKFLOWS_REASON =
    "Modifies .github/workflows/: this GitHub App installation lacks workflows write permission, so merge it on GitHub";

  /**
   * Whether a changed path touches GitHub's workflow directory (#Q5413): used
   * when an installation has not approved `workflows: "write"` yet (#Q5570).
   */
  public static isWorkflowPath(path: unknown): boolean {
    return typeof path === "string" && path.startsWith(".github/workflows/");
  }

  /**
   * How long an open batch may wait for its run to start or to open its
   * landing pull request before the sweep gives it up: past any job's
   * own time limit, so only a lost start or a lost end reaches it.
   */
  public static readonly ORPHAN_HOURS = 6;

  /**
   * How long after its job ended a lone pull request whose checks still
   * read pending has them read again at each wait (#Q5142): a check
   * delivery can be lost, and a repository with no CI reads pending for
   * good.
   */
  public static readonly PENDING_HOURS = 6;

  /**
   * How long a pull request nothing moves waits before it is called
   * stalled (#Q5205): past any continuation, recheck or wait.
   */
  public static readonly STALLED_HOURS = 2;

  /**
   * How many rows GitHub no longer lists as open the hourly reconcile reads
   * again by number, per project and pass (#Q5200).
   */
  public static readonly RECONCILE_READS = 10;

  /**
   * How far back the reconcile looks for a merged batch whose landed
   * sources GitHub still lists open (#Q5338).
   */
  public static readonly LANDED_REPAIR_DAYS = 3;

  /**
   * How long after its end a merged batch is left to close its own sources
   * before the reconcile looks at them (#Q5338).
   */
  public static readonly LANDED_SETTLE_MINUTES = 15;

  protected readonly log = $logger();
  protected readonly projects = $repository(projects);
  protected readonly jobs = $repository(hostJobs);
  protected readonly rows = $repository(pullRequests);
  protected readonly jobPullRequests = $inject(JobPullRequestService);
  protected readonly states = $inject(PullRequestStateService);
  protected readonly repositories = $inject(ProjectRepositoryService);
  protected readonly forges = $inject(CodeForgeRegistry);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly batches = $inject(LandingBatchService);
  protected readonly app = $inject(JobPullRequestApp);
  protected readonly dateTime = $inject(DateTimeProvider);

  protected questFlowBranchDiscoverer?: (
    projectId: number,
  ) => Promise<ReadonlyArray<QuestFlowLandingBranch>>;

  /**
   * Registers Plan's Quest Flow branch discoverer (#E243, #Q5740) so Lander
   * arms and starts `land` for `e/<n>` and `q/<id>` branches on
   * Lore Git repositories without requiring PR rows.
   */
  public registerQuestFlowBranchDiscoverer(
    discoverer: (
      projectId: number,
    ) => Promise<ReadonlyArray<QuestFlowLandingBranch>>,
  ): void {
    this.questFlowBranchDiscoverer = discoverer;
  }

  /**
   * The project's branches waiting to land (#Q5777): `e/<n>` of its landing
   * epics and `q/<id>` of its landing loose quests, as Plan finds them.
   */
  public async landingBranches(
    projectId: number,
  ): Promise<QuestFlowLandingBranch[]> {
    if (!this.questFlowBranchDiscoverer) return [];
    return [...(await this.questFlowBranchDiscoverer(projectId))];
  }

  /**
   * The project's landing job while one is queued or running (#Q5777): the
   * `land` job on {@link LANDING_BRANCH}, or one on a landing batch.
   */
  public async activeLandingJob(
    projectId: number,
  ): Promise<{ id: string; status: "queued" | "running" } | undefined> {
    const active = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        status: { inArray: ["queued", "running"] },
      },
      limit: 50,
    });
    const job = active.find((it) => this.isLandingJob(it));
    if (!job) return undefined;
    return {
      id: job.id,
      status: job.status === "running" ? "running" : "queued",
    };
  }

  protected isLandingJob(job: {
    input: { source?: { branch?: string } };
    subjectType?: string | null;
  }): boolean {
    return (
      job.input.source?.branch === JobPullRequestLander.LANDING_BRANCH ||
      job.subjectType === JobPullRequestLander.LANDING_SUBJECT
    );
  }

  protected async hasQuestFlowLandingBranches(
    projectId: number,
  ): Promise<boolean> {
    if (!this.questFlowBranchDiscoverer) return false;
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    if (project?.jobsFrozenAt) return false;
    const branches = await this.questFlowBranchDiscoverer(projectId);
    return branches.length > 0;
  }

  /**
   * The wait running out: one push per edge, keyed by the due time it
   * armed, so only the latest one finds its time still set.
   */
  public readonly wait = $job({
    name: "pull-requests.landing-wait",
    description:
      "Lands a project's ready job pull requests once five minutes passed since the last one became ready.",
    schema: z.object({ projectId: z.integer() }),
    retention: { ok: { days: 2 }, error: { days: 14 } },
    handler: async ({ payload }) => {
      await this.landDue(payload.projectId);
    },
  });

  /**
   * A lone pull request whose checks read pending, looked at again (#Q5142):
   * their delivery can be lost, and the decision reads them from GitHub.
   * Only while nothing else decides: no wait armed, no batch open.
   */
  public readonly recheck = $job({
    name: "pull-requests.landing-recheck",
    description:
      "Reads again the checks of a lone job pull request still pending, and lands it once they are green.",
    schema: z.object({ projectId: z.integer(), pullRequestId: z.text() }),
    retention: { ok: { days: 2 }, error: { days: 14 } },
    handler: async ({ payload }) => {
      await this.recheckLone(payload.projectId, payload.pullRequestId);
    },
  });

  protected readonly onStart = $hook({
    on: "start",
    handler: () => {
      this.states.onPullRequest(async (change) => {
        if (change.silent) return;
        const { row, before } = change;
        if (
          row.state === "merged" &&
          before?.state !== "merged" &&
          row.headRef !== JobPullRequestLander.LANDING_BRANCH
        ) {
          // The base moved: a batch held on its red runs again (#Q5118).
          await this.resumeHeld(change.connection.projectId, row).catch(
            (error) =>
              this.log.warn("Held landing batch not resumed", {
                projectId: change.connection.projectId,
                number: row.number,
                error,
              }),
          );
        }
        // A fork's head (`owner:branch`) is never landed: nothing to decide.
        if (row.headRef.includes(":")) return;
        await this.onRow(change.connection, row, before).catch((error) =>
          this.log.warn("Pull request change not handled by the lander", {
            projectId: change.connection.projectId,
            number: row.number,
            error,
          }),
        );
      });
      this.batches.onEnd(async ({ batch }) => {
        // A merge or a person's close frees the project: what is still
        // ready waits again. The lander's own abandon re-arms itself.
        if (batch.status === "merged" || batch.status === "closed") {
          await this.arm(batch.projectId);
        } else if (batch.status === "abandoned") {
          // What became ready while it was open waits again; its own
          // sources do not, or a failing run would loop.
          const sources = await this.batches.sourcesOf(batch.id);
          await this.arm(
            batch.projectId,
            new Set(sources.map((it) => it.pullRequestId)),
          );
        }
      });
    },
  });

  protected readonly onJobEnded = $hook({
    on: "host:job:ended",
    handler: async ({ job }) => {
      if (job.kind !== "agent") return;
      await this.onJobEnd(job).catch((error) =>
        this.log.warn("Job end not handled by the lander", {
          jobId: job.id,
          error,
        }),
      );
    },
  });

  // ---- edges ------------------------------------------------------------

  protected async onRow(
    connection: ProjectRepository,
    row: PullRequestRow,
    before: PullRequestRow | undefined,
  ): Promise<void> {
    const projectId = connection.projectId;
    if (row.headRef === JobPullRequestLander.LANDING_BRANCH) {
      await this.onLandingRow(projectId, row);
      return;
    }
    if (row.state !== "open") return;
    const reviewCleared =
      connection.codeProvider === "lore" &&
      before?.review === "changes_requested" &&
      row.review !== "changes_requested";
    const moved =
      !before ||
      before.headSha !== row.headSha ||
      (before.state === "draft" && row.state === "open") ||
      reviewCleared;
    if (moved) {
      const ready = await this.ready(projectId);
      if (ready.some((it) => it.row.id === row.id)) {
        await this.arm(projectId, undefined, ready);
      }
      return;
    }
    // A lone pull request that waited on its checks: their delivery
    // decides again, with no wait armed and no batch open.
    if (
      before.checks !== row.checks ||
      before.mergeableState !== row.mergeableState
    ) {
      const project = await this.projects.findOne({
        where: { id: { eq: projectId } },
      });
      if (project?.landingDueAt) return;
      if (!(await this.free(projectId))) return;
      if (!(await this.isReady(projectId, row))) return;
      await this.land(projectId);
    }
  }

  protected async onLandingRow(
    projectId: number,
    row: PullRequestRow,
  ): Promise<void> {
    if (row.state !== "open" && row.state !== "draft") return;
    const batch = await this.batches.openOf(projectId);
    if (!batch) return;
    if (!batch.landingPullRequestId) {
      await this.batches.setLandingPullRequest(batch.id, row.id);
    } else if (batch.landingPullRequestId !== row.id) {
      return;
    }
    await this.checkLanding(projectId);
  }

  protected async onJobEnd(job: HostJobSummary): Promise<void> {
    if (job.subjectType === JobPullRequestLander.LANDING_SUBJECT) {
      const batch = await this.batchOfRun(job);
      if (!batch || batch.status !== "open") return;
      // Held on the base's red: the next merge into the base resumes it.
      if (batch.heldAt) return;
      if (!batch.landingPullRequestId) {
        // Every source skipped, or the run stopped before opening one.
        // Never re-armed from here: a failing run would loop.
        await this.batches.end(
          batch.id,
          "abandoned",
          job.status === "succeeded"
            ? "The landing run opened no landing pull request: every source was skipped"
            : `The landing run ${job.status.replace("_", " ")} before opening a landing pull request`,
        );
        return;
      }
      await this.checkLanding(job.projectId);
      return;
    }
    if (job.input.source?.branch === JobPullRequestLander.LANDING_BRANCH) {
      // Quest Flow landing job ended (#E243, #Q5740): only re-arm after a
      // successful run in case new branches entered landing while it ran.
      if (job.status === "succeeded") {
        await this.arm(job.projectId);
      }
      return;
    }
    if (job.input.source?.mode !== "write") return;
    await this.arm(job.projectId);
  }

  /**
   * The open batch a landing run works: the one that recorded its job, or,
   * for a run that started queued behind another (its id unknown when it
   * was asked for), the open batch it names as its subject, which adopts
   * it.
   */
  async batchOfRun(job: {
    id: string;
    projectId: number;
    subjectType?: string;
    subjectId?: string;
  }): Promise<LandingBatch | undefined> {
    const recorded = await this.batches.ofJob(job.id);
    if (recorded) return recorded;
    if (job.subjectType !== JobPullRequestLander.LANDING_SUBJECT) {
      return undefined;
    }
    const open = await this.batches.openOf(job.projectId);
    if (!open || open.id !== job.subjectId) return undefined;
    if (open.jobId) return undefined;
    await this.batches.setJob(open.id, job.id);
    return { ...open, jobId: job.id };
  }

  /**
   * Look up the job row by id and resolve the open batch it lands, adopting
   * a queued run whose id was not recorded on the batch yet.
   */
  public async batchOfJobId(jobId: string): Promise<LandingBatch | undefined> {
    const job = await this.jobs.findOne({ where: { id: { eq: jobId } } });
    return job ? await this.batchOfRun(job) : undefined;
  }

  /**
   * Skip a pull request of the open landing batch by its project-scoped PR
   * number, returning `undefined` when no such pull request is a source of
   * that batch.
   */
  public async skipByNumber(
    batchId: string,
    projectId: number,
    number: number,
    reason: string,
  ): Promise<LandingBatchSource | undefined> {
    const row = await this.rows.findOne({
      where: { projectId: { eq: projectId }, number: { eq: number } },
    });
    return row ? await this.batches.skip(batchId, row.id, reason) : undefined;
  }

  /**
   * Arms the project's wait, five minutes ahead, when it has a ready pull
   * request and lands them: pushed back by each new edge. With `beyond`,
   * only a ready pull request outside it arms.
   */
  async arm(
    projectId: number,
    beyond?: Set<string>,
    preloadedReady?: LandablePullRequest[],
  ): Promise<boolean> {
    if ((await this.policyOf(projectId)) === "review") return false;
    const ready = preloadedReady ?? (await this.ready(projectId));
    const hasReadyPr = ready.some((it) => !beyond?.has(it.row.id));
    if (!hasReadyPr && !(await this.hasQuestFlowLandingBranches(projectId))) {
      return false;
    }
    const due = this.dateTime
      .now()
      .add(JobPullRequestLander.WAIT_MINUTES, "minute")
      .toISOString();
    await this.projects.updateById(projectId, { landingDueAt: due });
    await this.wait.push(
      { projectId },
      {
        key: `landing:${projectId}:${due}`,
        delay: [JobPullRequestLander.WAIT_MINUTES * 60, "seconds"],
      },
    );
    return true;
  }

  /**
   * The wait ran out: claimed by a conditional write on the due time, so
   * one isolate decides, then {@link land}. A due time still ahead was
   * pushed back by a later edge, whose own job decides.
   */
  async landDue(projectId: number): Promise<JobPullRequestLanding> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    const due = project?.landingDueAt;
    if (!due) return "nothing";
    if (due > this.dateTime.nowISOString()) return "nothing";
    const claimed = await this.projects.updateMany(
      { id: { eq: projectId }, landingDueAt: { eq: due } },
      { landingDueAt: null as never },
    );
    if (claimed.length === 0) return "nothing";
    try {
      return (await this.land(projectId)).outcome;
    } catch (error) {
      this.log.info("Job pull requests not landed", { projectId, error });
      return "nothing";
    }
  }

  /**
   * The recheck of a lone pull request whose checks read pending: decided
   * again unless a wait is armed or a batch is open, which decide instead,
   * or the row left pending meanwhile (its delivery decided).
   */
  async recheckLone(
    projectId: number,
    pullRequestId: string,
  ): Promise<JobPullRequestLanding> {
    const row = await this.rows.findOne({
      where: { id: { eq: pullRequestId } },
    });
    if (!row || row.state !== "open" || row.checks !== "pending") {
      return "nothing";
    }
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    if (!project || project.landingDueAt) return "nothing";
    if (!(await this.free(projectId))) return "nothing";
    if (!(await this.isReady(projectId, row))) return "nothing";
    try {
      return (await this.land(projectId)).outcome;
    } catch (error) {
      this.log.info("Job pull request not rechecked", { projectId, error });
      return "nothing";
    }
  }

  /**
   * Every five minutes: reconcile stuck open batches and left-open landed
   * sources (#Q5359), land due waits whose delayed job was lost, and check
   * the landing pull request of every open batch, whose mergeable state no
   * delivery announces. Arms nothing: {@link rearm} does, once a day.
   */
  async sweep(): Promise<Record<JobPullRequestLanding, number>> {
    const counts: Record<JobPullRequestLanding, number> = {
      merged: 0,
      "auto-merge": 0,
      landing: 0,
      waiting: 0,
      nothing: 0,
    };
    try {
      await this.reconcileOpenBatches();
    } catch (error) {
      this.log.warn("Open landing batches not reconciled", { error });
    }
    try {
      await this.closeLeftOpenSourcesInSweep();
    } catch (error) {
      this.log.warn("Left-open landed sources not closed", { error });
    }
    const now = this.dateTime.nowISOString();
    const due = await this.projects.findMany({
      where: { landingDueAt: { lte: now } },
      columns: ["id"],
      limit: 200,
    });
    for (const { id } of due) counts[await this.landDue(id)]++;
    for (const batch of await this.batches.openAll()) {
      try {
        if (await this.endOrphan(batch)) {
          counts.nothing++;
          continue;
        }
        counts[await this.checkLanding(batch.projectId)]++;
      } catch (error) {
        this.log.warn("Landing pull request not checked", {
          projectId: batch.projectId,
          error,
        });
      }
    }
    return counts;
  }

  /**
   * The daily re-arm (#Q5176): the wait armed, as an edge would, for every
   * project with an open pull request (a job's or a member's, #Q5189) that
   * {@link ready} keeps, no
   * wait armed and no batch open. Skips the `review` policy (in
   * {@link arm}), frozen jobs and Prompts off. At most 200 projects a pass,
   * like the due waits. Answers the projects armed.
   */
  async rearm(): Promise<number[]> {
    const rows = await this.rows.findMany({
      where: { state: { eq: "open" } },
      columns: ["projectId"],
      limit: 1000,
    });
    const projectIds = [...new Set(rows.map((it) => it.projectId))].slice(
      0,
      200,
    );
    const armed: number[] = [];
    for (const projectId of projectIds) {
      try {
        const project = await this.projects.findOne({
          where: { id: { eq: projectId } },
        });
        if (!project || project.landingDueAt || project.jobsFrozenAt) {
          continue;
        }
        if (await this.batches.openOf(projectId)) continue;
        if (!(await this.agentJobs.isOn(projectId))) continue;
        if (await this.arm(projectId)) armed.push(projectId);
      } catch (error) {
        this.log.warn("Landing wait not re-armed", { projectId, error });
      }
    }
    return armed;
  }

  /**
   * The hourly reconcile (#Q5200): Lore's open and draft rows set against
   * GitHub's own list of open pull requests, one read per connected
   * project. A row that disagrees on its state or head (a delivery lost,
   * or two of one second read in the wrong order) is written from GitHub
   * as a read and told to the listeners, so a draft turned ready arms the
   * wait like its edge would have. A row GitHub no longer lists as open is
   * read again by its number (merged or closed). Answers the rows fixed.
   */
  async reconcile(): Promise<number> {
    let fixed = 0;
    const rows = await this.rows.findMany({
      where: { state: { inArray: ["open", "draft"] } },
      limit: 1000,
    });
    const byProject = new Map<number, PullRequestRow[]>();
    for (const row of rows) {
      const list = byProject.get(row.projectId) ?? [];
      list.push(row);
      byProject.set(row.projectId, list);
    }
    const connections = await this.repositories.connectionsOf([
      ...byProject.keys(),
    ]);
    const listedByProject = new Map<
      number,
      Map<number, CodeForgePullRequest>
    >();
    for (const [projectId, held] of byProject) {
      const connection = connections.get(projectId);
      if (!connection) continue;
      try {
        fixed += await this.reconcileProject(
          projectId,
          held,
          connection,
          listedByProject,
        );
      } catch (error) {
        this.log.warn("Pull requests not reconciled with forge", {
          projectId,
          codeProvider: connection.codeProvider,
          error,
        });
      }
    }
    try {
      fixed += await this.closeLeftOpenSourcesFor(listedByProject);
    } catch (error) {
      this.log.warn("Left-open landed sources not closed", { error });
    }
    // Runs after reconcileProject so freshly discovered merges/closes are
    // repaired in the same pass (#Q5359).
    try {
      fixed += await this.reconcileOpenBatches(connections);
    } catch (error) {
      this.log.warn("Open landing batches not reconciled", { error });
    }
    return fixed;
  }

  /**
   * An open batch whose landing pull request's row already reads merged or
   * closed (#Q5338): the transition was written, but whatever acts on it
   * (Plan's landing: clear the quests, end the batch, close the sources)
   * never ran, or failed. The batch would hold the project's landing for
   * good, since only that transition ends it. The listeners are told again.
   *
   * When `landingPullRequestId` was never stored on the batch (#Q5359), a
   * `lore/land` pull request created at or after `batch.createdAt` (and not
   * owned by another batch) is linked first so an unlinked batch cannot
   * wedge landing permanently.
   *
   * Pre-reads all referenced landing pull requests and project connections in
   * batched queries to avoid per-batch N+1 reads (#Q5364).
   */
  protected async reconcileOpenBatches(
    knownConnections?: Map<number, ProjectRepository>,
  ): Promise<number> {
    const openBatches = await this.batches.openAll();
    if (openBatches.length === 0) return 0;

    const prIds = [
      ...new Set(
        openBatches.flatMap((it) =>
          it.landingPullRequestId ? [it.landingPullRequestId] : [],
        ),
      ),
    ];
    const prRows = prIds.length
      ? await this.rows.findMany({ where: { id: { inArray: prIds } } })
      : [];
    const prById = new Map(prRows.map((row) => [row.id, row]));

    // Only batches with no linked landing PR or whose linked PR already reads
    // merged/closed need a project connection or further work.
    const actionable = openBatches.filter((batch) => {
      if (!batch.landingPullRequestId) return true;
      const row = prById.get(batch.landingPullRequestId);
      return !!row && (row.state === "merged" || row.state === "closed");
    });
    if (actionable.length === 0) return 0;

    const connections = new Map<number, ProjectRepository | undefined>(
      knownConnections,
    );
    const missingProjectIds = [
      ...new Set(
        actionable
          .map((it) => it.projectId)
          .filter((id) => !connections.has(id)),
      ),
    ];
    if (missingProjectIds.length > 0) {
      const loaded = await this.repositories.connectionsOf(missingProjectIds);
      for (const projectId of missingProjectIds) {
        connections.set(projectId, loaded.get(projectId));
      }
    }

    let fixed = 0;
    for (const batch of actionable) {
      const connection = connections.get(batch.projectId);
      if (!connection) continue;
      let row: PullRequestRow | undefined;
      if (batch.landingPullRequestId) {
        row = prById.get(batch.landingPullRequestId);
      } else {
        row = await this.findUnlinkedLandingPullRequest(batch, connection);
        if (row) {
          await this.batches.setLandingPullRequest(batch.id, row.id);
        }
      }
      if (!row || (row.state !== "merged" && row.state !== "closed")) {
        continue;
      }
      this.log.warn(
        "Landing batch still open after its landing pull request ended: told again",
        {
          projectId: batch.projectId,
          batchId: batch.id,
          number: row.number,
          state: row.state,
        },
      );
      try {
        await this.states.retell(connection, row, { ...row, state: "open" });
      } catch (error) {
        this.log.warn("Landing batch not ended from its landing pull request", {
          projectId: batch.projectId,
          batchId: batch.id,
          error,
        });
        continue;
      }
      if (!(await this.batches.openOf(batch.projectId))) fixed++;
    }
    return fixed;
  }

  protected async findUnlinkedLandingPullRequest(
    batch: LandingBatch,
    connection: ProjectRepository,
  ): Promise<PullRequestRow | undefined> {
    const candidates = await this.rows.findMany({
      where: {
        projectId: { eq: batch.projectId },
        headRef: { eq: JobPullRequestLander.LANDING_BRANCH },
        createdAt: { gte: batch.createdAt },
      },
      orderBy: [{ column: "number", direction: "desc" }],
      limit: 10,
    });
    for (const candidate of candidates) {
      if (!this.repositories.sameRepository(candidate, connection)) continue;
      const owner = await this.batches.ofLandingPullRequest(candidate.id);
      if (owner && owner.id !== batch.id) continue;
      return candidate;
    }
    return undefined;
  }

  /**
   * Five-minute retry for landed source PRs of recent merged batches whose DB
   * row still reads `open` (#Q5359): re-reads each candidate from GitHub so a
   * source already closed (missed webhook) or pushed to since the batch took
   * it is never closed or commented on twice.
   */
  protected async closeLeftOpenSourcesInSweep(): Promise<number> {
    const now = this.dateTime.now();
    const since = now
      .subtract(JobPullRequestLander.LANDED_REPAIR_DAYS, "day")
      .toISOString();
    const settled = now
      .subtract(JobPullRequestLander.LANDED_SETTLE_MINUTES, "minute")
      .toISOString();
    const merged = await this.batches.recentMerged(since, settled, {
      limit: 200,
    });
    if (merged.length === 0) return 0;

    const sourcesByBatch = await this.batches.sourcesOfMany(
      merged.map((it) => it.id),
    );
    const landedSourcePrIds: string[] = [];
    for (const batch of merged) {
      for (const source of sourcesByBatch.get(batch.id) ?? []) {
        if (source.outcome === "landed") {
          landedSourcePrIds.push(source.pullRequestId);
        }
      }
    }
    if (landedSourcePrIds.length === 0) return 0;

    const openRows = await this.rows.findMany({
      where: {
        id: { inArray: [...new Set(landedSourcePrIds)] },
        state: { eq: "open" },
      },
    });
    if (openRows.length === 0) return 0;

    const openById = new Map(openRows.map((it) => [it.id, it]));
    const landingIds = [
      ...new Set(
        merged
          .map((it) => it.landingPullRequestId)
          .filter((id): id is string => !!id),
      ),
    ];
    const landingRows = landingIds.length
      ? await this.rows.findMany({ where: { id: { inArray: landingIds } } })
      : [];
    const landingById = new Map(landingRows.map((it) => [it.id, it]));
    const connections = await this.repositories.connectionsOf(
      merged.map((it) => it.projectId),
    );
    const openBatches = await this.batches.openAll();
    const heldSources = openBatches.length
      ? await this.batches.sourcesOfMany(openBatches.map((it) => it.id))
      : new Map<string, LandingBatchSource[]>();
    const heldIds = new Set<string>();
    for (const list of heldSources.values()) {
      for (const it of list) heldIds.add(it.pullRequestId);
    }

    let closed = 0;
    for (const batch of merged) {
      const landingRow = batch.landingPullRequestId
        ? landingById.get(batch.landingPullRequestId)
        : undefined;
      if (!landingRow) continue;
      const connection = connections.get(batch.projectId);
      if (!connection || !this.landingForgeOf(connection)) continue;
      for (const source of sourcesByBatch.get(batch.id) ?? []) {
        if (source.outcome !== "landed") continue;
        const row = openById.get(source.pullRequestId);
        if (!row) continue;
        // Skip before calling GitHub when the stored head already moved past
        // the SHA the batch landed so moved-head PRs are not re-polled every
        // 5 minutes.
        if (row.headSha !== source.headSha) continue;
        if (!this.repositories.sameRepository(row, connection)) continue;
        if (heldIds.has(row.id)) continue;
        const fresh = await this.states.reread(connection, row);
        if (!fresh || fresh.state !== "open") continue;
        if (fresh.headSha !== source.headSha) continue;
        this.log.warn("Landed source left open: closed by the sweep", {
          projectId: batch.projectId,
          batchId: batch.id,
          number: fresh.number,
        });
        if (await this.closeLandedSource(batch.projectId, fresh, landingRow)) {
          closed++;
        }
      }
    }
    return closed;
  }

  /**
   * The sources merged batches landed that GitHub still lists open across all
   * reconciled projects (#Q5338, #Q5364): one set of batched queries across
   * every project rather than per-project/per-batch N+1 queries. Each source
   * is commented on and closed as {@link closeLandedSource} does, unless its
   * head moved since the batch took it or an open batch holds it again.
   */
  protected async closeLeftOpenSourcesFor(
    listedByProject: Map<number, Map<number, CodeForgePullRequest>>,
  ): Promise<number> {
    if (listedByProject.size === 0) return 0;
    const now = this.dateTime.now();
    const since = now
      .subtract(JobPullRequestLander.LANDED_REPAIR_DAYS, "day")
      .toISOString();
    // A batch that just ended is still closing its sources itself.
    const settled = now
      .subtract(JobPullRequestLander.LANDED_SETTLE_MINUTES, "minute")
      .toISOString();
    const allMerged = await this.batches.recentMerged(since, settled, {
      projectIds: [...listedByProject.keys()],
      limit: 1000,
    });
    if (allMerged.length === 0) return 0;

    // Keep at most the 20 most recent settled merged batches per project.
    const countByProject = new Map<number, number>();
    const merged: LandingBatch[] = [];
    for (const batch of allMerged) {
      const count = countByProject.get(batch.projectId) ?? 0;
      if (count >= 20) continue;
      countByProject.set(batch.projectId, count + 1);
      merged.push(batch);
    }

    const sourcesByBatch = await this.batches.sourcesOfMany(
      merged.map((it) => it.id),
    );
    const landedByBatch = new Map<string, LandingBatchSource[]>();
    const prIds: string[] = [];
    for (const batch of merged) {
      const landed = (sourcesByBatch.get(batch.id) ?? []).filter(
        (it) => it.outcome === "landed",
      );
      if (landed.length === 0) continue;
      landedByBatch.set(batch.id, landed);
      for (const source of landed) prIds.push(source.pullRequestId);
      if (batch.landingPullRequestId) prIds.push(batch.landingPullRequestId);
    }
    if (landedByBatch.size === 0) return 0;

    const prRows = await this.rows.findMany({
      where: { id: { inArray: [...new Set(prIds)] } },
    });
    const prById = new Map(prRows.map((it) => [it.id, it]));

    const openBatches = await this.batches.openAll();
    const heldSources = openBatches.length
      ? await this.batches.sourcesOfMany(openBatches.map((it) => it.id))
      : new Map<string, LandingBatchSource[]>();
    const heldIds = new Set<string>();
    for (const list of heldSources.values()) {
      for (const it of list) heldIds.add(it.pullRequestId);
    }

    let closed = 0;
    for (const batch of merged) {
      const listed = listedByProject.get(batch.projectId);
      if (!listed || listed.size === 0) continue;
      const landed = landedByBatch.get(batch.id);
      if (!landed) continue;
      const landingRow = batch.landingPullRequestId
        ? prById.get(batch.landingPullRequestId)
        : undefined;
      if (!landingRow) continue;
      for (const source of landed) {
        const row = prById.get(source.pullRequestId);
        if (!row) continue;
        const fresh = listed.get(row.number);
        if (!fresh) continue;
        const head = fresh.headSha;
        if (!head || head !== source.headSha) continue;
        if (heldIds.has(row.id)) continue;
        this.log.warn("Landed source left open: closed by the reconcile", {
          projectId: batch.projectId,
          batchId: batch.id,
          number: row.number,
        });
        if (await this.closeLandedSource(batch.projectId, row, landingRow)) {
          closed++;
        }
      }
    }
    return closed;
  }

  /**
   * A source its batch landed: commented on, closed, and its `lore/` branch
   * deleted. Answers whether GitHub closed it.
   */
  async closeLandedSource(
    projectId: number,
    row: PullRequestRow,
    landingRow: PullRequestRow,
  ): Promise<boolean> {
    // Closed first, commented once closed: a close GitHub refuses is tried
    // again by the reconcile, and must not leave a comment each time.
    try {
      await this.app.close(projectId, row.number);
    } catch (error) {
      this.log.warn("Landed source not closed", {
        projectId,
        number: row.number,
        error,
      });
      return false;
    }
    await this.rows
      .updateMany(
        { id: { eq: row.id }, state: { eq: "open" } },
        { state: "closed", closedAt: this.dateTime.nowISOString() },
      )
      .catch((error) =>
        this.log.warn("Landed source row not marked closed", {
          projectId,
          number: row.number,
          error,
        }),
      );
    try {
      await this.app.comment(
        projectId,
        row.number,
        `Landed in #${landingRow.number} (${landingRow.url}), which Lore merged with the rest of its batch. Closed.`,
      );
    } catch (error) {
      this.log.warn("Landed source not commented on", {
        projectId,
        number: row.number,
        error,
      });
    }
    // GitHub's "delete head branches" never deletes a closed pull request's
    // branch, and a later write job on `lore/q<n>` would find the old shas.
    if (row.headRef.startsWith("lore/") && !row.headRef.includes(":")) {
      await this.app.deleteBranch(projectId, row.headRef).catch((error) =>
        this.log.warn("Landed source's branch not deleted", {
          projectId,
          branch: row.headRef,
          error,
        }),
      );
    }
    return true;
  }

  protected async reconcileProject(
    projectId: number,
    held: PullRequestRow[],
    knownConnection?: ProjectRepository,
    listedByProject?: Map<number, Map<number, CodeForgePullRequest>>,
  ): Promise<number> {
    const connection =
      knownConnection ?? (await this.repositories.connectionOf(projectId));
    const forge = connection ? this.landingForgeOf(connection) : undefined;
    if (!connection || !forge?.listPullRequests) return 0;
    const mine = held.filter((row) =>
      this.repositories.sameRepository(row, connection),
    );
    if (mine.length === 0) return 0;
    const listed = await forge.listPullRequests(connection, {
      state: "open",
      limit: 200,
    });
    const byNumber = new Map<number, CodeForgePullRequest>();
    for (const it of listed) {
      byNumber.set(it.number, it);
    }
    let fixed = 0;
    let gone = 0;
    for (const row of mine) {
      const fresh = byNumber.get(row.number);
      if (!fresh) {
        // Merged or closed with its delivery lost: read by its number, a
        // few a pass.
        if (gone++ >= JobPullRequestLander.RECONCILE_READS) continue;
        const read = await this.states.reread(connection, row);
        if (read && read.state !== row.state) fixed++;
        continue;
      }
      const state = fresh.state;
      const head = fresh.headSha;
      if (state === row.state && (!head || head === row.headSha)) continue;
      await this.states.upsertFromForge(connection, fresh, {
        event: "pull_request",
        action: "refreshed",
      });
      fixed++;
    }
    if (listedByProject) {
      if (byNumber.size > 0) listedByProject.set(projectId, byNumber);
    } else if (byNumber.size > 0) {
      fixed += await this.closeLeftOpenSourcesFor(
        new Map([[projectId, byNumber]]),
      );
    }
    if (fixed > 0) {
      this.log.info("Pull requests reconciled with forge", {
        projectId,
        codeProvider: connection.codeProvider,
        fixed,
      });
    }
    return fixed;
  }

  /**
   * An open batch with no landing pull request whose run is gone: its job
   * ended and the end was lost, or no job was recorded for longer than
   * {@link ORPHAN_HOURS} (a start lost between the claim and the run).
   * Ended `abandoned`, which frees the project.
   */
  protected async endOrphan(batch: LandingBatch): Promise<boolean> {
    if (batch.landingPullRequestId || batch.heldAt) return false;
    if (batch.jobId) {
      const job = await this.jobs.findOne({
        where: { id: { eq: batch.jobId } },
      });
      if (job && (job.status === "queued" || job.status === "running")) {
        return false;
      }
    } else if (!this.isOrphan(batch)) {
      return false;
    }
    const ended = await this.batches.end(
      batch.id,
      "abandoned",
      batch.jobId
        ? "The landing run ended before opening a landing pull request"
        : "The landing run never started",
    );
    return !!ended;
  }

  /**
   * Whether an open batch has had no recorded job for longer than
   * {@link ORPHAN_HOURS}.
   */
  protected isOrphan(batch: LandingBatch): boolean {
    const since = this.dateTime.of(batch.updatedAt);
    return this.dateTime
      .now()
      .isAfter(since.add(JobPullRequestLander.ORPHAN_HOURS, "hour"));
  }

  /**
   * The ready pull requests no other merger holds (#Q5201): one in GitHub's
   * merge queue, or whose auto-merge someone turned on (a member's `gh pr
   * merge --auto`, or the lander's own under the github policy), is
   * GitHub's to merge, and a batch taking it would race that merge. Read
   * from GitHub at the decision, since no delivery Lore keeps says
   * auto-merge. The one a member asked for is never held back.
   */
  protected async notHeld(
    connection: ProjectRepository,
    ready: LandablePullRequest[],
    include?: string,
  ): Promise<LandablePullRequest[]> {
    const forge = this.landingForgeOf(connection);
    if (ready.length === 0 || !forge) {
      return ready;
    }
    const workflowsAllowed = await this.canWriteWorkflows(connection);
    const out: LandablePullRequest[] = [];
    for (const it of ready) {
      if (
        !workflowsAllowed &&
        (await this.modifiesWorkflows(connection, it.row))
      ) {
        this.log.info(
          "Left for a person: modifies .github/workflows/ without workflows permission",
          {
            projectId: connection.projectId,
            codeProvider: connection.codeProvider,
            number: it.row.number,
          },
        );
        continue;
      }
      if (it.row.id === include) {
        out.push(it);
        continue;
      }
      if (it.row.queued) continue;
      const fresh = await forge
        .getPullRequest(connection, it.row.number)
        .catch(() => undefined);
      if (fresh?.autoMerge) {
        this.log.info("Left to forge auto-merge", {
          projectId: connection.projectId,
          codeProvider: connection.codeProvider,
          number: it.row.number,
        });
        continue;
      }
      out.push(it);
    }
    return out;
  }

  /**
   * Whether the connected repository's credentials can push and merge edits to
   * `.github/workflows/*` (#Q5570). Forges without a workflow-permission gate
   * answer `true`.
   */
  public async canWriteWorkflows(
    connection: ProjectRepository,
  ): Promise<boolean> {
    const forge = this.landingForgeOf(connection);
    if (!forge?.canWriteWorkflows) return true;
    return await forge.canWriteWorkflows(connection);
  }

  /**
   * Whether a pull request is blocked from automated pushes or merges because
   * it modifies `.github/workflows/*` and the installation lacks
   * `workflows: "write"` (#Q5570).
   */
  public async blocksWorkflows(
    connection: ProjectRepository,
    row: PullRequestRow,
  ): Promise<boolean> {
    if (await this.canWriteWorkflows(connection)) return false;
    return await this.modifiesWorkflows(connection, row);
  }

  /**
   * Starts the built-in `fix-pr` prompt on one pull request of the project
   * (#Q5545), reusing `PromptRunService` and `prepareFixPr` through
   * `AgentJobs.runBuiltin`.
   */
  public async fixPullRequest(request: {
    projectId: number;
    number: number;
    startedBy: string;
    user?: UserAccountToken;
  }): Promise<{ jobId: string }> {
    const started = await this.agentJobs.runBuiltin({
      projectId: request.projectId,
      name: JobPullRequestLander.FIX_PR_PROMPT,
      args: { pullRequest: String(request.number) },
      startedBy: request.startedBy,
      ...(request.user ? { user: request.user } : {}),
      cause: { kind: "hand" },
    });
    if (!started.jobId) {
      throw new ConflictError(
        `A fix-pr job for pull request #${request.number} is already in flight`,
      );
    }
    return { jobId: started.jobId };
  }

  /**
   * Whether a pull request modifies any file under `.github/workflows/`
   * (#Q5413), cached on the row for its current head sha. A forge without
   * `listPullRequestFiles` or a read failure answers `false` without
   * persisting so a transient error never freezes landing.
   */
  protected async modifiesWorkflows(
    connection: ProjectRepository,
    row: PullRequestRow,
  ): Promise<boolean> {
    if (typeof row.workflows === "boolean") return row.workflows;
    const forge = this.landingForgeOf(connection);
    if (!forge?.listPullRequestFiles) return false;
    try {
      const files = await forge.listPullRequestFiles(connection, row.number);
      const touches = files.some((file) =>
        JobPullRequestLander.isWorkflowPath(file),
      );
      await this.rows
        .updateMany(
          { id: { eq: row.id }, headSha: { eq: row.headSha } },
          { workflows: touches },
        )
        .catch(() => {});
      row.workflows = touches;
      return touches;
    } catch (error) {
      this.log.warn("Pull request files not read from forge", {
        projectId: connection.projectId,
        number: row.number,
        error,
      });
      return false;
    }
  }

  // ---- stalled ----------------------------------------------------------

  /**
   * The project's pull requests into its default branch that nothing will
   * move (#Q5203, #Q5205), each with why, once nothing moved for
   * {@link STALLED_HOURS}: a job's draft left by its job, a job's pull
   * request whose job did not succeed, a ready one with no wait armed and
   * no batch open. A skipped one, one in an open batch, the review policy
   * and a member's own draft are not stalled: each is a person's already,
   * and the first three show as such. Oldest first.
   */
  async stalled(
    projectId: number,
    preloaded?: {
      project?: Project;
      connection?: ProjectRepository | undefined;
      openJobs?: JobPullRequest[];
    },
  ): Promise<StalledPullRequest[]> {
    const project =
      preloaded?.project ??
      (await this.projects.findOne({ where: { id: { eq: projectId } } }));
    const policy = project?.jobMergePolicy ?? JOB_MERGE_POLICY_DEFAULT;
    if (policy === "review") return [];
    const connection =
      preloaded && "connection" in preloaded
        ? preloaded.connection
        : await this.repositories.connectionOf(projectId);
    if (!connection || !this.landingForgeOf(connection)) return [];
    // `landable` holds the jobs' drafts too: their job ended.
    const landable = await this.landable(
      projectId,
      connection,
      preloaded?.openJobs,
    );
    if (landable.length === 0) return [];
    const open = await this.batches.openOf(projectId);
    const inBatch = new Set(
      open
        ? (await this.batches.sourcesOf(open.id)).map((it) => it.pullRequestId)
        : [],
    );
    const armed = !!project?.landingDueAt;
    const cutoff = this.dateTime
      .now()
      .subtract(JobPullRequestLander.STALLED_HOURS, "hour")
      .toISOString();
    const workflowsAllowed = landable.some((it) => it.row.workflows)
      ? await this.canWriteWorkflows(connection)
      : true;
    const out: StalledPullRequest[] = [];
    const pastCutoff: Array<{ it: LandablePullRequest; since: string }> = [];
    for (const it of landable) {
      const { row, job } = it;
      if (inBatch.has(row.id)) continue;
      if (row.baseRef !== connection.defaultBranch) continue;
      if (row.headRef === JobPullRequestLander.LANDING_BRANCH) continue;
      // GitHub's last word, not the row's: Lore's own reads touch the row.
      const moved = row.githubUpdatedAt ?? row.updatedAt ?? "";
      const since = [moved, job?.endedAt ?? ""].sort().at(-1)!;
      if (
        row.state === "open" &&
        row.workflows &&
        !workflowsAllowed &&
        this.eligible(connection, row)
      ) {
        out.push({
          row,
          ...(job ? { job } : {}),
          why: "workflows",
          reason: JobPullRequestLander.WORKFLOWS_REASON,
          since: since || row.createdAt || "",
        });
        continue;
      }
      if (!since || since > cutoff) continue;
      pastCutoff.push({ it, since });
    }
    const skipped =
      pastCutoff.length > 0
        ? await this.batches.skippedPullRequestIds(
            pastCutoff.map(({ it: { row } }) => ({
              id: row.id,
              headSha: row.headSha,
            })),
          )
        : new Set<string>();
    for (const { it, since } of pastCutoff) {
      const { row, job } = it;
      if (skipped.has(row.id)) continue;
      const reason = job?.reason ? job.reason.slice(0, 300) : undefined;
      if (row.state === "draft") {
        if (job?.endedAt) {
          out.push({
            row,
            job,
            why: "unfinished",
            since,
            ...(reason ? { reason } : {}),
          });
        }
        continue;
      }
      if (job && job.status !== "succeeded" && !this.readiedAfter(it)) {
        out.push({
          row,
          job,
          why: "failed",
          since,
          ...(reason ? { reason } : {}),
        });
        continue;
      }
      if (
        (!row.workflows || workflowsAllowed) &&
        this.eligible(connection, row) &&
        !open &&
        !armed
      ) {
        out.push({ row, ...(job ? { job } : {}), why: "idle", since });
      }
    }
    return out.sort((a, b) => a.since.localeCompare(b.since));
  }

  // ---- readiness --------------------------------------------------------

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
   * The project's pull requests ready to land, oldest first: its job
   * pull requests, by their job's end, and its members' own (#Q5189), by
   * when they were opened. With `include`, that row is ready whatever its
   * job's end (a member asked).
   */
  async ready(
    projectId: number,
    include?: string,
  ): Promise<LandablePullRequest[]> {
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || !this.landingForgeOf(connection)) return [];
    const landable = await this.landable(projectId, connection);
    const workflowsAllowed = landable.some((it) => it.row.workflows)
      ? await this.canWriteWorkflows(connection)
      : true;
    const candidates: LandablePullRequest[] = [];
    for (const it of landable) {
      if (!this.eligible(connection, it.row)) continue;
      if (it.row.workflows && !workflowsAllowed) continue;
      if (this.reviewBlocksLanding(connection, it.row.review)) {
        continue;
      }
      if (
        it.job &&
        it.row.id !== include &&
        it.job.status !== "succeeded" &&
        !this.readiedAfter(it)
      ) {
        continue;
      }
      candidates.push(it);
    }
    const skipped = await this.batches.skippedPullRequestIds(
      candidates
        .filter((it) => it.row.id !== include)
        .map((it) => ({ id: it.row.id, headSha: it.row.headSha })),
    );
    return candidates.filter(
      (it) => it.row.id === include || !skipped.has(it.row.id),
    );
  }

  /**
   * Every open pull request the lander looks at: the job pull requests
   * left open, and the members' own (#Q5189), any branch of the repository
   * but a job's (`lore/*`, which waits for its job), the landing branch, and
   * any branch an agent write job (such as `fix-pr`, #Q5545) is currently
   * working on.
   */
  protected async landable(
    projectId: number,
    connection: ProjectRepository,
    openJobs?: JobPullRequest[],
  ): Promise<LandablePullRequest[]> {
    const [jobs, members] = await Promise.all([
      openJobs
        ? Promise.resolve(openJobs)
        : this.jobPullRequests.open(projectId, connection),
      this.rows.findMany({
        where: {
          projectId: { eq: projectId },
          ...this.repositories.keyWhere(connection),
          state: { eq: "open" },
        },
        limit: 200,
      }),
    ]);
    const memberRows = members.filter(
      (row) => !row.headRef.startsWith("lore/"),
    );
    const active =
      memberRows.length > 0 ? await this.activeWriteJobs(projectId) : undefined;
    const all: LandablePullRequest[] = [
      ...jobs,
      ...(active
        ? memberRows.filter((row) => !active.byBranch.has(row.headRef))
        : memberRows
      ).map((row) => ({ row })),
    ];
    return all.sort((a, b) => this.since(a).localeCompare(this.since(b)));
  }

  /**
   * When a pull request became the lander's: its job's end, or the time a
   * member's was opened.
   */
  protected since(it: LandablePullRequest): string {
    return it.job
      ? (it.job.endedAt ?? it.job.queuedAt)
      : (it.row.createdAt ?? "");
  }

  /**
   * Whether a job's pull request was marked ready after its job ended
   * (#Q5221): a member's fix of a draft the job left (`unfinished`) or of a
   * failed job's, as good as Land the PR. A job still queued or running
   * keeps it waiting, and a pull request its job opened ready, then failed,
   * is not one.
   */
  protected readiedAfter(it: LandablePullRequest): boolean {
    const { row, job } = it;
    if (!job?.endedAt || !row.readyAt) return false;
    if (job.status === "queued" || job.status === "running") return false;
    return Date.parse(row.readyAt) > Date.parse(job.endedAt);
  }

  protected async isReady(
    projectId: number,
    row: PullRequestRow,
  ): Promise<boolean> {
    return (await this.ready(projectId)).some((it) => it.row.id === row.id);
  }

  /**
   * Lore lands a pull request on the repository's own branch (a fork's head
   * reads `owner:branch`), never the landing branch, into its default
   * branch, open: a job's, or a member's own (#Q5189).
   */
  eligible(connection: ProjectRepository, row: PullRequestRow): boolean {
    return (
      row.state === "open" &&
      this.repositories.sameRepository(row, connection) &&
      row.headRef !== JobPullRequestLander.LANDING_BRANCH &&
      !row.headRef.includes(":") &&
      row.baseRef === connection.defaultBranch
    );
  }

  // ---- the decision -----------------------------------------------------

  /**
   * The decision once the wait ran out, or at once for Land now: a lone
   * pull request merged or waited for, or a batch opened and its landing
   * job started.
   */
  async land(
    projectId: number,
    options: {
      byHand?: boolean;
      startedBy?: string;
      include?: string;
      notes?: Map<string, string>;
    } = {},
  ): Promise<{ outcome: JobPullRequestLanding; jobId?: string }> {
    const policy = await this.policyOf(projectId);
    if (policy === "review") return { outcome: "nothing" };
    const open = await this.batches.openOf(projectId);
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || !this.landingForgeOf(connection)) {
      if (open) return { outcome: "nothing" };
      return await this.landQuestFlow(projectId, options);
    }
    if (open?.heldAt) {
      return {
        outcome: await this.landBesideHeld(
          connection,
          policy,
          open,
          options.include,
        ),
      };
    }
    if (open) return { outcome: "nothing" };
    const ready = await this.notHeld(
      connection,
      await this.ready(projectId, options.include),
      options.include,
    );
    if (ready.length === 0) {
      return await this.landQuestFlow(projectId, options);
    }
    if (ready.length === 1) {
      const lone = await this.lone(connection, policy, ready[0]!.row);
      if (lone === "blocked") {
        return { outcome: "waiting" };
      }
      if (lone === "settling") {
        // Green, its mergeable state not settled: no delivery says when it
        // does, so the wait looks again.
        await this.arm(projectId);
        return { outcome: "waiting" };
      }
      if (
        lone === "pending" &&
        this.recentlyEnded(ready[0]!) &&
        this.landingForgeOf(connection)?.refreshChecks
      ) {
        // Its checks still pending: their delivery decides, and a recheck
        // reads them again from GitHub in case it was lost (#Q5142), for
        // {@link PENDING_HOURS} after its job ended, so a repository with
        // no CI is not read forever.
        await this.recheck.push(
          { projectId, pullRequestId: ready[0]!.row.id },
          {
            // One per pull request and wait: the decisions of one stretch
            // of five minutes push one recheck.
            key: `landing-recheck:${ready[0]!.row.id}:${Math.floor(this.dateTime.nowMillis() / (JobPullRequestLander.WAIT_MINUTES * 60_000))}`,
            delay: [JobPullRequestLander.WAIT_MINUTES * 60, "seconds"],
          },
        );
      }
      // A member asked to land a pull request whose job did not succeed: it
      // is ready for this call only, so the landing job waits on its
      // checks rather than a later delivery that would not take it.
      const asked = options.include === ready[0]!.row.id;
      const waiting = lone === "waiting" || lone === "pending";
      if (lone !== "work" && !(waiting && asked)) {
        return { outcome: waiting ? "waiting" : lone };
      }
    }
    const carriers = await this.batches.carriersOf(
      projectId,
      ready.map((it) => it.row.url),
    );
    const opened = await this.batches.open(
      projectId,
      ready.map(({ row }) => {
        const carried = carriers.get(row.url);
        const note = options.notes?.get(row.id);
        return {
          pullRequestId: row.id,
          headSha: row.headSha,
          ...(carried?.questIds.length ? { questIds: carried.questIds } : {}),
          ...(carried?.epicIds.length ? { epicIds: carried.epicIds } : {}),
          ...(note ? { note } : {}),
        };
      }),
    );
    // Another isolate opened one first.
    if (!opened) return { outcome: "nothing" };
    const startedBy =
      options.startedBy ??
      ready.findLast((it) => it.job)?.job?.startedBy ??
      (await this.ownerOf(projectId));
    const jobId = await this.startRun(opened.batch, {
      ...(startedBy ? { startedBy } : {}),
      ...(options.byHand ? { byHand: true } : {}),
    });
    return jobId ? { outcome: "landing", jobId } : { outcome: "nothing" };
  }

  /**
   * Starts `land` in Quest Flow mode (branch-native landing
   * without PR rows, #E243, #Q5740) when a Lore Git project has landing
   * `e/<n>` or `q/<id>` branches and no landing job is currently active.
   */
  protected async landQuestFlow(
    projectId: number,
    options: {
      byHand?: boolean;
      startedBy?: string;
    } = {},
  ): Promise<{ outcome: JobPullRequestLanding; jobId?: string }> {
    if (!(await this.hasQuestFlowLandingBranches(projectId))) {
      return { outcome: "nothing" };
    }
    const activeJobs = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        status: { inArray: ["queued", "running"] },
      },
      limit: 50,
    });
    if (activeJobs.some((job) => this.isLandingJob(job))) {
      return { outcome: "nothing" };
    }
    const startedBy = options.startedBy ?? (await this.ownerOf(projectId));
    if (!startedBy) return { outcome: "nothing" };
    try {
      const started = await this.agentJobs.runBuiltin({
        projectId,
        name: JobPullRequestLander.LANDING_PROMPT,
        startedBy,
        cause: {
          kind: "landing",
          ...(options.byHand ? { byHand: true } : {}),
        },
      });
      const jobId = started.jobId ?? started.queuedBehind;
      return jobId ? { outcome: "landing", jobId } : { outcome: "nothing" };
    } catch (error) {
      if (options.byHand) throw error;
      this.log.info("Quest Flow landing job not started", {
        projectId,
        error,
      });
      return { outcome: "nothing" };
    }
  }

  /**
   * A lone ready pull request: merged or given auto-merge when green and
   * clean, waited for while its checks run, `work` for the landing job
   * when red or in conflict.
   */
  protected async lone(
    connection: ProjectRepository,
    policy: JobMergePolicy,
    row: PullRequestRow,
  ): Promise<
    | "merged"
    | "auto-merge"
    | "waiting"
    | "pending"
    | "settling"
    | "blocked"
    | "work"
  > {
    const fresh = await this.refresh(connection, row);
    if (!fresh) return "waiting";
    if (fresh.headSha !== row.headSha) return "waiting";
    if (this.reviewBlocksLanding(connection, fresh.review)) return "blocked";
    if (fresh.checks === "failing") return "work";
    if (fresh.mergeable === "dirty" || fresh.mergeable === "behind") {
      return "work";
    }
    if (fresh.checks === "pending") return "pending";
    if (!this.checksReady(connection, fresh.checks)) return "waiting";
    if (fresh.mergeable !== "clean") return "settling";
    // Verified on an older main (#Q5207): the landing job stacks it on
    // today's, and Verify runs on what main would become.
    if (await this.behindBase(connection, fresh.headSha)) return "work";
    return await this.mergeByPolicy(connection, policy, row);
  }

  /**
   * Whether a PR's checks rollup satisfies landing: `"passing"` everywhere,
   * plus `"none"` on native Lore PRs when no commit statuses exist yet
   * (#Q5443). Once any status exists for `headSha`, `"passing"` is required.
   */
  protected checksReady(
    connection: ProjectRepository,
    checks: string,
  ): boolean {
    return (
      checks === "passing" ||
      (connection.codeProvider === "lore" && checks === "none")
    );
  }

  /**
   * Native Lore PRs with `changes_requested` never auto-merge (#E225 review
   * decision #1, #Q5443); `none` and `approved` are allowed.
   */
  protected reviewBlocksLanding(
    connection: ProjectRepository,
    review: PullRequestRow["review"],
  ): boolean {
    return connection.codeProvider === "lore" && review === "changes_requested";
  }

  /**
   * Compares a head against the default branch's tip (#Q5207, #Q5533). A
   * forge that cannot compare, or fails the request, answers `undefined`.
   */
  protected async compareWithBase(
    connection: ProjectRepository,
    headSha: string,
  ): Promise<CodeForgeCompareResult | undefined> {
    if (!headSha) return undefined;
    const forge = this.landingForgeOf(connection);
    if (!forge?.compareCommits) return undefined;
    try {
      return await forge.compareCommits(
        connection,
        connection.defaultBranch,
        headSha,
      );
    } catch (error) {
      this.log.warn("A head not compared with the default branch", {
        projectId: connection.projectId,
        headSha,
        error,
      });
      return undefined;
    }
  }

  /**
   * Whether a head lacks the default branch's tip (#Q5207): what CI
   * verified on it is not what the default branch would become, so it is
   * never merged as it stands. This guard is why no second Verify runs on
   * the merge (a merge queue, or Verify on `main`). A forge that cannot say
   * answers not behind, as before the guard.
   */
  protected async behindBase(
    connection: ProjectRepository,
    headSha: string,
  ): Promise<boolean> {
    const compared = await this.compareWithBase(connection, headSha);
    return (compared?.behindBy ?? 0) > 0;
  }

  /**
   * Whether a diverged landing PR's head tree already equals the default
   * branch tip's tree (#Q5533): the signature of a GitHub partial/ghost
   * rebase-merge, where `main` advanced to rebased copies of the exact same
   * commits while the PR stayed open.
   *
   * Requires non-zero commits on both sides (`aheadBy > 0` and
   * `behindBy > 0`), matching non-empty tree SHAs on `base` and `head`, and
   * a merge-base tree SHA distinct from `headTreeSha` (when reported) so a
   * legitimately empty PR with zero tree change is never falsely treated as
   * merged.
   */
  protected isGhostMerged(
    compared: CodeForgeCompareResult | undefined,
  ): boolean {
    if (!compared) return false;
    if (compared.aheadBy <= 0 || compared.behindBy <= 0) return false;
    if (!compared.baseTreeSha || !compared.headTreeSha) return false;
    if (compared.baseTreeSha !== compared.headTreeSha) return false;
    if (
      compared.mergeBaseTreeSha &&
      compared.mergeBaseTreeSha === compared.headTreeSha
    ) {
      return false;
    }
    return true;
  }

  /**
   * Whether nothing holds the project's merges: no batch open, or one held
   * on the base's red (#Q5118), beside which a lone pull request merges.
   */
  protected async free(projectId: number): Promise<boolean> {
    const open = await this.batches.openOf(projectId);
    return !open || !!open.heldAt;
  }

  /**
   * Beside a batch held on the base's red (#Q5118): its landing pull
   * request goes nowhere until the base moves, so each ready pull request
   * outside it that is green and clean merges, the base's fix among them.
   * Nothing else: a red one waits for the batch, no job starts.
   */
  protected async landBesideHeld(
    connection: ProjectRepository,
    policy: JobMergePolicy,
    batch: LandingBatch,
    include?: string,
  ): Promise<JobPullRequestLanding> {
    const held = new Set(
      (await this.batches.sourcesOf(batch.id)).map((it) => it.pullRequestId),
    );
    const workflowsAllowed = await this.canWriteWorkflows(connection);
    let outcome: JobPullRequestLanding = "nothing";
    for (const it of await this.ready(batch.projectId, include)) {
      if (held.has(it.row.id)) continue;
      if (
        !workflowsAllowed &&
        (await this.modifiesWorkflows(connection, it.row))
      ) {
        continue;
      }
      const lone = await this.lone(connection, policy, it.row);
      if (lone === "merged" || lone === "auto-merge") {
        outcome = outcome === "merged" ? outcome : lone;
      } else if (outcome === "nothing") {
        outcome = "waiting";
      }
    }
    return outcome;
  }

  /**
   * A pull request merged into the base: a batch held on the base's red
   * (#Q5118) is released and runs again, or merges if its landing pull
   * request turned green and clean meanwhile.
   */
  async resumeHeld(
    projectId: number,
    row: PullRequestRow,
  ): Promise<JobPullRequestLanding> {
    const batch = await this.batches.openOf(projectId);
    if (!batch?.heldAt) return "nothing";
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || row.baseRef !== connection.defaultBranch) {
      return "nothing";
    }
    if (row.repositoryId !== connection.repositoryId) return "nothing";
    const released = await this.batches.release(batch.id);
    if (!released) return "nothing";
    this.log.info("Held landing batch resumed", {
      projectId,
      batchId: batch.id,
      number: row.number,
    });
    if (released.landingPullRequestId) {
      return await this.checkLanding(projectId);
    }
    const startedBy =
      (await this.startedByOf(released)) ?? (await this.ownerOf(projectId));
    const jobId = await this.startRun(released, startedBy ? { startedBy } : {});
    return jobId ? "landing" : "nothing";
  }

  /**
   * Whether a job ended less than {@link PENDING_HOURS} ago: while it did,
   * its pull request's pending checks are read again at each wait.
   */
  protected recentlyEnded(it: LandablePullRequest): boolean {
    // A member's pull request: from its last word from GitHub, a push.
    const at = it.job
      ? it.job.endedAt
      : (it.row.githubUpdatedAt ?? it.row.updatedAt);
    if (!at) return true;
    return this.dateTime
      .now()
      .isBefore(
        this.dateTime.of(at).add(JobPullRequestLander.PENDING_HOURS, "hour"),
      );
  }

  /**
   * Counts one more landing run on the batch and starts it, or ends the
   * batch `abandoned` when the start is refused. Answers the job, if any.
   * By hand, the refusal is thrown once the batch ended.
   */
  protected async startRun(
    batch: LandingBatch,
    options: { startedBy?: string; byHand?: boolean },
  ): Promise<string | undefined> {
    if (!(await this.batches.rerun(batch.id))) return undefined;
    if (!options.startedBy) {
      await this.batches.end(
        batch.id,
        "abandoned",
        "Nobody to run the landing job as: the project has no owner",
      );
      return undefined;
    }
    try {
      const started = await this.agentJobs.runBuiltin({
        projectId: batch.projectId,
        name: JobPullRequestLander.LANDING_PROMPT,
        startedBy: options.startedBy,
        cause: {
          kind: "landing",
          ...(options.byHand ? { byHand: true } : {}),
        },
      });
      const jobId = started.jobId ?? started.queuedBehind;
      if (started.jobId) await this.batches.setJob(batch.id, started.jobId);
      return jobId;
    } catch (error) {
      await this.batches.end(
        batch.id,
        "abandoned",
        `The landing job did not start: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (options.byHand) throw error;
      this.log.info("Landing job not started", {
        projectId: batch.projectId,
        error,
      });
      return undefined;
    }
  }

  /**
   * The open batch's landing pull request, once its job ended: merged or
   * given auto-merge when green and clean, run again when it stopped being
   * mergeable, given up on past the last run.
   */
  async checkLanding(projectId: number): Promise<JobPullRequestLanding> {
    const batch = await this.batches.openOf(projectId);
    if (!batch?.landingPullRequestId) return "nothing";
    // Held on the base's red (#Q5118): no run is counted and nothing given
    // up until a merge into the base resumes it.
    if (batch.heldAt) return "waiting";
    if (batch.jobId) {
      const job = await this.jobs.findOne({
        where: { id: { eq: batch.jobId } },
      });
      if (job?.status === "queued" || job?.status === "running") {
        return "waiting";
      }
    }
    // A run counted whose job is not recorded yet: started by another
    // isolate, or queued behind a running one. Its end decides.
    if (!batch.jobId && batch.runs > 0 && !this.isOrphan(batch)) {
      return "waiting";
    }
    const row = await this.rows.findOne({
      where: { id: { eq: batch.landingPullRequestId } },
    });
    if (!row || row.state !== "open") return "nothing";
    const policy = await this.policyOf(projectId);
    if (policy === "review") return "nothing";
    const connection = await this.repositories.connectionOf(projectId);
    if (!connection || !this.landingForgeOf(connection)) return "nothing";
    // Every source merged or closed outside the batch (#Q5202): a member
    // merged them, so the landing pull request holds nothing to land, and a
    // run would only reset it.
    if (await this.landedOutside(batch)) {
      await this.endLandedOutside(batch, row);
      return "nothing";
    }
    const fresh = await this.refresh(connection, row);
    if (!fresh) return "waiting";
    if (this.reviewBlocksLanding(connection, fresh.review)) return "waiting";
    const checksOk = this.checksReady(connection, fresh.checks);
    // Compare against the default branch whenever the PR is passing+clean or
    // reports behind/dirty (#Q5207, #Q5533): a ghost rebase-merge leaves the
    // PR open while advancing `defaultBranch` to the exact same tree SHA,
    // which would otherwise cause `stuck` to loop redundant landing runs.
    const compared =
      (checksOk && fresh.mergeable === "clean") ||
      fresh.mergeable === "behind" ||
      fresh.mergeable === "dirty"
        ? await this.compareWithBase(connection, fresh.headSha)
        : undefined;
    if (this.isGhostMerged(compared)) {
      await this.reconcileGhostMerged(
        connection,
        batch,
        row,
        fresh.headSha,
        compared!,
      );
      return "merged";
    }
    // A merge queue that ejected it turned auto-merge off: its checks or
    // its base say why, below.
    // Behind the default branch's tip (#Q5207), as GitHub says it only
    // under a strict ruleset: built again on today's main, never merged.
    const stuck =
      fresh.checks === "failing" ||
      fresh.mergeable === "dirty" ||
      fresh.mergeable === "behind" ||
      (checksOk &&
        fresh.mergeable === "clean" &&
        (compared?.behindBy ?? 0) > 0);
    if (stuck) {
      if (batch.runs >= LandingBatchService.MAX_RUNS) {
        await this.giveUp(batch, row, fresh);
        return "nothing";
      }
      const startedBy =
        (await this.startedByOf(batch)) ?? (await this.ownerOf(projectId));
      const jobId = await this.startRun(batch, startedBy ? { startedBy } : {});
      return jobId ? "landing" : "nothing";
    }
    if (!checksOk || fresh.mergeable !== "clean") {
      // GitHub's auto-merge waits on the checks itself.
      if (policy === "github" && !fresh.autoMerge) {
        if (await this.autoMerge(projectId, row.number)) {
          return "auto-merge";
        }
      }
      return "waiting";
    }
    return await this.mergeByPolicy(connection, policy, row);
  }

  /**
   * Whether every source the batch took is merged or closed already, none
   * through the landing pull request (#Q5202).
   */
  protected async landedOutside(batch: LandingBatch): Promise<boolean> {
    const taken = (await this.batches.sourcesOf(batch.id)).filter(
      (it) => it.outcome !== "skipped",
    );
    if (taken.length === 0) return false;
    const rows = await this.rows.findMany({
      where: { id: { inArray: taken.map((it) => it.pullRequestId) } },
      columns: ["id", "state"],
    });
    return (
      rows.length === taken.length &&
      rows.every((it) => it.state === "merged" || it.state === "closed")
    );
  }

  /**
   * The batch whose sources all landed outside it (#Q5202): ended `closed`
   * with no run, and its landing pull request closed by the App with a
   * comment saying why. What else is ready waits again (the end's listener).
   */
  protected async endLandedOutside(
    batch: LandingBatch,
    row: PullRequestRow,
  ): Promise<void> {
    const reason = `Every source of landing pull request #${row.number} was merged or closed outside it: nothing is left to land.`;
    const ended = await this.batches.end(batch.id, "closed", reason);
    if (!ended) return;
    this.log.info("Landing batch closed: its sources landed outside it", {
      projectId: batch.projectId,
      batchId: batch.id,
      number: row.number,
    });
    await this.app
      .comment(batch.projectId, row.number, `${reason} Lore closes it.`)
      .catch((error) =>
        this.log.warn("Landing pull request not commented on", {
          number: row.number,
          error,
        }),
      );
    await this.app.close(batch.projectId, row.number).catch((error) =>
      this.log.warn("Landing pull request not closed", {
        number: row.number,
        error,
      }),
    );
  }

  /**
   * Reconciles a landing pull request that GitHub ghost-merged onto the
   * default branch while leaving the pull request open (#Q5533): marks the
   * landing row `merged` and notifies listeners (so Plan clears landing
   * quests, ends the batch `merged` and closes its source pull requests),
   * falls back to ending the batch and closing sources directly when no Plan
   * listener is active, and closes the superseded landing pull request on the
   * forge with a comment explaining why.
   */
  protected async reconcileGhostMerged(
    connection: ProjectRepository,
    batch: LandingBatch,
    row: PullRequestRow,
    freshHeadSha: string,
    compared: CodeForgeCompareResult,
  ): Promise<void> {
    const claimed = await this.rows.updateMany(
      { id: { eq: row.id }, state: { eq: "open" } },
      {
        state: "merged",
        mergedAt: this.dateTime.nowISOString(),
        queued: false,
      },
    );
    if (claimed.length === 0) return;
    const mergedRow = await this.rows.getById(row.id);
    this.log.warn(
      "Landing pull request head tree already matches default branch (ghost-merged): reconciling as merged",
      {
        projectId: batch.projectId,
        batchId: batch.id,
        number: row.number,
        headSha: freshHeadSha || row.headSha,
        treeSha: compared.headTreeSha,
        aheadBy: compared.aheadBy,
        behindBy: compared.behindBy,
      },
    );
    await this.states.retell(connection, mergedRow, row);
    const reason = `Landing pull request #${row.number} head tree already matches ${connection.defaultBranch} (ghost-merged): reconciled as merged.`;
    const ended = await this.batches.end(batch.id, "merged", reason);
    if (!ended) {
      await this.batches.recordReasonIfEmpty(batch.id, reason);
    } else {
      const landed = (await this.batches.sourcesOf(batch.id)).filter(
        (it) => it.outcome !== "skipped",
      );
      if (landed.length > 0) {
        const sourceRows = await this.rows.findMany({
          where: { id: { inArray: landed.map((it) => it.pullRequestId) } },
        });
        for (const sourceRow of sourceRows) {
          await this.closeLandedSource(batch.projectId, sourceRow, mergedRow);
        }
      }
    }
    await this.app
      .comment(
        batch.projectId,
        row.number,
        `The head tree of landing pull request #${row.number} already matches \`${connection.defaultBranch}\` (its commits were merged onto \`${connection.defaultBranch}\` while the pull request stayed open). Lore reconciled the batch as merged and closes this pull request.`,
      )
      .catch((error) =>
        this.log.warn("Ghost-merged landing pull request not commented on", {
          number: row.number,
          error,
        }),
      );
    await this.app.close(batch.projectId, row.number).catch((error) =>
      this.log.warn("Ghost-merged landing pull request not closed", {
        number: row.number,
        error,
      }),
    );
  }

  /**
   * Past the last run: the App closes the landing pull request with a
   * comment, the batch ends `abandoned` with its quests flagged, each source
   * is skipped at its head sha, and what else is ready waits again.
   */
  protected async giveUp(
    batch: LandingBatch,
    row: PullRequestRow,
    fresh: { checks: string; mergeable: string },
  ): Promise<void> {
    const why =
      fresh.checks === "failing"
        ? "a check is still red"
        : `it is ${fresh.mergeable} with its base`;
    const reason = `Landing pull request #${row.number} (${row.url}) is still not mergeable after ${LandingBatchService.MAX_RUNS} landing runs: ${why}.`;
    const sources = await this.batches.sourcesOf(batch.id);
    // Ended first: the close below then finds no open batch to end.
    const ended = await this.batches.end(batch.id, "abandoned", reason, {
      flagQuests: true,
    });
    if (!ended) return;
    for (const source of sources) {
      if (source.outcome === "skipped") continue;
      await this.batches.skip(batch.id, source.pullRequestId, reason);
    }
    await this.app
      .comment(
        batch.projectId,
        row.number,
        `${reason} Lore closes it; each source stays open, and its quests are tagged needs-answer.`,
      )
      .catch((error) =>
        this.log.warn("Landing pull request not commented on", {
          number: row.number,
          error,
        }),
      );
    await this.app.close(batch.projectId, row.number).catch((error) =>
      this.log.warn("Landing pull request not closed", {
        number: row.number,
        error,
      }),
    );
    await this.arm(batch.projectId);
  }

  // ---- the merge --------------------------------------------------------

  /**
   * The project's policy on a green, clean pull request: `lore` merges
   * through the App, falling back to auto-merge when a merge queue refuses;
   * `github` turns auto-merge on.
   */
  protected async mergeByPolicy(
    connection: ProjectRepository,
    policy: JobMergePolicy,
    row: PullRequestRow,
  ): Promise<"merged" | "auto-merge" | "waiting"> {
    if (policy === "github") {
      // GitHub refuses auto-merge on a pull request already clean: merged
      // through the App then, as auto-merge would have at once.
      if (await this.autoMerge(connection.projectId, row.number)) {
        return "auto-merge";
      }
      const merged = await this.merge(connection, row);
      return merged === "queue" ? "waiting" : merged;
    }
    const merged = await this.merge(connection, row);
    if (merged === "queue") {
      await this.autoMerge(connection.projectId, row.number);
      return "auto-merge";
    }
    return merged;
  }

  /**
   * Rebase-merges a pull request at the head sha its checks passed on via the
   * connected forge: `queue` when the repository's merge queue refused it,
   * `waiting` on any other refusal (merged meanwhile, the head moved, a
   * review required): the next change or sweep looks again.
   */
  protected async merge(
    connection: ProjectRepository,
    row: PullRequestRow,
  ): Promise<"merged" | "queue" | "waiting"> {
    const forge = this.requireLandingForge(connection);
    if (!forge.mergePullRequest) {
      throw new BadRequestError(
        `The pull request lander is not supported for ${forge.label} yet`,
      );
    }
    const result = await forge.mergePullRequest(connection, row.number, {
      sha: row.headSha,
      method: "rebase",
    });
    if (result.status === "merged") {
      this.log.info("Job pull request merged", {
        projectId: connection.projectId,
        number: row.number,
      });
      return "merged";
    }
    if (result.status === "queue") return "queue";
    if (result.reason) {
      this.log.info("Job pull request not merged", {
        projectId: connection.projectId,
        number: row.number,
        reason: result.reason,
      });
    }
    return "waiting";
  }

  protected async autoMerge(
    projectId: number,
    number: number,
  ): Promise<boolean> {
    const answer = await this.app
      .enableAutoMerge(projectId, number)
      .catch((error: unknown) => ({
        enabled: false as const,
        refusal: error instanceof Error ? error.message : String(error),
      }));
    if (!answer.enabled) {
      this.log.info("Auto-merge not turned on", {
        projectId,
        number,
        refusal: answer.refusal,
      });
    }
    return answer.enabled;
  }

  /**
   * The forge's view of a pull request, read now (no delivery says when its
   * mergeable state settles), kept on the row silently.
   * Checks still pending on the row are read again from the forge too when
   * it supports `refreshChecks` (#Q5089, #Q5369).
   */
  protected async refresh(
    connection: ProjectRepository,
    row: PullRequestRow,
  ): Promise<
    | {
        headSha: string;
        checks: string;
        review: PullRequestRow["review"];
        mergeable: string;
        autoMerge: boolean;
      }
    | undefined
  > {
    const forge = this.forges.get(connection.codeProvider);
    if (!forge) return undefined;
    const fresh = await forge.getPullRequest(connection, row.number);
    if (!fresh || fresh.number !== row.number) {
      return undefined;
    }
    const kept = await this.states.upsertFromForge(connection, fresh, {
      event: "pull_request",
      action: "refreshed",
      silent: true,
    });
    if (fresh.state !== "open" || (kept && kept.state !== "open")) {
      return undefined;
    }
    // Checks the row still reads as pending are read again from the forge
    // (#Q5089): a lost or interleaved check delivery left a pull request
    // green on the forge and pending here, never merged. So are failing ones
    // (#Q5202): a check rerun green on the forge while the row kept its red
    // made the landing job run again and again on a green pull request,
    // then close it.
    const checked =
      kept &&
      (kept.checks === "pending" || kept.checks === "failing") &&
      kept.headSha === row.headSha
        ? await this.states.refreshChecks(connection, kept)
        : kept;
    return {
      headSha: fresh.headSha,
      checks: checked?.checks ?? fresh.checks ?? row.checks,
      review: checked?.review ?? fresh.review ?? row.review,
      mergeable: fresh.mergeableState ?? "unknown",
      autoMerge: !!fresh.autoMerge,
    };
  }

  protected landingForgeOf(
    connection: ProjectRepository,
  ): CodeForgeProvider | undefined {
    const forge = this.forges.get(connection.codeProvider);
    return forge?.supportsLanding ? forge : undefined;
  }

  /**
   * Refuses forges that do not support `fix-pr` (currently GitHub-backed
   * landing forges, #Q5545).
   */
  public requireFixForge(connection: ProjectRepository): CodeForgeProvider {
    const forge = this.forges.require(connection.codeProvider);
    if (!forge.supportsLanding) {
      throw new BadRequestError(
        `fix-pr is not supported for ${forge.label} yet`,
      );
    }
    return forge;
  }

  protected requireLandingForge(
    connection: ProjectRepository,
  ): CodeForgeProvider {
    const forge = this.forges.require(connection.codeProvider);
    if (!forge.supportsLanding) {
      throw new BadRequestError(
        `The pull request lander is not supported for ${forge.label} yet`,
      );
    }
    return forge;
  }

  // ---- by hand ----------------------------------------------------------

  /**
   * Land now (#Q5101): a member skips the wait. Refused while a batch is
   * landing, naming its landing pull request, and when nothing is ready.
   */
  async landNow(request: {
    projectId: number;
    startedBy?: string;
  }): Promise<LandNowOutcome> {
    await this.refuseOpenBatch(request.projectId);
    if ((await this.policyOf(request.projectId)) === "review") {
      throw new BadRequestError(
        "This project leaves its job pull requests for review: Lore lands none",
      );
    }
    const connection = await this.repositories.connectionOf(request.projectId);
    if (connection) this.requireLandingForge(connection);
    return await this.landByHand(
      request.projectId,
      request.startedBy ? { startedBy: request.startedBy } : {},
    );
  }

  /**
   * Land the PR by its number (#Q5087): a job's pull request pairs with the
   * newest job of its branch, as "Needs you" pairs them, then
   * {@link landJobPullRequest}. Any other is a member's own (#Q5189, a
   * session's included), which the lander takes on its own cycle too
   * (#Q5333): {@link landMemberPullRequest}.
   */
  async landPullRequestByHand(request: {
    projectId: number;
    number: number;
    note?: string;
    startedBy?: string;
  }): Promise<LandNowOutcome> {
    const left = await this.jobPullRequests.open(request.projectId);
    const found = left.find((it) => it.row.number === request.number);
    if (found) {
      return this.landJobPullRequest({
        job: found.job,
        number: request.number,
        ...(request.note ? { note: request.note } : {}),
        ...(request.startedBy ? { startedBy: request.startedBy } : {}),
      });
    }
    return this.landMemberPullRequest(request);
  }

  /**
   * Land the PR for a pull request no job opened (#Q5333): a member's or a
   * session's, ready by the same rule as on the lander's own cycle
   * ({@link ready}), its skip cleared and the note kept for the landing
   * run. Refused with what it lacks: unknown to Lore, merged or closed, a
   * draft, a fork's, into another branch, or on a job's branch (`lore/*`) a
   * job still works or none opened.
   */
  protected async landMemberPullRequest(request: {
    projectId: number;
    number: number;
    note?: string;
    startedBy?: string;
  }): Promise<LandNowOutcome> {
    const connection = await this.repositories.connectionOf(request.projectId);
    if (!connection) {
      throw new BadRequestError(
        "This project is not connected to a repository",
      );
    }
    this.requireLandingForge(connection);
    const row = await this.states.byNumber(connection, request.number);
    if (!row) {
      throw new NotFoundError(
        `Pull request #${request.number} is not one Lore knows on ${connection.owner}/${connection.name}`,
      );
    }
    if (row.state === "merged" || row.state === "closed") {
      throw new BadRequestError(`Pull request #${row.number} is ${row.state}`);
    }
    if (row.state === "draft") {
      throw new BadRequestError(
        `Pull request #${row.number} is a draft: mark it ready for review first`,
      );
    }
    if (row.headRef === JobPullRequestLander.LANDING_BRANCH) {
      throw new BadRequestError(
        `Pull request #${row.number} is a landing pull request: Lore merges it once its batch is green`,
      );
    }
    if ((await this.atWorkOn(request.projectId, [row.headRef])).size > 0) {
      throw new ConflictError(
        `A job is still working on ${row.headRef}: Lore lands it once that job ends`,
      );
    }
    if (row.headRef.startsWith("lore/")) {
      throw new BadRequestError(
        `Pull request #${row.number} is on a job's branch (${row.headRef}) no recent job opened: Lore does not land it`,
      );
    }
    if (row.headRef.includes(":")) {
      throw new BadRequestError(
        `Pull request #${row.number} comes from a fork: Lore lands only branches of ${connection.owner}/${connection.name}`,
      );
    }
    if (row.baseRef !== connection.defaultBranch) {
      throw new BadRequestError(
        `Pull request #${row.number} goes into ${row.baseRef}: Lore lands only into ${connection.defaultBranch}`,
      );
    }
    if (!this.eligible(connection, row)) {
      throw new BadRequestError(
        `Pull request #${row.number} is not one Lore lands`,
      );
    }
    if (this.reviewBlocksLanding(connection, row.review)) {
      throw new BadRequestError(
        `Pull request #${row.number} has changes requested: resolve the review before landing`,
      );
    }
    if (await this.blocksWorkflows(connection, row)) {
      throw new BadRequestError(
        `Pull request #${row.number} modifies .github/workflows/: this GitHub App installation lacks workflows write permission, so merge it on GitHub`,
      );
    }
    await this.refuseOpenBatch(request.projectId);
    if ((await this.policyOf(request.projectId)) === "review") {
      throw new BadRequestError(
        "This project leaves its job pull requests for review: Lore lands none",
      );
    }
    await this.batches.clearSkip(row.id);
    const note = request.note?.trim();
    return await this.landByHand(request.projectId, {
      include: row.id,
      ...(note ? { notes: new Map([[row.id, note]]) } : {}),
      ...(request.startedBy ? { startedBy: request.startedBy } : {}),
    });
  }

  /**
   * Land the PR (#Q4696), from the page of a job that ended: Land now for
   * the project, with this pull request in, its skip cleared and the
   * member's note kept for the landing run. A lone one green and clean is
   * merged at once.
   *
   * Refused with the reason when the job still runs, the pull request is not
   * one Lore lands or is a draft, a job still works its branch, a batch is
   * landing, or, through {@link AgentJobs}, the project has no Agent host or
   * Prompts is off.
   */
  async landJobPullRequest(request: {
    job: HostJob;
    number: number;
    note?: string;
    startedBy?: string;
  }): Promise<LandNowOutcome> {
    const { job } = request;
    if (job.status === "queued" || job.status === "running") {
      throw new ConflictError(
        "This job is still running: Lore lands its pull request once it ends",
      );
    }
    const connection = await this.repositories.connectionOf(job.projectId);
    if (!connection) {
      throw new BadRequestError(
        "This project is not connected to a repository",
      );
    }
    this.requireLandingForge(connection);
    const branch =
      job.input.source?.mode === "write" ? job.input.source.branch : undefined;
    const row = branch
      ? await this.states.byNumber(connection, request.number)
      : undefined;
    if (!row || row.headRef !== branch) {
      throw new NotFoundError(
        `Pull request #${request.number} is not this job's`,
      );
    }
    if (row.state === "draft") {
      throw new BadRequestError(
        `Pull request #${row.number} is a draft: mark it ready for review first`,
      );
    }
    if (!this.eligible(connection, row)) {
      throw new BadRequestError(
        row.state !== "open"
          ? `Pull request #${row.number} is ${row.state}`
          : `Pull request #${row.number} is not one Lore lands: it must be on a job's branch into ${connection.defaultBranch}`,
      );
    }
    // A `lore/q<n>` branch is every write job's of its quest: one still at
    // work on it lands its own work first.
    if ((await this.atWorkOn(job.projectId, [branch!])).has(branch!)) {
      throw new ConflictError(
        `A job is still working on ${branch}: Lore lands it once that job ends`,
      );
    }
    if (this.reviewBlocksLanding(connection, row.review)) {
      throw new BadRequestError(
        `Pull request #${row.number} has changes requested: resolve the review before landing`,
      );
    }
    if (await this.blocksWorkflows(connection, row)) {
      throw new BadRequestError(
        `Pull request #${row.number} modifies .github/workflows/: this GitHub App installation lacks workflows write permission, so merge it on GitHub`,
      );
    }
    await this.refuseOpenBatch(job.projectId);
    if ((await this.policyOf(job.projectId)) === "review") {
      throw new BadRequestError(
        "This project leaves its job pull requests for review: Lore lands none",
      );
    }
    await this.batches.clearSkip(row.id);
    const note = request.note?.trim();
    return await this.landByHand(job.projectId, {
      include: row.id,
      ...(note ? { notes: new Map([[row.id, note]]) } : {}),
      ...(request.startedBy ? { startedBy: request.startedBy } : {}),
    });
  }

  protected async landByHand(
    projectId: number,
    options: {
      include?: string;
      notes?: Map<string, string>;
      startedBy?: string;
    },
  ): Promise<LandNowOutcome> {
    // The wait is skipped, not left to start a second decision.
    await this.projects.updateById(projectId, {
      landingDueAt: null as never,
    });
    const done = await this.land(projectId, { ...options, byHand: true });
    if (done.outcome === "nothing") {
      await this.refuseOpenBatch(projectId);
      throw new BadRequestError(
        "No job pull request is ready to land: each is a draft, still has a job at work on its branch, ended with its job failed, was skipped by a landing run at its current head, or modifies .github/workflows/ without workflows write permission",
      );
    }
    return {
      outcome: done.outcome,
      ...(done.jobId ? { jobId: done.jobId } : {}),
    };
  }

  protected async refuseOpenBatch(projectId: number): Promise<void> {
    const batch = await this.batches.openOf(projectId);
    // A batch held on the base's red lets a green pull request merge beside
    // it (#Q5118): the base's fix may be the one asked for.
    if (!batch || batch.heldAt) return;
    const landing = batch.landingPullRequestId
      ? await this.rows.findOne({
          where: { id: { eq: batch.landingPullRequestId } },
        })
      : undefined;
    throw new ConflictError(
      landing
        ? `A batch is landing in pull request #${landing.number} (${landing.url}): Lore takes the next one once it ends`
        : "A batch is landing: its job has not opened its landing pull request yet. Lore takes the next one once it ends",
    );
  }

  // ---- reads ------------------------------------------------------------

  /**
   * Consolidated single-pass read of landing, active `fix-pr`, and skipped
   * state for a job's open pull requests (#Q4696, #Q5545): matches both
   * write branches (`source.branch`) and PR refs (`source.ref` such as
   * `pull/<n>/head`) in one query pass.
   */
  async pullRequestWorkOf(job: HostJob): Promise<{
    landing: Array<{
      number: number;
      jobId: string;
      landingPullRequest?: { number: number; url: string };
    }>;
    fixing: Array<{ number: number; jobId: string }>;
    skippedNumbers: Set<number>;
    defaultBranch?: string;
    workflowsBlocked?: boolean;
  }> {
    const empty = {
      landing: [],
      fixing: [],
      skippedNumbers: new Set<number>(),
    };
    const connection = await this.repositories.connectionOf(job.projectId);
    if (!connection) return empty;
    const rows = await this.openRowsOfJob(job, connection);
    if (rows.length === 0) {
      return { ...empty, defaultBranch: connection.defaultBranch };
    }
    const [active, skipped] = await Promise.all([
      this.activeWriteJobs(job.projectId),
      this.batches.skippedPullRequestIds(
        rows.map((row) => ({ id: row.id, headSha: row.headSha ?? "" })),
      ),
    ]);
    const landing: Array<{
      number: number;
      jobId: string;
      landingPullRequest?: { number: number; url: string };
    }> = [];
    const fixing: Array<{ number: number; jobId: string }> = [];
    const skippedNumbers = new Set<number>();
    for (const row of rows) {
      if (skipped.has(row.id)) skippedNumbers.add(row.number);
      const fixJobId = this.fixJobIdFor(row, active);
      if (fixJobId) {
        fixing.push({ number: row.number, jobId: fixJobId });
      }
      const batch = await this.batches.holding(row.id);
      const branchJob = active.byBranch.get(row.headRef);
      const at =
        batch?.jobId ??
        (branchJob && branchJob.prompt !== JobPullRequestLander.FIX_PR_PROMPT
          ? branchJob.id
          : undefined);
      if (at) {
        const landingPr = batch?.landingPullRequestId
          ? await this.rows.findById(batch.landingPullRequestId)
          : undefined;
        landing.push({
          number: row.number,
          jobId: at,
          ...(landingPr
            ? {
                landingPullRequest: {
                  number: landingPr.number,
                  url: landingPr.url,
                },
              }
            : {}),
        });
      }
    }
    const workflowsBlocked = rows.some((row) => row.workflows)
      ? !(await this.canWriteWorkflows(connection))
      : false;
    return {
      landing,
      fixing,
      skippedNumbers,
      defaultBranch: connection.defaultBranch,
      ...(workflowsBlocked ? { workflowsBlocked: true } : {}),
    };
  }

  /**
   * The jobs at work on the job's open pull requests: the landing job of
   * the open batch holding one, or any job still on its branch. What its
   * page shows instead of Land the PR, linked. Read for one job's page,
   * never for a list.
   */
  async landingOf(job: HostJob): Promise<
    Array<{
      number: number;
      jobId: string;
      landingPullRequest?: { number: number; url: string };
    }>
  > {
    return (await this.pullRequestWorkOf(job)).landing;
  }

  protected async openRowsOfJob(
    job: HostJob,
    connection: ProjectRepository,
  ): Promise<PullRequestRow[]> {
    const source = job.input.source;
    if (!source || source.mode === "none") return [];
    const pull = /^(?:pull|merge-requests)\/(\d+)\/head$/.exec(
      source.ref ?? "",
    );
    const rows = pull
      ? await this.states.ofProject(job.projectId, {
          numbers: [Number(pull[1])],
        })
      : source.branch
        ? await this.states.ofProject(job.projectId, {
            headRefs: [source.branch],
          })
        : [];
    return rows.filter(
      (row) =>
        this.repositories.sameRepository(row, connection) &&
        (row.state === "open" || row.state === "draft"),
    );
  }

  /**
   * Active `fix-pr` job id for a pull request row, matched by `pullRequest`
   * arg or write branch (#Q5545).
   */
  public fixJobIdFor(
    row: Pick<PullRequestRow, "number" | "headRef">,
    active: {
      byBranch: Map<string, { id: string; prompt?: string }>;
      fixByPrNumber: Map<number, string>;
    },
  ): string | undefined {
    const byNumber = active.fixByPrNumber.get(row.number);
    if (byNumber) return byNumber;
    const byBranch = active.byBranch.get(row.headRef);
    return byBranch?.prompt === JobPullRequestLander.FIX_PR_PROMPT
      ? byBranch.id
      : undefined;
  }

  /**
   * The project's open batch, if any (#Q5103): its landing job and its
   * landing pull request once opened. What Land now's button reads.
   */
  async openLanding(projectId: number): Promise<{
    open: boolean;
    held?: boolean;
    jobId?: string;
    landingPullRequest?: { number: number; url: string };
  }> {
    const batch = await this.batches.openOf(projectId);
    if (!batch) return { open: false };
    const landing = batch.landingPullRequestId
      ? await this.rows.findById(batch.landingPullRequestId)
      : undefined;
    return {
      open: true,
      ...(batch.heldAt ? { held: true } : {}),
      ...(batch.jobId ? { jobId: batch.jobId } : {}),
      ...(landing
        ? { landingPullRequest: { number: landing.number, url: landing.url } }
        : {}),
    };
  }

  /**
   * Lightweight batch summaries for a list of jobs (#Q5393): one batched query
   * on `landing_batch_sources` and one on `pull_requests` for the PR numbers,
   * zero queries when no job in the list is a `landing_batch` job.
   */
  async summariesOf(
    jobs: HostJob[],
  ): Promise<Map<string, LandingBatchSummary>> {
    const out = new Map<string, LandingBatchSummary>();
    const landingJobs = jobs.filter(
      (job) =>
        job.subjectType === JobPullRequestLander.LANDING_SUBJECT &&
        Boolean(job.subjectId),
    );
    if (landingJobs.length === 0) return out;
    const batchIds = [
      ...new Set(landingJobs.map((job) => job.subjectId as string)),
    ];
    const sources = await this.batches.sourcesOfBatches(batchIds);
    if (sources.length === 0) return out;
    const prIds = [...new Set(sources.map((it) => it.pullRequestId))];
    const prRows = prIds.length
      ? await this.rows.findMany({
          where: { id: { inArray: prIds } },
          columns: ["id", "number"],
          limit: 500,
        })
      : [];
    const numberByPrId = new Map(prRows.map((row) => [row.id, row.number]));
    const byBatch = new Map<string, LandingBatchSummary>();
    for (const source of sources) {
      const entry = byBatch.get(source.batchId) ?? {
        total: 0,
        skipped: 0,
        numbers: [],
      };
      entry.total += 1;
      if (source.outcome === "skipped") entry.skipped += 1;
      const number = numberByPrId.get(source.pullRequestId);
      if (number !== undefined) entry.numbers.push(number);
      byBatch.set(source.batchId, entry);
    }
    for (const job of landingJobs) {
      const summary = byBatch.get(job.subjectId as string);
      if (summary && summary.total > 0) {
        out.set(job.id, summary);
      }
    }
    return out;
  }

  /**
   * The batch a landing run stacks (#Q5103), for its page: what it took,
   * what came of each, its runs and its landing pull request. Undefined for
   * any other job, and for a landing run a later rerun replaced.
   */
  async batchOf(job: HostJob): Promise<LandingBatchView | undefined> {
    if (job.subjectType !== JobPullRequestLander.LANDING_SUBJECT) {
      return undefined;
    }
    const batch = await this.batches.ofJob(job.id);
    if (!batch) return undefined;
    const ref = async (id: string) => {
      const row = await this.rows.findById(id);
      return row
        ? { number: row.number, title: row.title, url: row.url }
        : undefined;
    };
    const sources: LandingBatchView["sources"] = [];
    for (const source of await this.batches.sourcesOf(batch.id)) {
      const pr = await ref(source.pullRequestId);
      if (!pr) continue;
      sources.push({
        ...pr,
        outcome: source.outcome,
        ...(source.reason ? { reason: source.reason } : {}),
        ...(source.note ? { note: source.note } : {}),
      });
    }
    const landing = batch.landingPullRequestId
      ? await ref(batch.landingPullRequestId)
      : undefined;
    return {
      id: batch.id,
      status: batch.status,
      runs: batch.runs,
      ...(batch.reason ? { reason: batch.reason } : {}),
      ...(landing ? { landingPullRequest: landing } : {}),
      sources,
    };
  }

  /**
   * Queued or running agent write jobs of a project, indexed by write branch
   * and by `fix-pr` pull request number (#Q5545).
   */
  public async activeWriteJobs(projectId: number): Promise<{
    byBranch: Map<string, { id: string; prompt?: string }>;
    fixByPrNumber: Map<number, string>;
  }> {
    const jobs = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        kind: { eq: "agent" },
        status: { inArray: ["queued", "running"] },
      },
      columns: ["id", "prompt", "args", "input"],
      limit: 200,
    });
    const byBranch = new Map<string, { id: string; prompt?: string }>();
    const fixByPrNumber = new Map<number, string>();
    for (const it of jobs) {
      if (it.prompt === JobPullRequestLander.FIX_PR_PROMPT) {
        const arg = (it.args ?? []).find((a) => a.name === "pullRequest");
        const num = arg ? Number(arg.value) : Number.NaN;
        if (Number.isInteger(num) && num > 0 && !fixByPrNumber.has(num)) {
          fixByPrNumber.set(num, it.id);
        }
      }
      const source = it.input.source;
      if (source?.mode !== "write" || !source.branch) continue;
      if (!byBranch.has(source.branch)) {
        byBranch.set(source.branch, {
          id: it.id,
          ...(it.prompt ? { prompt: it.prompt } : {}),
        });
      }
    }
    return { byBranch, fixByPrNumber };
  }

  /**
   * The project's jobs queued or running on these branches, one per branch.
   * The branch is in the job's input, so the in-flight jobs are read and
   * matched here: few by nature.
   */
  protected async atWorkOn(
    projectId: number,
    branches: string[],
  ): Promise<Map<string, string>> {
    const active = await this.activeWriteJobs(projectId);
    const out = new Map<string, string>();
    for (const branch of branches) {
      const found = active.byBranch.get(branch);
      if (found) out.set(branch, found.id);
    }
    return out;
  }

  /**
   * Host jobs associated with a pull request (#Q5445): jobs whose source
   * branch matches `headRef`, whose source ref targets `pull/<number>/head`,
   * or that ran a landing batch touching this pull request. Newest first.
   */
  public async jobsForPullRequest(
    projectId: number,
    number: number,
    headRef?: string,
  ): Promise<HostJob[]> {
    const prRows = await this.rows.findMany({
      where: {
        projectId: { eq: projectId },
        number: { eq: number },
      },
      columns: ["id", "headRef"],
    });
    const branch = headRef || prRows[0]?.headRef || undefined;
    const pullRef = `pull/${number}/head`;
    const refsPullRef = `refs/pull/${number}/head`;
    const batchJobIds = new Set(
      await this.batches.jobIdsForPullRequest(prRows.map((it) => it.id)),
    );
    const recent = await this.jobs.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit: 200,
    });
    const matched = new Map<string, HostJob>();
    for (const job of recent) {
      const source = job.input.source;
      const matchesBranch = branch !== undefined && source?.branch === branch;
      const matchesRef = source?.ref === pullRef || source?.ref === refsPullRef;
      if (batchJobIds.has(job.id) || matchesBranch || matchesRef) {
        matched.set(job.id, job);
      }
    }
    const missingBatchIds = [...batchJobIds].filter((id) => !matched.has(id));
    if (missingBatchIds.length > 0) {
      const extra = await this.jobs.findMany({
        where: {
          projectId: { eq: projectId },
          id: { inArray: missingBatchIds },
        },
      });
      for (const job of extra) {
        matched.set(job.id, job);
      }
    }
    return [...matched.values()].sort((a, b) =>
      b.queuedAt.localeCompare(a.queuedAt),
    );
  }

  protected async startedByOf(
    batch: LandingBatch,
  ): Promise<string | undefined> {
    if (!batch.jobId) return undefined;
    const job = await this.jobs.findOne({
      where: { id: { eq: batch.jobId } },
    });
    return job?.startedBy ?? undefined;
  }

  protected async ownerOf(projectId: number): Promise<string | undefined> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return project?.createdBy ?? undefined;
  }
}
