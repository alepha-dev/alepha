import { $hook, $inject, z } from "alepha";
import { $job } from "alepha/api/jobs";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { BadRequestError, ConflictError } from "alepha/server";

import { hostJobs } from "../entities/hostJobs.ts";
import { type Project, projects } from "../entities/projects.ts";
import type { BotSignature } from "../schemas/botSignatureSchema.ts";
import {
  HOST_JOB_LOST_PREFIX,
  HOST_JOB_TERMINAL,
} from "../schemas/hostJobValues.ts";
import {
  JOB_MERGE_POLICY_DEFAULT,
  type JobMergePolicy,
} from "../schemas/jobMergePolicy.ts";
import {
  parseQuestFlowBranch,
  type QuestFlowBranchTarget,
} from "../schemas/questFlowBranch.ts";
import type { QuestFlowBranchState } from "../schemas/questFlowBranchStateSchema.ts";
import { AgentJobs } from "./AgentJobs.ts";
import { BuiltinBotRegistry } from "./BuiltinBotRegistry.ts";
import { GitBranchRegistry } from "./GitBranchRegistry.ts";
import type { HostJobSummary } from "./HostJobs.ts";

/**
 * What one decision of the lander did for a project: `landing` when the
 * `land` job started (or queued behind a running one), `nothing` otherwise.
 */
export type LanderOutcome = "landing" | "nothing";

/**
 * What Land now answers: the landing job it started.
 */
export interface LandNowOutcome {
  outcome: "landing";
  jobId?: string;
}

/**
 * A run of the Lander: how it signs, the account it runs for, and when it
 * started.
 */
export interface LandingRun {
  bot: BotSignature;
  userId: string;
  startedAt: string;
}

/**
 * A branch waiting to land in Quest Flow (#Q5777, #Q5815): the branch its
 * quests were recorded on (an epic's `e/<n>`, a loose quest's `q/<id>`, a
 * run's `b/<job>`, any name), its landing quests in the order they were
 * completed, and its epic when the quests are an epic's.
 */
export interface QuestFlowLandingBranch {
  branch: string;
  quests: Array<{ shortId: number; title: string }>;
  epic?: { number: number; title: string };
}

export interface QuestFlowDiscoverOptions {
  /**
   * Leaves out a source the remote holds nothing of (#Q6193): no branch, and
   * no recorded commit off the default branch.
   */
  onRemote?: boolean;
}

export interface LanderArmOptions extends QuestFlowDiscoverOptions {
  /**
   * Only when what waits differs from what the last landing run was started
   * on (#Q6824).
   */
  ifChanged?: boolean;
  /**
   * With `ifChanged`, arms on an unchanged state too when the last start was
   * refused (#Q6854): a job that ended says an Agent host answers.
   */
  afterRefusal?: boolean;
}

/**
 * What Plan says of a Quest Flow branch's quest or epic (#Q5792): `landing`
 * since `since`, `held` (landing, left out by a landing run until its fix),
 * `landed` (completed, nothing left to land) or `other`.
 */
export interface QuestFlowBranchPlanState {
  state: "landing" | "held" | "landed" | "other";
  since?: string;
}

