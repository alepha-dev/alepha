import {
  AgentJobs,
  BuiltinBotRegistry,
  HostJobs,
  type HostJobToRefresh,
  ProjectRepositoryService,
  type ProjectEvent,
  type PromptArgContext,
  PromptRegistry,
  type PromptRunContext,
  type PromptRunPlan,
} from "@lore/core/api";
import {
  AGENT_JOB_LONG_TIMEOUT_SECONDS,
  PROMPT_NEEDS_HUMAN_TAG,
  formatReference,
  parseQuestFlowBranch,
  questFlowBranchOf,
} from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository } from "alepha/orm";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import { feedback } from "../entities/feedback.ts";
import { type Quest, quests } from "../entities/quests.ts";
import { releases } from "../entities/releases.ts";
import {
  dependencyUpdatePromptText,
  dependencyUpdatePromptTextFor,
} from "../prompts/dependencyUpdatePrompt.ts";
import { landerBotPlaybook } from "../prompts/landerBotPlaybook.ts";
import { landPromptText, landPromptTextFor } from "../prompts/landPrompt.ts";
import { reviewBotPlaybook } from "../prompts/reviewBotPlaybook.ts";
import { reviewEpicPromptText } from "../prompts/reviewEpicPrompt.ts";
import { securityCheckPromptText } from "../prompts/securityCheckPrompt.ts";
import { triageBotPlaybook } from "../prompts/triageBotPlaybook.ts";
import { triagePromptText } from "../prompts/triagePrompt.ts";
import {
  vendorSyncPromptText,
  vendorSyncPromptTextFor,
} from "../prompts/vendorSyncPrompt.ts";
import { weeklyStatusPromptText } from "../prompts/weeklyStatusPrompt.ts";
import {
  workEpicPromptText,
  workEpicPromptTextFor,
} from "../prompts/workEpicPrompt.ts";
import {
  workFeedbackPromptText,
  workFeedbackPromptTextFor,
} from "../prompts/workFeedbackPrompt.ts";
import {
  workLooseQuestsPromptText,
  workLooseQuestsPromptTextFor,
} from "../prompts/workLooseQuestsPrompt.ts";
import {
  workQuestPromptText,
  workQuestPromptTextFor,
} from "../prompts/workQuestPrompt.ts";
import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { FeedbackAgentService } from "./FeedbackAgentService.ts";
import { QuestLandingService } from "./QuestLandingService.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";
import { ReleaseGateService } from "./ReleaseGateService.ts";

/**
 * Plan's built-in prompts and the items its args name (#E174, #Q4274).
 *
 * The built-ins of Plan, each with its args and the statuses they
 * accept (the rule each page hard-coded before), its source, the permission
 * a run needs, its timeout and what the project needs to use it. Their words
 * live in `api/prompts/`, the one place a change to them goes.
 *
 * The epic, quest and feedback args read their item by its number and the
 * release arg by its tag, a member reading it with their own permission.
 */
export class PlanPrompts {
  /**
   * The land prompt's last section, listing what to land.
   */
  protected static readonly BATCH_HEADING = "## The batch";

  /**
   * The built-in bot that runs `review-epic` (#Q5700): a
   * reviewer apart from `@runner`, the author of what it reviews.
   */
  public static readonly REVIEW_BOT = "reviewer";

  /**
   * The built-in bot that runs `triage` and `weekly-status` (#Q5704):
   * inbox triage and status updates, apart from `@runner`.
   */
  public static readonly TRIAGE_BOT = "triager";

  /**
   * The built-in bot that runs the `work-*` prompts (#Q5857): `work-quest`,
   * `work-epic`, `work-feedback` and `work-loose-quests`, the runs that
   * write code, apart from `@runner`, which runs every other prompt.
   */
  public static readonly WORKER_BOT = "worker";

  protected readonly registry = $inject(PromptRegistry);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly bots = $inject(BuiltinBotRegistry);
  protected readonly epics = $repository(epics);
  protected readonly quests = $repository(quests);
  protected readonly feedback = $repository(feedback);
  protected readonly releases = $repository(releases);
  protected readonly mapper = $inject(QuestResourceMapper);
  protected readonly feedbackAgent = $inject(FeedbackAgentService);
  protected readonly landing = $inject(QuestLandingService);
  protected readonly releaseGate = $inject(ReleaseGateService);
  protected readonly repositories = $inject(ProjectRepositoryService);

