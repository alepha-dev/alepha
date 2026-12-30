import {
  BestEffort,
  BotSignatures,
  CommentService,
  HostJobs,
  JobKeyService,
  MentionNotifier,
  ProjectSecurityService,
} from "@lore/core/api";
import {
  formatReference,
  isRecordableQuestBranch,
  parseQuestFlowBranch,
  type Project,
  REVIEW_POLICY_DEFAULT,
} from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ForbiddenError } from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import { type Quest, quests } from "../entities/quests.ts";
import type { Release } from "../entities/releases.ts";
import type { QuestResource } from "../schemas/questResourceSchema.ts";
import type { QuestUsageInput } from "../schemas/questUsageInputSchema.ts";
import type { ReleaseCascade } from "../schemas/releaseCascadeSchema.ts";
import { DefaultReleaseService } from "./DefaultReleaseService.ts";
import { EpicWorkflowService } from "./EpicWorkflowService.ts";
import { PlanCommentSubjects } from "./PlanCommentSubjects.ts";
import { QuestAttachmentService } from "./QuestAttachmentService.ts";
import { QuestDraftService } from "./QuestDraftService.ts";
import { QuestEventSources } from "./QuestEventSources.ts";
import { QuestHistoryEntries } from "./QuestHistoryEntries.ts";
import { QuestJobStamp } from "./QuestJobStamp.ts";
import { QuestLandingService } from "./QuestLandingService.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";
import { QuestService } from "./QuestService.ts";
import { QuestShelvingService } from "./QuestShelvingService.ts";
import { QuestStatusEvents } from "./QuestStatusEvents.ts";
import { QuestUpdateService } from "./QuestUpdateService.ts";
import { QuestUsageService } from "./QuestUsageService.ts";
import { ReleaseDraftService } from "./ReleaseDraftService.ts";
import { ReleaseGateService } from "./ReleaseGateService.ts";
import { WorkEventSources } from "./WorkEventSources.ts";

/**
 * Quest lifecycle state transitions (accept, assign, unassign, hold, unhold,
 * shelve, unshelve, draft, ready, complete, markLanded) extracted from
 * `QuestController` (#E230, #Q5468).
 *
 * Every mutating method takes the gate-loaded `quest` (`this.owned.get()`) so
 * `save()` preserves `db.version()` optimistic-locking 409 checks.
 */