/**
 * The Quest Flow lander (#E246): lands the project's landing branches
 * (`e/<n>`, `q/<id>`, a run's `b/<job>`: whatever branch a quest recorded,
 * #Q5815) by running the built-in `land` job, which stacks them on
 * {@link Lander.LANDING_BRANCH} and fast-forwards the default branch.
 *
 * Plan says which branches wait ({@link registerQuestFlowBranchDiscoverer}):
 * core reads no Plan table. Each edge (a quest completing into `landing`, a
 * write job ending, a landing job succeeding, the project's jobs unfrozen)
 * {@link arm}s a wait of {@link Lander.WAIT_MINUTES}, pushed back by the next edge, so a burst of
 * completions lands in one run. Land now skips the wait.
 *
 * ## A run that landed nothing
 *
 * A landing run may end with everything still waiting, a default branch red
 * on its own say. Each run records what it was started on
 * (`projects.landingState`: the default branch's tip, the waiting branches'
 * tips, their quests), and while that is what still waits, no job's end
 * starts another one (#Q6824). There is no second try on an unchanged state:
 * a run already verifies several times before it gives up. {@link sweep}
 * compares the two every five minutes, which is how a push to the default
 * branch or to a waiting one starts a run again, whatever the forge. A quest
 * entering `landing` arms as ever, and Land now always runs.
 *
 * Three cases keep the watch going (#Q6854), each a mark on what is recorded:
 *
 * - a wait that runs out behind a running landing job records
 *   {@link Lander.STATE_UNREAD}, so what entered `landing` during that run is
 *   landed after it, however it ends;
 * - a run that timed out or lost its machine may have verified nothing: it
 *   gets one more try on the same state ({@link Lander.STATE_RETRY}), and
 *   one only ({@link Lander.STATE_RETRIED});
 * - a refused start keeps what it was to land ({@link Lander.STATE_REFUSED}),
 *   so it is not tried again every five minutes, and a push still is.
 *
 * ## Policy
 *
 * `lore` (the default) lands on its own once the wait runs out; `review`
 * lands only on Land now.
 */
export class Lander {
  /**
   * The wait between the last edge and the landing run.
   */
  public static readonly WAIT_MINUTES = 5;

  /**
   * The landing job's fixed branch (#Q5100): never a source.
   */
  public static readonly LANDING_BRANCH = "lore/land";

  /**
   * The built-in that lands the waiting branches.
   */
  public static readonly LANDING_PROMPT = "land";

  /**
   * The recorded state of a run started while the repository did not answer:
   * equal to nothing that is read later.
   */
  public static readonly STATE_UNREAD = "unread";

  /**
   * Before a recorded state: its run died, and it is owed one more try.
   */
  public static readonly STATE_RETRY = "retry:";

  /**
   * Before a recorded state: that one more try was started.
   */
  public static readonly STATE_RETRIED = "retried:";

  /**
   * Before a recorded state: the run that was to land it was refused.
   */
  public static readonly STATE_REFUSED = "refused:";

  protected readonly log = $logger();
  protected readonly projects = $repository(projects);
  protected readonly jobs = $repository(hostJobs);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly gitBranches = $inject(GitBranchRegistry);

  protected questFlowBranchDiscoverer?: (
    projectId: number,
    options?: QuestFlowDiscoverOptions,
  ) => Promise<ReadonlyArray<QuestFlowLandingBranch>>;

  protected questFlowBranchStateReader?: (
    projectId: number,
    targets: ReadonlyArray<QuestFlowBranchTarget>,
  ) => Promise<Map<string, QuestFlowBranchPlanState>>;

  /**
   * The wait running out: one push per edge, keyed by the due time it
   * armed, so only the latest one finds its time still set.
   */
  public readonly wait = $job({
    name: "landing.wait",
    description:
      "Lands a project's Quest Flow branches once five minutes passed since the last edge.",
    schema: z.object({ projectId: z.integer() }),
    retention: { ok: { days: 2 }, error: { days: 14 } },
    handler: async ({ payload }) => {
      await this.landDue(payload.projectId);
    },
  });