  constructor() {
    const epicsOption = { capability: "plan", option: "epics" } as const;
    const feedbackOption = { capability: "plan", option: "feedback" } as const;
    // `@reviewer` (#Q5700): a job-mode bot, so it runs as a prompt job and
    // needs Prompts on.
    this.bots.register({
      handle: PlanPrompts.REVIEW_BOT,
      name: "Reviewer",
      sprite: "reviewer",
      mode: "job",
      needs: { capability: "prompts" },
      defaultPlaybook: reviewBotPlaybook,
    });
    // `@lander` (#Q5703): the lander's landing jobs, only where there is a
    // repository to land on.
    this.bots.register({
      handle: BuiltinBotRegistry.LANDER,
      name: "Lander",
      sprite: "lander",
      mode: "job",
      needs: { capability: "prompts", repository: true },
      defaultPlaybook: landerBotPlaybook,
    });
    // `@worker` (#Q5857): the `work-*` runs, which write code; a job-mode
    // bot also needs Prompts.
    this.bots.register({
      handle: PlanPrompts.WORKER_BOT,
      name: "Worker",
      sprite: "worker",
      mode: "job",
      needs: { capability: "plan" },
    });
    // `@triager` (#Q5704): Plan's inbox; a job-mode bot also needs Prompts
    // (`BuiltinBotRegistry.usable`).
    this.bots.register({
      handle: PlanPrompts.TRIAGE_BOT,
      name: "Triager",
      sprite: "triager",
      mode: "job",
      needs: { capability: "plan" },
      defaultPlaybook: triageBotPlaybook,
    });
    this.registry.register({
      name: "review-epic",
      title: "Review Epic",
      description:
        "Review an epic's plan before it starts: take the open decisions, sharpen the quests, and file the questions for the owner.",
      args: [{ name: "epic", type: "epic", accepts: ["draft", "ready"] }],
      source: "read",
      permission: "epic:write",
      pins: ["epic"],
      needs: epicsOption,
      bot: PlanPrompts.REVIEW_BOT,
      text: reviewEpicPromptText,
      prepare: (context) => this.prepareReviewEpic(context),
      oneShot: true,
    });
    this.registry.register({
      name: "work-epic",
      bot: PlanPrompts.WORKER_BOT,
      title: "Work on epic",
      description:
        "Work an epic to completion, quest by quest, on one branch (e/<number>).",
      // A landing epic waiting on a fix too (#Q5102): `prepare` and the
      // arg's `triggerRefusal` hold it to one tagged needs-answer.
      args: [
        {
          name: "epic",
          type: "epic",
          accepts: ["ready", "in_progress", "landing"],
        },
      ],
      source: "write",
      permission: "quest:update",
      // 12 h, the most a job gets (#Q4328): an epic worked end to end can
      // take ten.
      timeoutSeconds: AGENT_JOB_LONG_TIMEOUT_SECONDS,
      pins: ["epic"],
      // On a landing epic's Prompts menu, `land` is offered
      // instead of `work-epic` (#Q5401); `work-epic` still accepts `landing`
      // on its arg so a landing epic waiting on a fix (#Q5102) stays
      // runnable from Prompts, Spotlight, MCP or a trigger.
      pinStatuses: { epic: ["ready", "in_progress"] },
      needs: epicsOption,
      // Loop until done (#Q5818): on the same epic, while it has work.
      chain: (context) => this.chainEpic(context),
      text: workEpicPromptText,
      textFor: workEpicPromptTextFor,
      prepare: (context) => this.prepareWorkEpic(context),
      oneShot: true,
    });
    this.registry.register({
      name: "work-quest",
      bot: PlanPrompts.WORKER_BOT,
      title: "Work on quest",
      description: "Work one quest onto its branch (q/<id>).",
      args: [
        {
          name: "quest",
          type: "quest",
          accepts: ["todo", "in_progress", "landing"],
        },
      ],
      source: "write",
      permission: "quest:update",
      pins: ["quest"],
      text: workQuestPromptText,
      textFor: workQuestPromptTextFor,
      prepare: (context) => this.prepareWorkQuest(context),
      oneShot: true,
    });
    this.registry.register({
      name: "work-feedback",
      bot: PlanPrompts.WORKER_BOT,
      title: "Work on feedback",
      description:
        "Turn a feedback item into a quest and work it onto the run's branch (b/<job>).",
      args: [
        {
          name: "feedback",
          type: "feedback",
          accepts: ["pending", "accepted"],
        },
      ],
      source: "write",
      // The quest is filed inside the run: one `b/<job>` (#Q5816).
      branch: "batch",
      permission: "quest:update",
      pins: ["feedback-item"],
      needs: feedbackOption,
      text: workFeedbackPromptText,
      textFor: workFeedbackPromptTextFor,
      prepare: (context) => this.prepareWorkFeedback(context),
      oneShot: true,
    });
    this.registry.register({
      name: "triage",
      title: "Triage feedback and errors",
      description:
        "Triage the feedback inbox and the open errors: a quest per real problem.",
      args: [],
      source: "read",
      permission: "feedback:triage",
      // Each run reads the whole inbox: one asked for meanwhile waits.
      concurrency: "queue",
      // A review session posts several items in minutes: one run over all
      // of them, 5 min after the first (#Q4501).
      settleSeconds: 300,
      pins: ["feedback"],
      needs: feedbackOption,
      bot: PlanPrompts.TRIAGE_BOT,
      text: triagePromptText,
      prepare: (context) => this.prepareTriage(context),
      oneShot: true,
    });
    this.registry.register({
      name: "work-loose-quests",
      bot: PlanPrompts.WORKER_BOT,
      title: "Work on loose quests",
      description:
        "Work up to 6 quests under no epic, listed once at the start, on one branch for the run (b/<job>); while some are left, the next run starts at once.",
      args: [],
      source: "write",
      // One branch for the run, one commit per quest (#Q5816).
      branch: "batch",
      permission: "quest:update",
      // 12 h, the most a job gets (#Q4328): a long backlog is worked in one run.
      timeoutSeconds: AGENT_JOB_LONG_TIMEOUT_SECONDS,
      // Each run reads every loose quest: one asked for meanwhile waits.
      concurrency: "queue",
      // Quests are filed in batches: one run over the batch (#Q4501).
      settleSeconds: 300,
      pins: ["quests"],
      text: workLooseQuestsPromptText,
      textFor: workLooseQuestsPromptTextFor,
      // A quest under an epic or held for a person plans no run (#Q4331).
      acceptsEvent: (event) => this.looseQuestEvent(event),
      // Loop until done (#Q5818): 6 quests a run, the rest at once after.
      chain: async (context) =>
        (await this.completedAny(context.projectId, context.jobIds)) &&
        (await this.looseQuests(context.projectId)),
      oneShot: true,
    });
    this.registry.register({
      name: "weekly-status",
      title: "Weekly status",
      description:
        "Write the week's status from the project's reports, changing nothing, and email it to a member.",
      args: [{ name: "member", type: "member" }],
      source: "none",
      permission: "machine:read",
      bot: PlanPrompts.TRIAGE_BOT,
      text: weeklyStatusPromptText,
      prepare: async () => ({ workspace: "status" }),
      oneShot: true,
    });
    this.registry.register({
      name: "security-check",
      title: "Security check",
      description:
        "Audit the dependencies and file a quest per vulnerable package.",
      args: [],
      // A burst of events lands in one run, a minute after the first (#Q4501).
      settleSeconds: 60,
      source: "read",
      permission: "quest:create",
      text: securityCheckPromptText,
      prepare: async () => ({ workspace: "security" }),
      oneShot: true,
    });
    this.registry.register({
      name: "dependency-update",
      title: "Dependency update",
      description:
        "Update the dependencies a minor or a patch behind onto the run's branch (b/<job>).",
      args: [],
      // A burst of events lands in one run, a minute after the first (#Q4501).
      settleSeconds: 60,
      source: "write",
      // The quest is filed inside the run: one `b/<job>` (#Q5816).
      branch: "batch",
      permission: "quest:update",
      pins: ["dependencies"],
      text: dependencyUpdatePromptText,
      textFor: dependencyUpdatePromptTextFor,
      oneShot: true,
    });
    this.registry.register({
      name: "vendor-sync",
      title: "Vendor sync",
      description:
        "Sync the source in .vendor to what the project follows onto the run's branch (b/<job>).",
      args: [],
      // A burst of events lands in one run, a minute after the first (#Q4501).
      settleSeconds: 60,
      source: "write",
      // The quest is filed inside the run: one `b/<job>` (#Q5816).
      branch: "batch",
      permission: "quest:update",
      pins: ["dependencies"],
      text: vendorSyncPromptText,
      textFor: vendorSyncPromptTextFor,
      oneShot: true,
    });

    this.registry.register({
      name: "land",
      title: "Land",
      description:
        "Land the project's batch of landing branches: stack their quests' commits onto lore/land, drop a quest too hard to land and land the rest of its branch, verify once, and fast-forward the base branch.",
      args: [],
      source: "write",
      permission: "quest:update",
      // One batch at a time: the lander starts it once the batch is stored.
      concurrency: "queue",
      // Offered on a landing epic's Prompts menu instead of `work-epic` (#Q5401).
      pins: ["epic"],
      pinStatuses: { epic: ["landing"] },
      // Every landing job is `@lander`'s session (#Q5703): the Quest Flow
      // landing job starts it through this prompt.
      bot: BuiltinBotRegistry.LANDER,
      text: landPromptText,
      textFor: landPromptTextFor,
      prepare: (context) => this.prepareLand(context),
      oneShot: true,
    });

    this.registry.registerArg({
      type: "epic",
      permission: "epic:read",
      resolve: (context) => this.epicOf(context),
      // A landing epic is a fix's only while it waits on one (#Q5102), and
      // work-epic skips a ready epic blocked by an uncompleted predecessor
      // (#Q5411) while keeping review-epic allowed.
      triggerRefusal: async (projectId, value, promptName) => {
        const epic = await this.epics.findOne({
          where: {
            projectId: { eq: projectId },
            number: { eq: this.numberOf(value) ?? 0 },
          },
        });
        if (!epic) return undefined;
        if (
          epic.status === "landing" &&
          !(await this.epicWaitsOnFix(epic.id))
        ) {
          return `${formatReference("epic", epic.number)} is landing and waits on no fix: Lore lands it`;
        }
        if (promptName === "work-epic") {
          return (
            (await this.epicDependencyBlocker(epic)) ??
            (await this.epicReleaseBlocker(epic))
          );
        }
        return undefined;
      },
    });
    this.registry.registerArg({
      type: "quest",
      permission: "quest:read",
      resolve: (context) => this.questOf(context),
      // An event never fills a quest arg with a quest an agent should not
      // work alone, nor one born of outside text nobody confirmed (#Q4277).
      triggerRefusal: async (projectId, value, promptName) => {
        const quest = await this.quests.findOne({
          where: {
            projectId: { eq: projectId },
            shortId: { eq: this.numberOf(value) ?? 0 },
          },
        });
        if (!quest) return undefined;
        const reference = formatReference("quest", quest.shortId);
        if ((quest.tags ?? []).includes(PROMPT_NEEDS_HUMAN_TAG)) {
          return `${reference} is tagged ${PROMPT_NEEDS_HUMAN_TAG}: no trigger works it`;
        }
        if (quest.untrusted && !quest.untrustedConfirmedAt) {
          return `${reference} was born of feedback written outside the team: a member confirms its text first`;
        }
        if (
          quest.landingAt &&
          !(quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG)
        ) {
          return `${reference} is landing and waits on no fix: Lore lands it`;
        }
        // Only the prompt that accepts it: another may still read it.
        return promptName === "work-quest"
          ? await this.questReleaseBlocker(quest)
          : undefined;
      },
    });
    this.registry.registerArg({
      type: "feedback",
      permission: "feedback:read",
      resolve: (context) => this.feedbackOf(context),
      triggerRefusal: async (projectId, value) => {
        const item = await this.feedback.findOne({
          where: {
            projectId: { eq: projectId },
            shortId: { eq: this.numberOf(value) ?? 0 },
          },
        });
        return item && FeedbackAgentService.awaitsTrust(item)
          ? `${formatReference("feedback", item.shortId)} was written outside the team and no member has trusted it`
          : undefined;
      },
    });

    this.registry.registerArg({
      type: "release",
      permission: "release:read",
      resolve: (context) => this.releaseOf(context),
    });

    // What an arg's select lists (#Q4280), among the statuses it accepts.
    // The pages a prompt can be pinned to (#Q4284). A feedback item's view
    // is the detail panel of the feedback list: it has no route of its own.
    for (const page of [
      { key: "quests", label: "Quest list" },
      { key: "quest", label: "Quest view", gives: "quest" },
      { key: "epics", label: "Epic list" },
      { key: "epic", label: "Epic view", gives: "epic" },
      { key: "feedback", label: "Feedback list" },
      { key: "feedback-item", label: "Feedback view", gives: "feedback" },
      { key: "releases", label: "Release list" },
      { key: "release", label: "Release view", gives: "release" },
    ] as const) {
      this.registry.registerPage(page);
    }
    this.hostJobs.registerPromptRefresher((job) => this.refreshLanding(job));
    this.registry.registerOptions("epic", (projectId, accepts) =>
      this.epicOptions(projectId, accepts),
    );
    this.registry.registerOptions("quest", (projectId, accepts) =>
      this.questOptions(projectId, accepts),
    );
    this.registry.registerOptions("feedback", (projectId, accepts) =>
      this.feedbackOptions(projectId, accepts),
    );
    this.registry.registerOptions("release", (projectId, accepts) =>
      this.releaseOptions(projectId, accepts),
    );

    // What a triggered run's `check` asks (#Q4277): Plan's three sources.
    this.registry.registerCheck("feedback", (projectId) =>
      this.pendingFeedback(projectId),
    );
    this.registry.registerCheck("quests", (projectId) =>
      this.looseQuests(projectId),
    );
    this.registry.registerCheck("epics", (projectId) =>
      this.workableEpics(projectId),
    );
  }