export class QuestLifecycleService {
  protected readonly alepha = $inject(Alepha);
  protected readonly eventSources = $inject(WorkEventSources);
  protected readonly quests = $repository(quests);
  protected readonly epics = $repository(epics);
  protected readonly users = $repository(users);
  protected readonly defaults = $inject(DefaultReleaseService);
  protected readonly comments = $inject(CommentService);
  protected readonly signatures = $inject(BotSignatures);
  protected readonly landing = $inject(QuestLandingService);
  protected readonly jobStamp = $inject(QuestJobStamp);
  protected readonly mentions = $inject(MentionNotifier);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly epicWorkflow = $inject(EpicWorkflowService);
  protected readonly releaseGate = $inject(ReleaseGateService);
  protected readonly releaseDrafts = $inject(ReleaseDraftService);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly questEvents = $inject(QuestEventSources);
  protected readonly questMapper = $inject(QuestResourceMapper);
  protected readonly questService = $inject(QuestService);
  protected readonly shelving = $inject(QuestShelvingService);
  protected readonly drafts = $inject(QuestDraftService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly usage = $inject(QuestUsageService);
  protected readonly attachments = $inject(QuestAttachmentService);
  protected readonly updates = $inject(QuestUpdateService);
  protected readonly statusEvents = $inject(QuestStatusEvents);
  protected readonly entries = $inject(QuestHistoryEntries);

  /**
   * The transitions that record `quest.status_changed` (#Q5804). Each takes
   * the gate-loaded quest first and the acting member last. Mark landed is
   * not here: `QuestLandingService.land` records it, the Lander's own path
   * included.
   */
  protected static readonly TRACKED = [
    "unassignQuest",
    "shelveQuest",
    "unshelveQuest",
    "holdQuest",
    "unholdQuest",
    "draftQuest",
    "readyQuest",
    "acceptQuest",
    "assignQuest",
    "completeQuest",
    "requestReview",
    "approveQuest",
    "requestChanges",
  ] as const;

  constructor() {
    for (const name of QuestLifecycleService.TRACKED) {
      const transition = this[name].bind(this) as (
        ...args: unknown[]
      ) => Promise<QuestResource>;
      Object.defineProperty(this, name, {
        value: async (...args: unknown[]) => {
          const quest = args[0] as Quest;
          const user = args[args.length - 1] as UserAccountToken | undefined;
          // The gate-loaded project, for the methods that take one second.
          const project =
            args[1] && typeof args[1] === "object" && "slug" in args[1]
              ? (args[1] as Project)
              : undefined;
          let resource!: QuestResource;
          await this.statusEvents.track(
            quest,
            user?.id,
            async () => (resource = await transition(...args)),
            project,
          );
          return resource;
        },
      });
    }
  }

  /**
   * Hand a gate-loaded quest back to the backlog as "todo" (or stop while
   * keeping the assignee).
   */
  public async unassignQuest(
    quest: Quest,
    keepAssignee: boolean | undefined,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "unassign", [
      "in_progress",
      "on_hold",
      "todo",
      "draft",
    ]);
    const ref = formatReference("quest", quest.shortId);

    if (!quest.acceptedBy && !quest.acceptedAt) {
      throw new BadRequestError(
        `Cannot unassign quest ${ref}: nobody is assigned to it.`,
      );
    }

    const at = this.dt.nowISOString();
    if (keepAssignee) {
      if (!quest.acceptedAt) {
        throw new BadRequestError(
          `Cannot stop quest ${ref}: it is not started. Unassign it without keepAssignee to free it.`,
        );
      }
      quest.acceptedAt = undefined;
      quest.agentJobId = undefined;
      quest.agentName = undefined;
      quest.agentBot = undefined;
      quest.kanbanColumn = undefined;
      const running = quest.timerSessions?.[quest.timerSessions.length - 1];
      if (running && !running.stoppedAt) running.stoppedAt = at;
      quest.history.push(
        await this.entries.signed({ at, by: user.id, action: "stopped" }),
      );

      await this.quests.save(quest);
      await this.updates.logQuest("unassign", quest, user, {
        keepAssignee: true,
      });
      return this.questMapper.mapQuestToResource(quest, user);
    }

    quest.acceptedAt = undefined;
    quest.acceptedBy = undefined;
    quest.agentJobId = undefined;
    quest.agentName = undefined;
    quest.agentBot = undefined;
    quest.kanbanColumn = undefined;
    quest.reminderInterval = undefined;
    quest.reminderNextAt = undefined;
    quest.history.push(
      await this.entries.signed({ at, by: user.id, action: "unassigned" }),
    );

    await this.quests.save(quest);
    await this.updates.logQuest("unassign", quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Set a gate-loaded quest aside as out of scope.
   */
  public async shelveQuest(
    quest: Quest,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "shelve", [
      "draft",
      "todo",
      "in_progress",
      "on_hold",
      "shelved",
    ]);

    if (quest.shelvedAt) {
      await this.epicWorkflow.completeIfResolved(quest, user);
      return this.questMapper.mapQuestToResource(quest, user);
    }

    await this.shelving.release(quest, user);
    await this.shelving.shelve(quest, user);
    await this.epicWorkflow.completeIfResolved(quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Bring a gate-loaded shelved quest back into the backlog as "todo".
   */
  public async unshelveQuest(
    quest: Quest,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "unshelve", ["shelved"]);
    await this.epicWorkflow.assertQuestWorkable(quest, "unshelve");

    await this.shelving.unshelve(quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Place a gate-loaded quest on hold with a reason posted into Discussion.
   */
  public async holdQuest(
    quest: Quest,
    project: Project,
    body: { reason: string; agent?: boolean; until?: string },
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "hold", [
      "todo",
      "in_progress",
      "on_hold",
      "draft",
    ]);
    if (quest.draftAt) {
      this.drafts.assertNotDraft(
        quest,
        await this.epicWorkflow.epicOf(quest),
        "hold",
      );
    }

    if (quest.heldAt) {
      throw new BadRequestError(
        `Quest ${formatReference("quest", quest.shortId)} is already on hold. Lift the hold first, or add a comment to the discussion.`,
      );
    }

    const at = this.dt.nowISOString();
    if (
      body.until &&
      new Date(body.until).getTime() <= new Date(at).getTime()
    ) {
      throw new BadRequestError(
        `A hold's end date must be in the future: ${body.until} has already passed.`,
      );
    }
    quest.heldAt = at;
    quest.heldBy = user.id;
    quest.heldUntil = body.until;
    quest.history.push(
      await this.entries.signed({
        at,
        by: user.id,
        action: "held",
      }),
    );

    const comment = await this.database.transactional(async () => {
      await this.questEvents.held(quest, project, user.id);
      return await this.comments.add({
        type: PlanCommentSubjects.QUEST,
        projectId: quest.projectId,
        subjectId: quest.id,
        authorId: user.id,
        body: body.reason,
      });
    });

    await this.mentions.notify({
      subject: this.questMentionSubject(quest, project),
      authorId: user.id,
      commentId: comment.id,
      body: body.reason,
      agent: body.agent ? {} : undefined,
    });

    await this.updates.logQuest("hold", quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Lift a hold on a gate-loaded quest.
   */
  public async unholdQuest(
    quest: Quest,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "unhold", ["on_hold"]);
    await this.epicWorkflow.assertQuestWorkable(quest, "unhold");

    quest.heldAt = undefined;
    quest.heldBy = undefined;
    quest.heldUntil = undefined;
    quest.history.push(
      await this.entries.signed({
        at: this.dt.nowISOString(),
        by: user.id,
        action: "unheld",
      }),
    );

    await this.quests.save(quest);
    await this.updates.logQuest("unhold", quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Clear `landing` on a gate-loaded quest.
   */
  public async markQuestLanded(
    quest: Quest,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    await this.landing.markLanded({ quest }, user);
    await this.updates.logQuest("landed", quest, user);
    return this.questMapper.mapQuestToResource(
      await this.quests.getById(quest.id),
      user,
    );
  }

  /**
   * Mark a loose gate-loaded `todo` quest draft.
   */
  public async draftQuest(
    quest: Quest,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.drafts.assertLoose(
      quest,
      await this.epicWorkflow.epicOf(quest),
      "draft",
    );
    const status = this.questMapper.questStatus(quest);
    if (status === "draft")
      return this.questMapper.mapQuestToResource(quest, user);
    if (status !== "todo") {
      throw new BadRequestError(
        `Cannot mark quest ${formatReference("quest", quest.shortId)} draft: it is "${status}". Only a to-do quest nobody has taken can go back to draft.`,
      );
    }

    await this.drafts.draft(quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Mark a loose gate-loaded draft ready.
   */
  public async readyQuest(
    quest: Quest,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    const epic = await this.epicWorkflow.epicOf(quest);
    // Before the epic's refusal, which would send the reader to mark ready an
    // epic the same release holds back (#Q6382).
    if (quest.draftAt) {
      await this.releaseDrafts.assertQuestReadiable(quest, epic);
    }
    this.drafts.assertLoose(quest, epic, "ready");
    const status = this.questMapper.questStatus(quest);
    if (status !== "draft") {
      if (status === "todo" && !quest.draftAt) {
        return this.questMapper.mapQuestToResource(quest, user);
      }
      throw new BadRequestError(
        quest.draftAt
          ? `Cannot mark quest ${formatReference("quest", quest.shortId)} ready: it is "${status}". Unshelve it first, then mark it ready.`
          : `Cannot mark quest ${formatReference("quest", quest.shortId)} ready: it is "${status}", not a draft.`,
      );
    }

    await this.drafts.ready(quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Accept (start) a gate-loaded quest.
   *
   * `branch` is the branch the caller says it works on (#Q5971): a session
   * Lore did not start has no job to read it from. A job's own branch wins
   * over it. Only a Quest Flow name is taken: the Lander cherry-picks from
   * whatever is recorded, so the default branch or a typo must not be.
   */
  public async acceptQuest(
    quest: Quest,
    project: Project,
    user: UserAccountToken,
    branch?: string,
  ): Promise<QuestResource> {
    if (branch !== undefined && !parseQuestFlowBranch(branch)) {
      throw new BadRequestError(
        `Cannot accept quest ${formatReference("quest", quest.shortId)} on branch "${branch}": expected q/<quest number>, e/<epic number>, or b/ and 8 hexadecimal characters for a run of several quests.`,
      );
    }
    this.questMapper.assertTransition(quest, "accept", [
      "todo",
      "shelved",
      "draft",
    ]);

    if (quest.acceptedBy && quest.acceptedBy !== user.id) {
      throw new BadRequestError(
        await this.assignedElsewhereSentence(quest, quest.acceptedBy),
      );
    }

    const [epic, predecessor, gates] = await Promise.all([
      this.epicWorkflow.epicOf(quest),
      quest.dependsOn != null
        ? this.quests.findOne({ where: { id: { eq: quest.dependsOn } } })
        : undefined,
      quest.releaseId != null || quest.epicId != null
        ? this.releaseGate.startGates(quest.projectId)
        : undefined,
    ]);
    // First: what a draft release holds is a draft too, and naming the quest
    // or its epic would send the reader to a step the release refuses.
    const releaseId = quest.releaseId ?? epic?.releaseId;
    const draftRelease =
      releaseId != null ? gates?.drafts.get(releaseId) : undefined;
    if (draftRelease) {
      throw new BadRequestError(
        `Cannot accept quest ${formatReference("quest", quest.shortId)}: ${this.releaseDrafts.sentence(draftRelease)}.`,
      );
    }
    await this.epicWorkflow.assertQuestWorkable(quest, "accept", epic ?? null);
    this.drafts.assertNotDraft(quest, epic, "accept");

    if (quest.dependsOn != null) {
      if (predecessor && !predecessor.completedAt) {
        const predecessorEpic =
          predecessor.draftAt && predecessor.epicId != null
            ? await this.epics.findOne({
                where: { id: { eq: predecessor.epicId } },
              })
            : undefined;
        throw new BadRequestError(
          this.drafts.blockedBySentence(predecessor, predecessorEpic),
        );
      }
    }
    if (gates) this.releaseGate.assertStartable(quest, epic, gates.blocked);

    quest.acceptedAt = this.dt.nowISOString();
    quest.acceptedBy = user.id;
    const stamp = await this.jobStamp.callerAgent();
    quest.agentJobId = stamp.jobId;
    quest.agentName = stamp.agent;
    quest.agentBot = stamp.bot;
    if (stamp.jobId) {
      quest.workedByJobId = stamp.jobId;
      // Where its commits will be (#Q5815): the job's branch, or none when
      // the job's branch is never a landing source.
      quest.branch = isRecordableQuestBranch(stamp.branch)
        ? stamp.branch
        : undefined;
    } else if (branch !== undefined) {
      quest.branch = parseQuestFlowBranch(branch)?.branch;
    }
    if (quest.shelvedAt) {
      quest.shelvedAt = undefined;
      quest.shelvedBy = undefined;
      quest.history.push(
        await this.entries.signed({
          at: this.dt.nowISOString(),
          by: user.id,
          action: "unshelved",
        }),
      );
    }
    quest.kanbanColumn = project.kanbanColumns?.[0];
    quest.history.push(
      await this.entries.signed({
        at: this.dt.nowISOString(),
        by: user.id,
        action: "assigned",
      }),
    );

    await this.questEvents.assigned(quest, project, user.id);
    const [, cascade] = await Promise.all([
      this.updates.logQuest("accept", quest, user),
      this.epicWorkflow.startIfReady(quest, user, epic ?? null),
    ]);
    return this.questMapper.mapQuestToResource(
      await this.afterCascade(quest, cascade),
      user,
    );
  }

  /**
   * Assign a gate-loaded quest to a project member.
   */
  public async assignQuest(
    quest: Quest,
    project: Project,
    targetUserId: string,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "assign", [
      "todo",
      "shelved",
      "in_progress",
      "draft",
    ]);

    await this.epicWorkflow.assertQuestWorkable(quest, "assign");

    if (
      !(await this.security.holds(
        quest.projectId,
        targetUserId,
        "quest:update",
        project.organizationId ?? undefined,
      ))
    ) {
      throw new BadRequestError(
        "Cannot assign quest: that user is not a member of this project whose rank can work on quests (quest:update).",
      );
    }

    const previous = quest.acceptedBy;
    if (previous && previous !== user.id) {
      const caller = await this.jobStamp.callerAgent();
      if (caller.jobId) {
        throw new ForbiddenError(
          `Cannot assign quest ${formatReference("quest", quest.shortId)}: it is assigned to ${await this.assigneeLabel(previous)}, and an agent run never takes or moves a person's quest. Leave it to them.`,
        );
      }
    }
    if (previous === targetUserId && !quest.shelvedAt) {
      return this.questMapper.mapQuestToResource(quest, user);
    }

    const at = this.dt.nowISOString();
    const started = !!quest.acceptedAt;

    const running = quest.timerSessions?.[quest.timerSessions.length - 1];
    if (running && !running.stoppedAt) {
      running.stoppedAt = at;
    }

    quest.reminderInterval = undefined;
    quest.reminderNextAt = undefined;

    quest.acceptedBy = targetUserId;
    if (started) {
      const stamp = await this.jobStamp.callerAgent();
      quest.agentJobId = stamp.jobId;
      quest.agentName = stamp.agent;
      quest.agentBot = stamp.bot;
      if (stamp.jobId) quest.workedByJobId = stamp.jobId;
    } else {
      quest.agentJobId = undefined;
      quest.agentName = undefined;
      quest.agentBot = undefined;
    }
    if (quest.shelvedAt) {
      quest.shelvedAt = undefined;
      quest.shelvedBy = undefined;
      quest.shelvedWithEpic = undefined;
      quest.history.push(
        await this.entries.signed({ at, by: user.id, action: "unshelved" }),
      );
    }

    quest.history.push(
      await this.entries.signed({
        at,
        by: user.id,
        action: "assigned",
        targetUserId,
        ...(started ? {} : { started: false }),
      }),
    );

    await this.questEvents.assigned(quest, project, user.id);
    await this.updates.logQuest("assign", quest, user, {
      assigneeId: targetUserId,
    });
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Complete a gate-loaded in-progress quest.
   */
  public async completeQuest(
    quest: Quest,
    project: Project,
    body:
      | {
          message?: string;
          waive?: Array<{ objectiveId: number; reason: string }>;
          commits?: Array<{ sha: string; message?: string; repo?: string }>;
          usage?: QuestUsageInput[];
        }
      | undefined,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "complete", ["in_progress"]);
    if (body?.usage?.length) {
      await this.usage.refuseJobKey(user);
      for (const entry of body.usage) this.usage.valuesOf(entry);
    }

    const [epic, openDefault] = await Promise.all([
      this.epicWorkflow.epicOf(quest),
      quest.releaseId == null
        ? this.defaults.openDefault(quest.projectId)
        : undefined,
    ]);
    await this.epicWorkflow.assertQuestWorkable(
      quest,
      "complete",
      epic ?? null,
    );

    const now = this.dt.nowISOString();

    const objectives = quest.objectives;
    const waivedEvents: Quest["history"] = [];

    for (const waiver of body?.waive ?? []) {
      const target = objectives.find((o) => o.id === waiver.objectiveId);
      if (!target) {
        throw new BadRequestError(
          `Cannot waive objective ${waiver.objectiveId}: quest ${formatReference("quest", quest.shortId)} has no such objective.`,
        );
      }
      if (target.completed) {
        throw new BadRequestError(
          `Cannot waive objective ${waiver.objectiveId} ("${target.title}"): it is already completed. A waiver records work that was NOT done.`,
        );
      }
      const reason = waiver.reason.trim();
      if (!reason) {
        throw new BadRequestError(
          `Cannot waive objective ${waiver.objectiveId} ("${target.title}") without a reason.`,
        );
      }
      target.waivedReason = reason;
      target.waivedBy = user.id;
      target.waivedAt = now;
      waivedEvents.push(
        await this.entries.signed({
          at: now,
          by: user.id,
          action: "objective_waived",
          objectiveId: target.id,
        }),
      );
    }

    const blocking = objectives.filter(
      (obj) => !obj.completed && !obj.waivedReason,
    );
    if (blocking.length > 0) {
      const named = blocking
        .map((obj) => `${obj.id} ("${obj.title}")`)
        .join(", ");
      throw new BadRequestError(
        `Cannot complete quest: ${blocking.length} objective(s) are neither completed nor waived: ${named}. Tick what was done, and pass the rest in \`waive\` with a reason.`,
      );
    }

    quest.objectives = objectives;
    if (waivedEvents.length > 0) {
      quest.history = [...quest.history, ...waivedEvents];
    }
    if (body?.commits?.length) {
      quest.commits = this.updates.appendCommits(
        quest.commits,
        body.commits,
        user.id,
        now,
      );
    }

    await this.attachToDefaultRelease(
      quest,
      user.id,
      now,
      epic,
      Promise.resolve(openDefault),
    );

    const willLand = await this.landing.landsOnComplete(quest, epic, project);
    if (willLand && !quest.reviewedAt && this.requiresReview(quest, project)) {
      quest.reviewAt = now;
      quest.agentJobId = undefined;
      quest.agentName = undefined;
      quest.agentBot = undefined;
      quest.kanbanColumn = undefined;
      const msg = body?.message?.trim();
      if (msg) {
        quest.completionMessage = msg;
        quest.completionMessageUpdatedAt = now;
      }
      quest.history.push(
        await this.entries.signed({
          at: now,
          by: user.id,
          action: "review_requested",
        }),
      );
      await this.quests.save(quest);
      await this.updates.logQuest("review_requested", quest, user);
      return this.questMapper.mapQuestToResource(quest, user);
    }

    if (willLand) {
      quest.landingAt = now;
    }
    quest.reviewAt = undefined;
    quest.completedAt = now;
    quest.completedBy = user.id;
    quest.completedByBot = await this.signatures.current();
    quest.agentJobId = undefined;
    quest.agentName = undefined;
    quest.agentBot = undefined;
    quest.kanbanColumn = undefined;
    quest.reminderInterval = undefined;
    quest.reminderNextAt = undefined;
    const message = body?.message?.trim();
    const textChanged = !!message && message !== quest.completionMessage;
    if (message) {
      quest.completionMessage = message;
      quest.completionMessageUpdatedAt = now;
      quest.attachments = await this.attachments.withOwnEmbedded(
        quest.attachments,
        this.questService.mergeEmbeddedAttachments(
          [message],
          quest.attachments,
        ),
        user,
      );
    }

    await this.eventSources.completeQuest(quest, project);
    for (const entry of body?.usage ?? []) {
      await this.usage.add(quest, entry, user);
    }

    await Promise.all([
      textChanged
        ? this.bestEffort.run("completeQuest: link sync failed", () =>
            this.updates.syncQuestLinks(quest),
          )
        : undefined,
      this.updates.logQuest("complete", quest, user),
      this.bestEffort.run("completeQuest: workspace removal failed", () =>
        this.hostJobs.removeWorkspaces(quest.projectId, `q${quest.shortId}`),
      ),
      (async () => {
        await this.epicWorkflow.startIfReady(quest, user, epic ?? null);
        await this.epicWorkflow.completeIfResolved(
          quest,
          user,
          epic?.status === "ready" ? undefined : (epic ?? null),
          project,
        );
      })(),
    ]);

    if (willLand) {
      await this.landing.armQuestFlow(project.id);
    }

    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Tags that trigger `review` when the project's review policy is `"risk"`.
   */
  public static readonly RISK_TAGS = new Set([
    "migration",
    "security",
    "auth",
    "billing",
    "breaking",
    "compliance",
    "risk",
  ]);

  /**
   * Whether finishing `in_progress` should pause in `review` under the
   * project's review policy (#E241, #Q5712).
   */
  public requiresReview(
    quest: Pick<Quest, "tags">,
    project: Pick<Project, "reviewPolicy">,
  ): boolean {
    const policy = project.reviewPolicy ?? REVIEW_POLICY_DEFAULT;
    if (policy === "always") return true;
    if (policy === "risk") {
      return (quest.tags ?? []).some((tag) =>
        QuestLifecycleService.RISK_TAGS.has(tag.toLowerCase()),
      );
    }
    return false;
  }

  /**
   * Move an `in_progress` quest into optional `review` (#E241, #Q5712).
   */
  public async requestReview(
    quest: Quest,
    project: Project,
    body: { message?: string } | undefined,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "request review for", [
      "in_progress",
    ]);
    // Before the quest moves: a refused message must not leave it in review.
    const note = body?.message?.trim();
    if (note) {
      await this.comments.assertAllowed(note);
    }
    const now = this.dt.nowISOString();
    quest.reviewAt = now;
    quest.agentJobId = undefined;
    quest.agentName = undefined;
    quest.agentBot = undefined;
    quest.kanbanColumn = undefined;
    quest.history.push(
      await this.entries.signed({
        at: now,
        by: user.id,
        action: "review_requested",
      }),
    );
    await this.quests.save(quest);
    if (note) {
      await this.comments.add({
        type: PlanCommentSubjects.QUEST,
        projectId: project.id,
        subjectId: quest.id,
        authorId: user.id,
        body: note,
      });
    }
    await this.updates.logQuest("review_requested", quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Approve a quest in `review` (#E241, #Q5712): transitions `review -> landing`
   * (or `completed` when no branch/PR is open). Refused to agent job keys.
   */
  public async approveQuest(
    quest: Quest,
    project: Project,
    body: { message?: string } | undefined,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    const keys = this.alepha.inject(JobKeyService);
    const key =
      (await keys.scopeOf(user).catch(() => undefined)) ??
      (await keys.current().catch(() => undefined));
    if (key && !keys.isChatCall(key)) {
      throw new ForbiddenError(
        "An agent job cannot approve its own review: a project member approves it.",
      );
    }
    this.questMapper.assertTransition(quest, "approve", ["review"]);
    const now = this.dt.nowISOString();
    const epic = await this.epicWorkflow.epicOf(quest);
    const willLand = await this.landing.landsOnComplete(quest, epic, project);

    quest.reviewAt = undefined;
    quest.reviewedAt = now;
    quest.reviewedBy = user.id;
    quest.completedAt = now;
    quest.completedBy = user.id;
    if (willLand) {
      quest.landingAt = now;
    }
    quest.agentJobId = undefined;
    quest.agentName = undefined;
    quest.agentBot = undefined;
    quest.kanbanColumn = undefined;
    quest.reminderInterval = undefined;
    quest.reminderNextAt = undefined;
    const msg = body?.message?.trim();
    if (msg) {
      quest.completionMessage = msg;
      quest.completionMessageUpdatedAt = now;
    }
    quest.history.push(
      await this.entries.signed({ at: now, by: user.id, action: "approved" }),
    );

    await this.eventSources.completeQuest(quest, project);
    await Promise.all([
      this.updates.logQuest("approved", quest, user),
      (async () => {
        await this.epicWorkflow.startIfReady(quest, user, epic ?? null);
        await this.epicWorkflow.completeIfResolved(
          quest,
          user,
          epic?.status === "ready" ? undefined : (epic ?? null),
          project,
        );
      })(),
    ]);
    if (willLand) {
      await this.landing.armQuestFlow(project.id);
    }
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Request changes on a quest in `review` (#E241, #Q5712): clears `reviewAt`
   * so it returns cleanly to `in_progress`, and posts the feedback comment.
   */
  public async requestChanges(
    quest: Quest,
    project: Project,
    body: { reason: string },
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "request changes on", ["review"]);
    const reason = body.reason.trim();
    if (!reason) {
      throw new BadRequestError("A reason is required to request changes.");
    }
    await this.comments.assertAllowed(reason);
    const now = this.dt.nowISOString();
    quest.reviewAt = undefined;
    quest.history.push(
      await this.entries.signed({
        at: now,
        by: user.id,
        action: "changes_requested",
      }),
    );
    await this.quests.save(quest);
    await this.comments.add({
      type: PlanCommentSubjects.QUEST,
      projectId: project.id,
      subjectId: quest.id,
      authorId: user.id,
      body: reason,
    });
    await this.updates.logQuest("changes_requested", quest, user);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  protected questMentionSubject(quest: Quest, project: Project) {
    const slug = project.slug || `project-${project.id}`;
    return {
      projectId: quest.projectId,
      projectTitle: project.title,
      reference: formatReference("quest", quest.shortId),
      title: quest.title,
      href: `/${slug}/quests/${quest.shortId}`,
    };
  }

  protected async afterCascade(
    quest: Quest,
    cascade: ReleaseCascade | undefined,
  ): Promise<Quest> {
    if (!cascade || cascade.moved === 0) return quest;
    return await this.quests.getById(quest.id);
  }

  protected async assignedElsewhereSentence(
    quest: Pick<Quest, "shortId">,
    assigneeId: string,
  ): Promise<string> {
    return `Cannot accept quest ${formatReference("quest", quest.shortId)}: it is assigned to ${await this.assigneeLabel(assigneeId)}, and only its assignee starts it. To take it over, assign it to yourself first (quest_assign, or lore quest assign), then accept it.`;
  }

  protected async assigneeLabel(assigneeId: string): Promise<string> {
    const assignee = await this.users.findOne({
      where: { id: { eq: assigneeId } },
    });
    const name = assignee
      ? [assignee.firstName, assignee.lastName].filter(Boolean).join(" ") ||
        assignee.username ||
        assigneeId
      : assigneeId;
    const handle = assignee?.username ? ` (@${assignee.username})` : "";
    return `${name}${handle}`;
  }

  protected async attachToDefaultRelease(
    quest: Quest,
    userId: string,
    now: string,
    epic: Pick<Epic, "releaseId"> | undefined,
    openDefault: Promise<Release | undefined>,
  ): Promise<void> {
    if (quest.releaseId != null) return;
    if (epic?.releaseId != null) return;

    const fallback = await openDefault;
    if (!fallback) return;

    quest.releaseId = fallback.id;
    quest.history = [
      ...quest.history,
      await this.entries.signed({
        at: now,
        by: userId,
        action: "updated",
        changes: [
          {
            field: "release",
            to: fallback.tag ?? String(fallback.number),
          },
        ],
      }),
    ];
  }
}