  /**
   * The safety net (#Q5101): a wait whose delayed job was lost. And the
   * watch over what a landing run left waiting (#Q6824).
   */
  public readonly sweepJob = $job({
    name: "landing.sweep",
    description:
      "Lands the Quest Flow branches of every project whose landing wait ran out, every five minutes.",
    cron: "*/5 * * * *",
    timeout: [4, "minutes"],
    handler: async () => {
      const landed = await this.sweep();
      if (landed > 0) this.log.info("Landing runs started", { landed });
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

  protected readonly onJobsUnfrozen = $hook({
    on: "host:jobs:unfrozen",
    handler: async ({ projectId }) => {
      await this.onUnfrozen(projectId).catch((error) =>
        this.log.warn("Unfrozen jobs not handled by the lander", {
          projectId,
          error,
        }),
      );
    },
  });

  /**
   * Registers Plan's Quest Flow branch discoverer (#E243, #Q5740).
   */
  public registerQuestFlowBranchDiscoverer(
    discoverer: (
      projectId: number,
      options?: QuestFlowDiscoverOptions,
    ) => Promise<ReadonlyArray<QuestFlowLandingBranch>>,
  ): void {
    this.questFlowBranchDiscoverer = discoverer;
  }

  /**
   * Registers Plan's reader of a Quest Flow branch's quest or epic (#Q5792).
   */
  public registerQuestFlowBranchStates(
    reader: (
      projectId: number,
      targets: ReadonlyArray<QuestFlowBranchTarget>,
    ) => Promise<Map<string, QuestFlowBranchPlanState>>,
  ): void {
    this.questFlowBranchStateReader = reader;
  }

  /**
   * Where each pushed branch is on its way to the default branch (#Q5792):
   * what Plan says of its quest or epic, with the landing run that verifies
   * it now or the last one, which left a held branch out.
   */
  public async branchStates(
    projectId: number,
    branches: ReadonlyArray<string>,
  ): Promise<QuestFlowBranchState[]> {
    const targets = branches
      .map((branch) => parseQuestFlowBranch(branch))
      .filter((it) => it !== undefined);
    const plan =
      this.questFlowBranchStateReader && targets.length > 0
        ? await this.questFlowBranchStateReader(projectId, targets)
        : new Map<string, QuestFlowBranchPlanState>();
    const needsRun = [...plan.values()].some(
      (it) => it.state === "landing" || it.state === "held",
    );
    const [active, last] = needsRun
      ? await Promise.all([
          this.activeLandingRow(projectId),
          this.lastLandingRow(projectId),
        ])
      : [undefined, undefined];
    return branches.map((branch): QuestFlowBranchState => {
      const known = plan.get(branch);
      if (!known || known.state === "other") {
        return { branch, state: "unknown" };
      }
      if (known.state === "landed") return { branch, state: "landed" };
      if (known.state === "held") {
        return { branch, state: "failed", ...(last ? { jobId: last.id } : {}) };
      }
      // Landing: stacked by a run that started after it entered landing.
      if (
        active?.status === "running" &&
        active.startedAt &&
        (!known.since || known.since <= active.startedAt)
      ) {
        return { branch, state: "verifying", jobId: active.id };
      }
      return { branch, state: "waiting" };
    });
  }

  /**
   * The Lander's run behind a push to the default branch (#E251), so what
   * it landed is signed: the job `jobId` names, or without one the landing
   * job running now, for a forge that does not say which job pushed.
   * Nothing when that job is not a landing job the Lander itself ran.
   */
  public async landingRun(
    projectId: number,
    jobId?: string,
  ): Promise<LandingRun | undefined> {
    const row = jobId
      ? await this.jobs.findOne({
          where: { id: { eq: jobId }, projectId: { eq: projectId } },
        })
      : await this.activeLandingRow(projectId);
    if (
      !row?.startedAt ||
      !this.isLandingJob(row) ||
      row.bot !== BuiltinBotRegistry.LANDER ||
      (!jobId && row.status !== "running")
    ) {
      return undefined;
    }
    // Whom its key acts for, as `JobKeyService.mint` picks them.
    const userId = row.startedBy ?? (await this.ownerOf(projectId));
    return userId
      ? {
          bot: { handle: BuiltinBotRegistry.LANDER, jobId: row.id },
          userId,
          startedAt: row.startedAt,
        }
      : undefined;
  }

  protected async activeLandingRow(projectId: number) {
    const active = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        status: { inArray: ["queued", "running"] },
      },
      limit: 50,
    });
    return active.find((it) => this.isLandingJob(it));
  }