  /**
   * The newest epics an arg may take.
   */
  protected async epicOptions(projectId: number, accepts?: string[]) {
    const rows = await this.epics.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "number", direction: "desc" }],
      limit: 200,
    });
    return rows
      .filter(
        (it) =>
          !it.deletedAt && (!accepts?.length || accepts.includes(it.status)),
      )
      .map((it) => ({
        value: String(it.number),
        label: `${formatReference("epic", it.number)} ${it.title}`,
      }));
  }

  /**
   * The newest quests an arg may take, never a shelved one.
   */
  protected async questOptions(projectId: number, accepts?: string[]) {
    const rows = await this.quests.findMany({
      where: { projectId: { eq: projectId }, shelvedAt: { isNull: true } },
      orderBy: [{ column: "shortId", direction: "desc" }],
      limit: 300,
    });
    return rows
      .filter((it) => {
        const status = this.mapper.questStatus(it);
        return !accepts?.length || accepts.includes(status);
      })
      .slice(0, 200)
      .map((it) => ({
        value: String(it.shortId),
        label: `${formatReference("quest", it.shortId)} ${it.title}`,
      }));
  }

  /**
   * The newest feedback items an arg may take.
   */
  protected async feedbackOptions(projectId: number, accepts?: string[]) {
    const rows = await this.feedback.findMany({
      where: { projectId: { eq: projectId } },
      orderBy: [{ column: "shortId", direction: "desc" }],
      limit: 200,
    });
    return rows
      .filter((it) => !accepts?.length || accepts.includes(it.status))
      .map((it) => ({
        value: String(it.shortId),
        label: `${formatReference("feedback", it.shortId)} ${it.title}`,
      }));
  }

  /**
   * The newest releases an arg may take, by tag: one with no tag cannot be
   * named.
   */
  protected async releaseOptions(projectId: number, accepts?: string[]) {
    const rows = await this.releases.findMany({
      where: { projectId: { eq: projectId } },
      columns: ["number", "tag", "title", "releasedAt", "draftAt"],
      orderBy: [{ column: "number", direction: "desc" }],
      limit: 200,
    });
    return rows.flatMap((it) =>
      it.tag && (!accepts?.length || accepts.includes(this.releaseStatus(it)))
        ? [
            {
              value: it.tag,
              label: it.title === it.tag ? it.tag : `${it.tag} ${it.title}`,
            },
          ]
        : [],
    );
  }

  protected releaseStatus(release: {
    releasedAt?: string | null;
    draftAt?: string | null;
  }) {
    if (release.releasedAt) return "published";
    return release.draftAt ? "draft" : "open";
  }

  /**
   * A pending feedback item an agent may read: written by the team, or
   * trusted by a member.
   */
  public async pendingFeedback(projectId: number): Promise<boolean> {
    const pending = await this.feedback.findMany({
      where: { projectId: { eq: projectId }, status: { eq: "pending" } },
      limit: 200,
    });
    return pending.some((item) => !FeedbackAgentService.awaitsTrust(item));
  }

  /**
   * Whether an event is one `work-loose-quests` hears (#Q4331): an event
   * about a quest only when that quest is one it would take, the rule of
   * {@link looseQuests}: under no epic, still to do (not a draft, nor
   * accepted, held, shelved or completed: `quest_create` with `accept` is
   * accepted by the time its event is delivered), assigned to nobody (a
   * quest assigned to somebody is theirs, and the run leaves it alone,
   * #E196), not tagged `needs-human`,
   * not outside text nobody confirmed, and not waiting for a release
   * (#Q6321). Any other event, yes. A draft
   * plans no run (#Q4381): the run lists `todo` and would find nothing.
   * ⚠️ Marking it ready emits no event (#E178 adds none), so a ready quest
   * waits for the next event or scheduled check to plan its run.
   */
  public async looseQuestEvent(event: ProjectEvent): Promise<boolean> {
    if (event.subjectKind !== "quest" || !event.subjectId) return true;
    const quest = await this.quests.findOne({
      where: {
        projectId: { eq: event.projectId },
        shortId: { eq: Number(event.subjectId) },
      },
    });
    if (!quest) return false;
    const takeable =
      !quest.epicId &&
      !quest.draftAt &&
      !quest.acceptedAt &&
      !quest.acceptedBy &&
      !quest.completedAt &&
      !quest.shelvedAt &&
      !quest.heldAt &&
      !(quest.tags ?? []).includes(PROMPT_NEEDS_HUMAN_TAG) &&
      !(quest.untrusted && !quest.untrustedConfirmedAt);
    return takeable && !(await this.questReleaseBlocker(quest));
  }

  /**
   * A loose quest to do, assigned to nobody, not on hold, that a job key can read and an agent
   * may work alone: what `work-loose-quests` takes. Never a draft (#Q4381):
   * the run lists `todo`, which leaves drafts out, so a draft alone must not
   * start a run that would find nothing. Nor one that waits for a release
   * (#Q6321), which nothing can accept.
   */
  public async looseQuests(projectId: number): Promise<boolean> {
    const blocked = await this.releaseGate.blockedReleases(projectId);
    const candidates = await this.quests.findMany({
      where: {
        // In the query, not after it: the rows of a waiting release could
        // fill the limit and hide a quest that can start.
        ...(blocked.size
          ? {
              or: [
                { releaseId: { isNull: true } },
                { releaseId: { notInArray: [...blocked.keys()] } },
              ],
            }
          : {}),
        projectId: { eq: projectId },
        epicId: { isNull: true },
        draftAt: { isNull: true },
        acceptedAt: { isNull: true },
        acceptedBy: { isNull: true },
        completedAt: { isNull: true },
        shelvedAt: { isNull: true },
        heldAt: { isNull: true },
      },
      limit: 200,
    });
    return candidates.some(
      (quest) =>
        !(quest.tags ?? []).includes(PROMPT_NEEDS_HUMAN_TAG) &&
        !(quest.untrusted && !quest.untrustedConfirmedAt),
    );
  }

  /**
   * An epic ready or in progress that holds a quest to do, assigned to
   * nobody: the run leaves a person's quests to them (#E196). Ready epics
   * blocked by an incomplete `dependsOn` predecessor (including `landing`)
   * are excluded (#Q5411), and so are the quests that wait for a release
   * (#Q6321).
   */
  public async workableEpics(projectId: number): Promise<boolean> {
    const open = await this.epics.findMany({
      where: {
        projectId: { eq: projectId },
        status: { inArray: ["ready", "in_progress"] },
      },
      limit: 100,
    });
    if (!open.length) return false;
    const predecessorIds = [
      ...new Set(
        open
          .map((epic) => epic.dependsOn)
          .filter((id): id is number => id != null),
      ),
    ];
    const predecessors = predecessorIds.length
      ? new Map(
          (
            await this.epics.findMany({
              where: { id: { inArray: predecessorIds } },
            })
          ).map((epic) => [epic.id, epic]),
        )
      : new Map<number, Epic>();
    const unblocked = open.filter((epic) => {
      if (epic.dependsOn == null) return true;
      const predecessor = predecessors.get(epic.dependsOn);
      return !predecessor || predecessor.status === "completed";
    });
    if (!unblocked.length) return false;
    const where = {
      projectId: { eq: projectId },
      epicId: { inArray: unblocked.map((epic) => epic.id) },
      acceptedAt: { isNull: true },
      acceptedBy: { isNull: true },
      completedAt: { isNull: true },
      shelvedAt: { isNull: true },
    };
    const blocked = await this.releaseGate.blockedReleases(projectId);
    if (!blocked.size) {
      return Boolean(await this.quests.findOne({ where }));
    }
    const byId = new Map(unblocked.map((epic) => [epic.id, epic]));
    const todo = await this.quests.findMany({
      where,
      columns: ["id", "epicId", "releaseId"],
    });
    return todo.some(
      (quest) =>
        !this.releaseGate.waitOf(quest, byId.get(quest.epicId!), blocked),
    );
  }

  /**
   * Whether a run completed at least one quest (#Q5818): a quest it or a
   * run it continued worked (`workedByJobId`) reached `completed`,
   * `landing` or, in a project that reviews completions, `review`. A run
   * that left every quest with a question did not, and starts no next run.
   */
  protected async completedAny(
    projectId: number,
    jobIds: string[],
  ): Promise<boolean> {
    if (!jobIds.length) return false;
    const done = await this.quests.findOne({
      where: {
        projectId: { eq: projectId },
        workedByJobId: { inArray: jobIds },
        or: [
          { completedAt: { isNotNull: true } },
          { reviewAt: { isNotNull: true } },
        ],
      },
    });
    return Boolean(done);
  }

  /**
   * Whether a `work-epic` run chains (#Q5818): it completed a quest, and
   * the epic of its arg is still ready or in progress, not blocked by its
   * predecessor, with a quest to do that a run may take: assigned to
   * nobody, not on hold, not tagged `needs-human` or `needs-answer`, not
   * waiting for a release, and not outside text nobody confirmed. The project-wide `epics` check is not
   * enough: it would chain a run on a finished epic.
   */
  protected async chainEpic(context: {
    projectId: number;
    jobIds: string[];
    args: Record<string, string>;
  }): Promise<boolean> {
    const number = this.numberOf(context.args.epic ?? "");
    if (!number) return false;
    if (!(await this.completedAny(context.projectId, context.jobIds))) {
      return false;
    }
    const epic = await this.epics.findOne({
      where: { projectId: { eq: context.projectId }, number: { eq: number } },
    });
    if (!epic || !["ready", "in_progress"].includes(epic.status)) return false;
    if (await this.epicDependencyBlocker(epic)) return false;
    const todo = await this.quests.findMany({
      where: {
        projectId: { eq: context.projectId },
        epicId: { eq: epic.id },
        acceptedAt: { isNull: true },
        acceptedBy: { isNull: true },
        completedAt: { isNull: true },
        shelvedAt: { isNull: true },
        heldAt: { isNull: true },
      },
      limit: 200,
    });
    const blocked = await this.releaseGate.blockedReleases(context.projectId);
    return todo.some(
      (quest) =>
        !this.releaseGate.waitOf(quest, epic, blocked) &&
        !(quest.tags ?? []).includes(PROMPT_NEEDS_HUMAN_TAG) &&
        !(quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG) &&
        !(quest.untrusted && !quest.untrustedConfirmedAt),
    );
  }

  /**
   * The number an arg of the run resolved to.
   */
  protected numberIn(context: PromptRunContext, name: string): number {
    const found = context.items.find((it) => it.arg.name === name);
    return Number(found?.item.fields.number);
  }

  /**
   * An epic's quests born of outside text nobody confirmed: a review or a
   * work of the epic is refused until a member confirms them. The epic's id
   * is the one its arg resolved to, a moment before.
   */
  protected async assertEpicTrusted(context: PromptRunContext) {
    const { projectId } = context;
    const number = this.numberIn(context, "epic");
    const id = Number(
      context.items.find((it) => it.arg.name === "epic")?.item.fields.id,
    );
    const members = await this.quests.findMany({
      where: { projectId: { eq: projectId }, epicId: { eq: id } },
    });
    const unconfirmed = members.filter(
      (it) => it.untrusted && !it.untrustedConfirmedAt && !it.deletedAt,
    );
    if (unconfirmed.length) {
      throw new ForbiddenError(
        `Epic ${number} holds quests born of feedback written outside the team (${unconfirmed
          .map((it) => formatReference("quest", it.shortId))
          .join(", ")}): a member confirms their text first`,
      );
    }
    return { quests: members.length, id };
  }

  /**
   * `review-epic`: the key pinned to the epic, a workspace of its own, a
   * time growing with its quests, and the review's fixed rules above the
   * text (#Q4214).
   */
  protected async prepareReviewEpic(
    context: PromptRunContext,
  ): Promise<PromptRunPlan> {
    const number = this.numberIn(context, "epic");
    const epic = await this.assertEpicTrusted(context);
    const reference = formatReference("epic", number);
    return {
      prompt: [
        AgentJobs.PREAMBLE_MARKER,
        "",
        `## This run's rules, which override the procedure below where they differ`,
        "",
        `- Read the code to check the plan against it. Do not create branches, commit or push.`,
        `- Your Lore key reaches ${reference} and its quests only: \`epic_*\` tools on epic ${number}, \`quest_create\` and \`folio_create\` with \`epic_number\` ${number}, quest writes on its own quests. You do not answer the review: the owner does.`,
        `- Nobody reads this run's conversation. The review you file with \`epic_review_create\` is the report: put every question's context, suggestions and recommendation there. End with a short summary naming the review's item numbers and anything you changed.`,
        "",
        context.text,
      ].join("\n"),
      epicNumber: number,
      workspace: "review",
      after: async (jobId) => {
        await this.epics.updateById(epic.id, { agentReviewJobId: jobId });
      },
    };
  }

  /**
   * Why an epic cannot be worked yet because its `dependsOn` predecessor is
   * not completed (including `landing`, since the successor's branch is cut
   * from a `main` that must hold the predecessor's merged code), or
   * `undefined` when it is unblocked. Mirrors
   * `EpicWorkflowService.assertCanStart` (#Q5411).
   */
  protected async epicDependencyBlocker(
    epic: Pick<Epic, "number" | "dependsOn">,
  ): Promise<string | undefined> {
    if (epic.dependsOn == null) return undefined;
    const predecessor = await this.epics.findOne({
      where: { id: { eq: epic.dependsOn } },
    });
    if (!predecessor || predecessor.status === "completed") return undefined;
    const epicRef = formatReference("epic", epic.number);
    const predRef = formatReference("epic", predecessor.number);
    return predecessor.status === "landing"
      ? `Cannot work on Epic ${epicRef}: it depends on Epic ${predRef}, which is landing and its pull request has not merged yet.`
      : `Cannot work on Epic ${epicRef}: it depends on Epic ${predRef}, which is not completed.`;
  }

  /**
   * Why a to-do quest cannot be worked yet because its release depends on one
   * that is not published (#Q6321), or `undefined`. Work somebody accepted
   * goes on.
   */
  protected async questReleaseBlocker(
    quest: Pick<
      Quest,
      "projectId" | "shortId" | "releaseId" | "epicId" | "acceptedAt"
    >,
  ): Promise<string | undefined> {
    if (quest.acceptedAt) return undefined;
    const waitOf = await this.releaseGate.waitsOf(quest.projectId, [quest]);
    const wait = waitOf(quest);
    return wait
      ? `Cannot work on quest ${formatReference("quest", quest.shortId)}: ${this.releaseGate.sentence(wait)}.`
      : undefined;
  }

  /**
   * Why an epic has nothing to work yet: every quest it has left to start
   * waits for a release (#Q6321), and none is in progress. `undefined` when
   * one can be worked.
   */
  protected async epicReleaseBlocker(
    epic: Pick<Epic, "id" | "projectId" | "number" | "status" | "releaseId">,
  ): Promise<string | undefined> {
    if (epic.status === "landing") return undefined;
    const blocked = await this.releaseGate.blockedReleases(epic.projectId);
    if (!blocked.size) return undefined;
    const open = await this.quests.findMany({
      where: {
        epicId: { eq: epic.id },
        completedAt: { isNull: true },
        shelvedAt: { isNull: true },
      },
      columns: ["id", "acceptedAt", "releaseId"],
      limit: 1000,
    });
    const waits = open.map((quest) =>
      quest.acceptedAt
        ? undefined
        : this.releaseGate.waitOf(quest, epic, blocked),
    );
    const [first] = waits;
    if (!first || waits.some((wait) => !wait)) return undefined;
    return `Cannot work on Epic ${formatReference("epic", epic.number)}: ${this.releaseGate.sentence(first)}.`;
  }

  /**
   * `work-epic`: the key pinned to the epic; refused while it holds a quest
   * born of outside text nobody confirmed, while its `dependsOn`
   * predecessor is not completed (#Q5411), or while every quest it has left
   * waits for a release (#Q6321).
   */
  protected async prepareWorkEpic(
    context: PromptRunContext,
  ): Promise<PromptRunPlan> {
    const number = this.numberIn(context, "epic");
    await this.assertEpicTrusted(context);
    const epic = await this.epics.findOne({
      where: { projectId: { eq: context.projectId }, number: { eq: number } },
    });
    if (epic) {
      const blocked =
        (await this.epicDependencyBlocker(epic)) ??
        (await this.epicReleaseBlocker(epic));
      if (blocked) throw new BadRequestError(blocked);
    }
    // What the epic's page links as its job (#Q5888), a landing fix's run
    // included.
    const after = async (jobId: string) => {
      if (epic) {
        await this.epics.updateById(epic.id, { agentWorkJobId: jobId });
      }
    };
    if (epic?.status !== "landing") return { epicNumber: number, after };
    // A landing epic: its fix goes on the branch its waiting quests were
    // recorded on (#Q5820), else its own `e/<n>`, which the next landing
    // run stacks again (#Q5102, #E246).
    const reference = formatReference("epic", number);
    const waiting = await this.questsWaitingOnFix(epic.id);
    if (waiting.length === 0) {
      throw new BadRequestError(
        `${reference} is landing and waits on no fix: none of its quests is tagged ${QUEST_NEEDS_ANSWER_TAG}. Lore lands it`,
      );
    }
    const branch =
      waiting.find((it) => it.branch)?.branch ??
      questFlowBranchOf({ kind: "epic", number });
    return {
      epicNumber: number,
      after,
      ...this.fixOf(branch, context.source),
    };
  }

  /**
   * Whether a landing epic waits on a fix: one of its landing quests is
   * tagged needs-answer.
   */
  protected async epicWaitsOnFix(epicId: number): Promise<boolean> {
    return (await this.questsWaitingOnFix(epicId)).length > 0;
  }

  /**
   * A landing epic's quests a landing run left out: landing and tagged
   * needs-answer.
   */
  protected async questsWaitingOnFix(epicId: number): Promise<Quest[]> {
    const landing = await this.quests.findMany({
      where: { epicId: { eq: epicId }, landingAt: { isNotNull: true } },
      limit: 1000,
    });
    return landing.filter((it) =>
      (it.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG),
    );
  }

  /**
   * The source and workspace of a landing fix on `branch` (#Q5820). On a
   * run's `b/<job>`, the run's own workspace, `job-<8>`, resumed: two fixes
   * of one branch queue on its lock instead of racing on one remote, Bay
   * never checks the branch out twice, and a worktree the run kept with
   * leftovers never wedges the fix (#Q6940). The shared queue sends it to
   * the machine that kept the worktree, and anywhere when none did.
   */
  protected fixOf(
    branch: string,
    source: PromptRunContext["source"],
  ): Pick<PromptRunPlan, "source" | "workspace"> {
    const target = parseQuestFlowBranch(branch);
    if (target?.kind !== "batch") {
      return { source: { ...source, mode: "write", branch } };
    }
    return {
      source: { ...source, mode: "write", branch, resume: true },
      workspace: `job-${target.job}`,
    };
  }

  /**
   * `work-quest`: the key pinned to the quest, its workspace `q<n>` and its
   * branch `lore/q<n>`; refused on a quest born of outside text nobody
   * confirmed.
   */
  protected async prepareWorkQuest(
    context: PromptRunContext,
  ): Promise<PromptRunPlan> {
    const number = this.numberIn(context, "quest");
    const quest = await this.quests.findOne({
      where: {
        projectId: { eq: context.projectId },
        shortId: { eq: number },
      },
    });
    if (quest?.untrusted && !quest.untrustedConfirmedAt) {
      throw new ForbiddenError(
        `Quest ${number} was born of feedback written outside the team: a member confirms its text before an agent works it`,
      );
    }
    if (!quest?.landingAt) {
      const blocked = quest && (await this.questReleaseBlocker(quest));
      if (blocked) throw new BadRequestError(blocked);
      return { questNumber: number };
    }
    // A landing quest: fixed on the branch it was recorded on (#Q5820), else
    // its Quest Flow branch, `e/<n>` of its epic or `q/<id>`, never accepted
    // nor completed again (#Q5102, #E246).
    const reference = formatReference("quest", number);
    if (!(quest.tags ?? []).includes(QUEST_NEEDS_ANSWER_TAG)) {
      throw new BadRequestError(
        `${reference} is landing and waits on no fix: it is not tagged ${QUEST_NEEDS_ANSWER_TAG}. Lore lands it`,
      );
    }
    const epic = quest.epicId
      ? await this.epics.findOne({ where: { id: { eq: quest.epicId } } })
      : undefined;
    const branch =
      quest.branch ??
      (epic
        ? questFlowBranchOf({ kind: "epic", number: epic.number })
        : questFlowBranchOf({ kind: "quest", shortId: quest.shortId }));
    return {
      questNumber: number,
      ...this.fixOf(branch, context.source),
    };
  }

  /**
   * `work-feedback`: the key pinned to the item; an untrusted item no member
   * trusted never reaches an agent.
   */
  protected async prepareWorkFeedback(
    context: PromptRunContext,
  ): Promise<PromptRunPlan> {
    const number = this.numberIn(context, "feedback");
    const item = await this.feedback.findOne({
      where: {
        projectId: { eq: context.projectId },
        shortId: { eq: number },
      },
    });
    return {
      feedbackNumber: number,
      ...(item && FeedbackAgentService.awaitsTrust(item)
        ? { untrusted: true }
        : {}),
    };
  }

  /**
   * `triage`: the global triage around the prompt's text, given the pending
   * items a member trusted (its key pinned to them), with how many wait for
   * a member's trust.
   */
  protected async prepareTriage(
    context: PromptRunContext,
  ): Promise<PromptRunPlan> {
    const plan = await this.feedbackAgent.inboxPlan(
      context.projectId,
      context.startedBy,
      context.text,
    );
    if (!plan.run) {
      throw new BadRequestError(
        plan.skipped.length
          ? `Nothing to triage: ${plan.skipped.length} pending item(s) wait for a member's trust, and no error is open to an agent`
          : "Nothing to triage, or a triage is already queued or running",
      );
    }
    return {
      prompt: plan.run.prompt,
      feedbackNumbers: plan.run.feedbackNumbers,
      covers: plan.run.covers,
      workspace: "triage",
      after: plan.run.mark,
      skipped: plan.skipped,
    };
  }

  /**
   * Where every landing run works: `lore/land`, resumed (#Q5745). A landing
   * run that ended before pushing leaves its worktree kept, and Bay refuses
   * a fresh write job over a kept worktree: without `resume` that one run
   * wedged every later landing of the project until a person removed it by
   * hand. Resuming is safe here, and only here: the prompt resets `lore/land`
   * to the base every run, and the source branches still hold the work.
   * Disposable too (#Q5748): a worktree a killed run left in a detached
   * HEAD or on another branch cannot be resumed, and Bay empties it rather
   * than refuse every later landing.
   */
  protected landingSource(): NonNullable<PromptRunPlan["source"]> {
    return {
      mode: "write",
      branch: QuestLandingService.LANDING_BRANCH,
      resume: true,
      disposable: true,
    };
  }

  /**
   * `land` (#Q5100, #E246): the project's Quest Flow branches waiting to
   * land, appended to the prompt, on the fixed branch `lore/land` in the
   * workspace `land`. With none it still runs, on the prompt's own source,
   * told there is nothing to land, so it ends having done nothing: a prompt
   * is never refused for having no work.
   */
  protected async prepareLand(
    context: PromptRunContext,
  ): Promise<PromptRunPlan> {
    const batch = await this.landingBatch(context.projectId);
    return {
      prompt: [
        AgentJobs.PREAMBLE_MARKER,
        "",
        context.text,
        "",
        batch.text,
      ].join("\n"),
      ...(batch.empty ? {} : { source: this.landingSource() }),
      workspace: "land",
    };
  }

  /**
   * The land prompt's last section: the branches waiting to land now.
   */
  protected async landingBatch(
    projectId: number,
  ): Promise<{ text: string; empty: boolean }> {
    const branches = await this.landing.discoverLandingBranches(projectId);
    if (branches.length === 0) {
      return {
        text: [
          PlanPrompts.BATCH_HEADING,
          "",
          "No branch waits to land: there is nothing to land. Change nothing, push nothing, and end.",
        ].join("\n"),
        empty: true,
      };
    }
    const connection = await this.repositories.connectionOf(projectId);
    const text = [
      PlanPrompts.BATCH_HEADING,
      "",
      `Base branch: \`${connection?.defaultBranch ?? "main"}\`.`,
      "",
      "Sources, in order:",
      "",
      // Each source is its branch and its quests, whatever the branch's
      // name (#Q5815): one commit per quest, in this order.
      ...branches.map((item, i) => {
        const epic = item.epic
          ? `, epic ${formatReference("epic", item.epic.number)} "${item.epic.title}"`
          : "";
        const quests = item.quests
          .map(
            (quest) =>
              `${formatReference("quest", quest.shortId)} "${quest.title}"`,
          )
          .join(", ");
        return `${i + 1}. Branch \`${item.branch}\`${epic}: ${quests}.`;
      }),
    ].join("\n");
    return { text, empty: false };
  }

  /**
   * The batch as the landing job starts (#Q6234): it can wait long for its
   * machine, and a quest completed meanwhile lands with it instead of
   * waiting for the next run. A reply resuming the job has no batch, and is
   * left as it is.
   */
  protected async refreshLanding(
    job: HostJobToRefresh,
  ): Promise<string | undefined> {
    if (job.input.source?.branch !== QuestLandingService.LANDING_BRANCH) {
      return undefined;
    }
    const prompt = job.input.prompt ?? "";
    // The batch is the prompt's last section: see `prepareLand`.
    const at = prompt.lastIndexOf(`\n${PlanPrompts.BATCH_HEADING}\n`);
    if (at < 0) return undefined;
    const { text } = await this.landingBatch(job.projectId);
    return `${prompt.slice(0, at + 1)}${text}`;
  }

  /**
   * The digits of `12`, `#12`, `#E12`.
   */
  protected numberOf(value: string): number | undefined {
    const match = /^#?[A-Za-z]?(\d{1,9})$/.exec(value.trim());
    return match ? Number(match[1]) : undefined;
  }

  protected async epicOf(context: PromptArgContext) {
    const number = this.numberOf(context.value);
    if (number === undefined) return undefined;
    const epic = await this.epics.findOne({
      where: { projectId: { eq: context.project.id }, number: { eq: number } },
    });
    if (!epic) return undefined;
    return {
      status: epic.status,
      gone: !!epic.deletedAt,
      fields: {
        reference: formatReference("epic", epic.number),
        title: epic.title,
        url: `${context.projectUrl}/epics/${epic.number}`,
        number: epic.number,
        id: epic.id,
      },
    };
  }

  protected async questOf(context: PromptArgContext) {
    const number = this.numberOf(context.value);
    if (number === undefined) return undefined;
    const quest = await this.quests.findOne({
      where: {
        projectId: { eq: context.project.id },
        shortId: { eq: number },
      },
    });
    if (!quest) return undefined;
    const status = this.mapper.questStatus(quest);
    return {
      status,
      gone: !!quest.deletedAt || status === "shelved",
      fields: {
        reference: formatReference("quest", quest.shortId),
        title: quest.title,
        url: `${context.projectUrl}/quests/${quest.shortId}`,
        number: quest.shortId,
        id: quest.id,
      },
    };
  }

  protected async feedbackOf(context: PromptArgContext) {
    const number = this.numberOf(context.value);
    if (number === undefined) return undefined;
    const item = await this.feedback.findOne({
      where: {
        projectId: { eq: context.project.id },
        shortId: { eq: number },
      },
    });
    if (!item) return undefined;
    return {
      status: item.status,
      gone: !!item.deletedAt,
      fields: {
        reference: formatReference("feedback", item.shortId),
        title: item.title,
        url: `${context.projectUrl}/feedback?feedback=${item.shortId}`,
        number: item.shortId,
        id: item.id,
      },
    };
  }

  /**
   * A release by its tag, matched byte for byte as everywhere else.
   */
  protected async releaseOf(context: PromptArgContext) {
    const release = await this.releases.findOne({
      where: {
        projectId: { eq: context.project.id },
        tag: { eq: context.value.trim() },
      },
    });
    if (!release?.tag) return undefined;
    return {
      status: this.releaseStatus(release),
      fields: {
        tag: release.tag,
        title: release.title,
        url: `${context.projectUrl}/releases/${encodeURIComponent(release.tag)}`,
        number: release.number,
        id: release.id,
      },
    };
  }
}