  protected async lastLandingRow(projectId: number) {
    const ended = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        status: { inArray: [...HOST_JOB_TERMINAL] },
      },
      orderBy: [{ column: "queuedAt", direction: "desc" }],
      limit: 200,
    });
    return ended.find((it) => this.isLandingJob(it));
  }

  /**
   * The project's branches waiting to land (#Q5777, #Q5815): each landing
   * quest's recorded branch, or its `e/<n>` / `q/<id>`, as Plan finds them.
   */
  public async landingBranches(
    projectId: number,
  ): Promise<QuestFlowLandingBranch[]> {
    if (!this.questFlowBranchDiscoverer) return [];
    return [...(await this.questFlowBranchDiscoverer(projectId))];
  }

  /**
   * The project's landing job while one is queued or running (#Q5777).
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

  /**
   * The branches a write job of the project is still working on (#Q5815):
   * the source branch of every queued or running write job, the landing
   * job's aside. A branch here is not a landing source until its job ends,
   * so a run that pushes one quest after another onto one branch is never
   * landed half-way; its end re-arms the wait ({@link onJobEnd}).
   */
  public async workedBranches(projectId: number): Promise<Set<string>> {
    const active = await this.jobs.findMany({
      where: {
        projectId: { eq: projectId },
        status: { inArray: ["queued", "running"] },
      },
      limit: 200,
    });
    const branches = new Set<string>();
    for (const job of active) {
      const source = job.input.source;
      if (source?.mode !== "write" || !source.branch) continue;
      if (source.branch === Lander.LANDING_BRANCH) continue;
      branches.add(source.branch);
    }
    return branches;
  }

  /**
   * The policy of a project: absent, Lore lands.
   */
  async policyOf(projectId: number): Promise<JobMergePolicy> {
    return Lander.policyIn(await this.projectOf(projectId));
  }

  protected static policyIn(project: Project | undefined): JobMergePolicy {
    return project?.jobMergePolicy ?? JOB_MERGE_POLICY_DEFAULT;
  }

  protected projectOf(projectId: number): Promise<Project | undefined> {
    return this.projects.findOne({ where: { id: { eq: projectId } } });
  }

  /**
   * An agent job ended: a successful landing run re-arms, in case branches
   * entered `landing` while it ran; a write job re-arms, since its quests
   * may have completed into `landing`.
   *
   * A source the remote holds nothing of never re-arms after a landing run
   * (#Q6193): that run could not land it, and the next one could not either,
   * so it would start one empty run after another. Nor does any end while
   * what waits is what the last run was started on (#Q6824), one landing run
   * that timed out or lost its machine aside (#Q6854). One a member
   * cancelled, or that failed on its own, arms nothing.
   */
  async onJobEnd(job: HostJobSummary): Promise<void> {
    if (job.input.source?.branch === Lander.LANDING_BRANCH) {
      const tried = await this.hadItsTry(job.projectId);
      if (tried || job.status === "succeeded") {
        await this.arm(job.projectId, { onRemote: true, ifChanged: true });
      } else if (Lander.isCutShort(job)) {
        await this.owesOneMoreTry(job.projectId);
        await this.arm(job.projectId, { onRemote: true, ifChanged: true });
      }
      return;
    }
    if (job.input.source?.mode !== "write") return;
    await this.arm(job.projectId, { ifChanged: true, afterRefusal: true });
  }

  /**
   * Whether a landing run ended before it could say anything of what it
   * landed (#Q6854): out of time, or lost with its machine.
   */
  protected static isCutShort(job: HostJobSummary): boolean {
    return (
      job.status === "timed_out" ||
      (job.status === "failed" &&
        Boolean(job.reason?.startsWith(HOST_JOB_LOST_PREFIX)))
    );
  }

  /**
   * Marks what the run that died was started on for one more try (#Q6854).
   * Nothing for a state that had it, or while a new wait already runs.
   */
  protected async owesOneMoreTry(projectId: number): Promise<void> {
    const recorded = (await this.projectOf(projectId))?.landingState;
    if (!recorded || recorded === Lander.STATE_UNREAD) return;
    if (Lander.stateIn(recorded) !== recorded) return;
    await this.projects.updateMany(
      { id: { eq: projectId }, landingState: { eq: recorded } },
      { landingState: `${Lander.STATE_RETRY}${recorded}` },
    );
  }

  /**
   * Whether the landing run that ended was the one more try of a run that
   * died (#Q6854). {@link land} marks a try it starts itself, so a state
   * still owed one at a landing run's end was tried by the continuation a
   * lost run gets in its own workspace (#Q5216). The wait armed for that try
   * goes with it: what changed meanwhile arms again.
   */
  protected async hadItsTry(projectId: number): Promise<boolean> {
    const recorded = (await this.projectOf(projectId))?.landingState;
    if (!recorded?.startsWith(Lander.STATE_RETRY)) return false;
    const claimed = await this.projects.updateMany(
      { id: { eq: projectId }, landingState: { eq: recorded } },
      {
        landingState: `${Lander.STATE_RETRIED}${Lander.stateIn(recorded)}`,
        landingDueAt: null as never,
      },
    );
    return claimed.length > 0;
  }

  /**
   * A recorded state without its marks: a refused one may hold the mark of
   * a state already tried again.
   */
  protected static stateIn(recorded: string): string {
    const mark = [
      Lander.STATE_RETRY,
      Lander.STATE_RETRIED,
      Lander.STATE_REFUSED,
    ].find((it) => recorded.startsWith(it));
    return mark ? Lander.stateIn(recorded.slice(mark.length)) : recorded;
  }

  /**
   * Whether a recorded state is owed its one more try, or had it, a start
   * refused since or not.
   */
  protected static isRetried(recorded?: string | null): recorded is string {
    return [
      Lander.STATE_RETRY,
      Lander.STATE_RETRIED,
      `${Lander.STATE_REFUSED}${Lander.STATE_RETRIED}`,
    ].some((it) => recorded?.startsWith(it));
  }

  /**
   * The project's jobs were unfrozen (#Q6858): a wait that could not be armed
   * during the freeze, or ran out in it, left no trace, so what waits is
   * armed whatever the last run was started on. The freeze may also have
   * cancelled that run before its machine took it.
   */
  async onUnfrozen(projectId: number): Promise<void> {
    await this.arm(projectId, { onRemote: true });
  }

  /**
   * Arms (or pushes back) the project's wait when a branch waits to land.
   * Answers whether it armed: never under the `review` policy, with jobs
   * frozen, with nothing waiting, or, asked `ifChanged`, with what waits
   * unchanged since the last landing run.
   *
   * Arming forgets what that run was started on, so a change it cannot tell
   * (a quest back in `landing` on the same commits) is not lost when its
   * wait runs out behind a running landing job: that job's end arms again.
   * A state owed one more try, or that had it, stays for {@link land} to
   * count it (#Q6854).
   */
  async arm(
    projectId: number,
    options: LanderArmOptions = {},
  ): Promise<boolean> {
    const { ifChanged, afterRefusal, ...discover } = options;
    const project = await this.projectOf(projectId);
    if (Lander.policyIn(project) === "review") return false;
    if (!(await this.hasBranches(project, discover))) return false;
    if (ifChanged && !(await this.hasChanged(project!, { afterRefusal }))) {
      return false;
    }
    const counted = ifChanged && Lander.isRetried(project?.landingState);
    const due = this.dateTime
      .now()
      .add(Lander.WAIT_MINUTES, "minute")
      .toISOString();
    await this.projects.updateById(projectId, {
      landingDueAt: due,
      ...(counted ? {} : { landingState: null as never }),
    });
    await this.wait.push(
      { projectId },
      {
        key: `landing:${projectId}:${due}`,
        delay: [Lander.WAIT_MINUTES * 60, "seconds"],
      },
    );
    return true;
  }

  /**
   * The wait ran out: claimed by a conditional write on the due time, so
   * one isolate decides, then {@link land}. A due time still ahead was
   * pushed back by a later edge, whose own job decides.
   */
  async landDue(projectId: number): Promise<LanderOutcome> {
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
      this.log.info("Quest Flow branches not landed", { projectId, error });
      return "nothing";
    }
  }

  /**
   * Every five minutes: lands the due waits whose delayed job was lost, and
   * arms the projects where what a landing run left waiting has changed
   * (#Q6824). Answers how many landing runs started.
   */
  async sweep(): Promise<number> {
    const due = await this.projects.findMany({
      where: { landingDueAt: { lte: this.dateTime.nowISOString() } },
      columns: ["id"],
      limit: 200,
    });
    let landed = 0;
    for (const { id } of due) {
      if ((await this.landDue(id)) === "landing") landed++;
    }
    await this.watchLeftWaiting();
    return landed;
  }

  /**
   * Arms each project whose last landing run left something waiting that has
   * changed since (#Q6824): a push to the default branch or to a waiting
   * branch, which no edge tells. One whose landing job is still queued or
   * running waits for its end; one where nothing waits is watched no more.
   */
  protected async watchLeftWaiting(): Promise<void> {
    const watched = await this.projects.findMany({
      where: {
        landingState: { isNotNull: true },
        landingDueAt: { isNull: true },
      },
      columns: ["id"],
      limit: 200,
    });
    for (const { id } of watched) {
      try {
        if (await this.activeLandingJob(id)) continue;
        if ((await this.landingBranches(id)).length === 0) {
          await this.projects.updateById(id, { landingState: null as never });
          continue;
        }
        await this.arm(id, { onRemote: true, ifChanged: true });
      } catch (error) {
        this.log.warn("What waits to land was not compared", {
          projectId: id,
          error,
        });
      }
    }
  }

  /**
   * Whether what waits differs from what the last landing run was started
   * on. True when no run recorded anything, and for a state owed one more try
   * (#Q6854). False while the repository does not say: the sweep asks again.
   */
  protected async hasChanged(
    project: Project,
    options: Pick<LanderArmOptions, "afterRefusal"> = {},
  ): Promise<boolean> {
    const recorded = project.landingState;
    if (!recorded) return true;
    const state = await this.landingStateOf(project.id);
    if (state === undefined) return false;
    if (recorded.startsWith(Lander.STATE_RETRY)) return true;
    if (options.afterRefusal && recorded.startsWith(Lander.STATE_REFUSED)) {
      return true;
    }
    return state !== Lander.stateIn(recorded);
  }

  /**
   * What waits to land, as one hash: the default branch's tip, and each
   * waiting branch with its tip and its quests. Undefined when the
   * repository did not answer. Without a reader for its repository, the
   * branches and their quests alone.
   */
  protected async landingStateOf(
    projectId: number,
  ): Promise<string | undefined> {
    const sources = await this.landingBranches(projectId);
    const tips = await this.gitBranches.tips(
      projectId,
      sources.map((it) => it.branch),
    );
    if (!tips) return undefined;
    const waiting = sources
      .map(({ branch, quests }) => ({
        branch,
        head: tips === "none" ? null : (tips.heads[branch] ?? null),
        quests: quests.map((it) => it.shortId).sort((a, b) => a - b),
      }))
      .sort((a, b) => (a.branch < b.branch ? -1 : 1));
    return await this.crypto.hash(
      JSON.stringify({ base: tips === "none" ? null : tips.base, waiting }),
    );
  }

  /**
   * Starts `land` when a branch waits and no landing job is queued or
   * running. By hand, a refused start is thrown, and frozen jobs do not
   * hold it back.
   *
   * What the run is started on is recorded first (#Q6824), and marked refused
   * when it does not start (#Q6854): the next job's end tries again, and so
   * does the sweep once it changed.
   */
  async land(
    projectId: number,
    options: { byHand?: boolean; startedBy?: string } = {},
  ): Promise<{ outcome: LanderOutcome; jobId?: string }> {
    const project = await this.projectOf(projectId);
    if (!options.byHand && Lander.policyIn(project) === "review") {
      return { outcome: "nothing" };
    }
    if (!(await this.hasBranches(project, {}, { frozenToo: options.byHand }))) {
      return { outcome: "nothing" };
    }
    if (await this.activeLandingJob(projectId)) {
      // The wait is spent: the sweep lands what it was for after that run,
      // which tells nobody when it fails (#Q6854). A wait for one more try
      // finds it running: a lost run's continuation (#Q5216).
      const previous = project?.landingState;
      await this.projects.updateById(projectId, {
        landingState: previous?.startsWith(Lander.STATE_RETRY)
          ? `${Lander.STATE_RETRIED}${Lander.stateIn(previous)}`
          : Lander.STATE_UNREAD,
      });
      return { outcome: "nothing" };
    }
    const startedBy = options.startedBy ?? (await this.ownerOf(projectId));
    if (!startedBy) return { outcome: "nothing" };
    const { recorded, refused } = await this.startedOn(
      projectId,
      project?.landingState,
    );
    await this.projects.updateById(projectId, { landingState: recorded });
    const notStarted = () =>
      this.projects.updateById(projectId, { landingState: refused });
    try {
      const started = await this.agentJobs.runBuiltin({
        projectId,
        name: Lander.LANDING_PROMPT,
        startedBy,
        cause: {
          kind: "landing",
          ...(options.byHand ? { byHand: true } : {}),
        },
      });
      const jobId = started.jobId ?? started.queuedBehind;
      if (jobId) return { outcome: "landing", jobId };
      await notStarted();
      return { outcome: "nothing" };
    } catch (error) {
      await notStarted();
      if (options.byHand) throw error;
      this.log.info("Landing job not started", { projectId, error });
      return { outcome: "nothing" };
    }
  }

  /**
   * What a run starting now records, and what it leaves when it is refused.
   * A state already tried again after a run died keeps its mark (#Q6854),
   * whoever starts the run: one more try, never two.
   */
  protected async startedOn(
    projectId: number,
    previous?: string | null,
  ): Promise<{ recorded: string; refused: string }> {
    const tried = Lander.isRetried(previous)
      ? Lander.stateIn(previous)
      : undefined;
    // Not read while a try is counted: the same state, as far as Lore knows.
    const state = (await this.landingStateOf(projectId)) ?? tried;
    if (!state) {
      return { recorded: Lander.STATE_UNREAD, refused: Lander.STATE_UNREAD };
    }
    const recorded =
      state === tried ? `${Lander.STATE_RETRIED}${state}` : state;
    return { recorded, refused: `${Lander.STATE_REFUSED}${recorded}` };
  }

  /**
   * Land now (#Q5101): a member skips the wait, under either policy.
   * Refused while a landing job runs, and when nothing waits to land.
   */
  async landNow(request: {
    projectId: number;
    startedBy?: string;
  }): Promise<LandNowOutcome> {
    const active = await this.activeLandingJob(request.projectId);
    if (active) {
      throw new ConflictError(
        "A landing job is already queued or running: Lore takes the next branches once it ends",
      );
    }
    // The wait is skipped, not left to start a second run.
    await this.projects.updateById(request.projectId, {
      landingDueAt: null as never,
    });
    const done = await this.land(request.projectId, {
      byHand: true,
      ...(request.startedBy ? { startedBy: request.startedBy } : {}),
    });
    if (done.outcome === "nothing") {
      throw new BadRequestError(
        "Nothing waits to land: no landing epic or loose quest has a branch",
      );
    }
    return { outcome: "landing", ...(done.jobId ? { jobId: done.jobId } : {}) };
  }

  protected isLandingJob(job: {
    input: { source?: { branch?: string } };
  }): boolean {
    return job.input.source?.branch === Lander.LANDING_BRANCH;
  }

  /**
   * Whether a branch waits to land. Never while the project's jobs are
   * frozen, unless `frozenToo`: a freeze stops what starts on its own, not a
   * member's Land now (#Q4917).
   */
  protected async hasBranches(
    project: Project | undefined,
    options: QuestFlowDiscoverOptions = {},
    when: { frozenToo?: boolean } = {},
  ): Promise<boolean> {
    if (!this.questFlowBranchDiscoverer || !project) return false;
    if (project.jobsFrozenAt && !when.frozenToo) return false;
    return (
      (await this.questFlowBranchDiscoverer(project.id, options)).length > 0
    );
  }

  protected async ownerOf(projectId: number): Promise<string | undefined> {
    const project = await this.projects.findOne({
      where: { id: { eq: projectId } },
    });
    return project?.createdBy ?? undefined;
  }
}
