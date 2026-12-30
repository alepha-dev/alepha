import {
  BestEffort,
  ProjectSecurityService,
  ResourceLinkService,
  auditResource,
} from "@lore/core/api";
import { formatReference, type Project } from "@lore/core/schemas";
import { $inject, type Infer } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError, ForbiddenError } from "alepha/server";

import { epics } from "../entities/epics.ts";
import { feedback } from "../entities/feedback.ts";
import {
  normalizeQuestTags,
  type Quest,
  quests,
  REMINDER_INTERVAL_MS,
  type ReminderInterval,
} from "../entities/quests.ts";
import { releases } from "../entities/releases.ts";
import type { QuestChange } from "../schemas/questChangeSchema.ts";
import type { questCreateSchema } from "../schemas/questCreateSchema.ts";
import {
  exceedsObjectiveCap,
  objectiveCapMessage,
} from "../schemas/questObjectivesLimit.ts";
import type { QuestResource } from "../schemas/questResourceSchema.ts";
import { AreaService } from "./AreaService.ts";
import { EpicWorkflowService } from "./EpicWorkflowService.ts";
import { PlanAudits } from "./PlanAudits.ts";
import { QuestAttachmentService } from "./QuestAttachmentService.ts";
import { QuestChangeSummary } from "./QuestChangeSummary.ts";
import { QuestCommitTrail } from "./QuestCommitTrail.ts";
import { QuestDeletionService } from "./QuestDeletionService.ts";
import { QuestDraftService } from "./QuestDraftService.ts";
import { QuestEditAccess } from "./QuestEditAccess.ts";
import { QuestHistoryEntries } from "./QuestHistoryEntries.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";
import { QuestService } from "./QuestService.ts";
import { QuestStatusEvents } from "./QuestStatusEvents.ts";
import { ReleaseAttachmentService } from "./ReleaseAttachmentService.ts";
import { ReleaseDraftService } from "./ReleaseDraftService.ts";
import { WorkEventSources } from "./WorkEventSources.ts";

/**
 * Quest creation, field edits, edit-diffing, objectives, commit/PR trails,
 * deletion, timers, kanban column moves, and reminders extracted from
 * `QuestController` (#E230, #Q5468).
 */
export class QuestUpdateService {
  /**
   * What `updateQuest` still accepts once a quest is completed.
   */
  protected readonly editableAfterCompletion = new Set([
    "completionMessage",
    "releaseId",
    "feedbackId",
    "area",
    "tags",
  ]);

  protected readonly editAccess = $inject(QuestEditAccess);
  protected readonly eventSources = $inject(WorkEventSources);
  protected readonly quests = $repository(quests);
  protected readonly feedback = $repository(feedback);
  protected readonly epics = $repository(epics);
  protected readonly releases = $repository(releases);
  protected readonly ranks = $inject(RankService);
  protected readonly commitTrail = $inject(QuestCommitTrail);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly audits = $inject(PlanAudits);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly epicWorkflow = $inject(EpicWorkflowService);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly questMapper = $inject(QuestResourceMapper);
  protected readonly questService = $inject(QuestService);
  protected readonly entries = $inject(QuestHistoryEntries);
  protected readonly deletion = $inject(QuestDeletionService);
  protected readonly drafts = $inject(QuestDraftService);
  protected readonly areaService = $inject(AreaService);
  protected readonly releaseAttachment = $inject(ReleaseAttachmentService);
  protected readonly releaseDrafts = $inject(ReleaseDraftService);
  protected readonly statusEvents = $inject(QuestStatusEvents);
  protected readonly linkService = $inject(ResourceLinkService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly attachments = $inject(QuestAttachmentService);
  protected readonly changeSummary = $inject(QuestChangeSummary);

  /**
   * One project-layer audit row for something that happened to a quest.
   */
  public async logQuest(
    action: string,
    quest: Pick<Quest, "shortId" | "title" | "projectId">,
    user: UserAccountToken | undefined,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    await this.audits.quest.logSuccess(
      action,
      auditResource("quest", quest, user, metadata),
    );
  }

  /**
   * Re-sync a quest's outbound `[[...]]` links across both description and
   * completionMessage.
   */
  public async syncQuestLinks(
    quest: Quest,
    opts: { created?: boolean } = {},
  ): Promise<void> {
    await this.linkService.syncLinks(
      { kind: "quest", id: quest.id, projectId: quest.projectId },
      [quest.description, quest.completionMessage].filter(Boolean).join("\n\n"),
      opts,
    );
  }

  /**
   * Append commits to a quest's trail, deduped on the commit.
   */
  public appendCommits(
    existing: Quest["commits"],
    incoming: Array<{ sha: string; message?: string; repo?: string }>,
    userId: string,
    at: string,
  ): Quest["commits"] {
    return this.commitTrail.merge(existing, incoming, (commit) => ({
      sha: commit.sha,
      message: commit.message?.trim() || undefined,
      repo: commit.repo?.trim() || undefined,
      at,
      by: userId,
    })).trail;
  }

  /**
   * Record a commit on a gate-loaded quest.
   */
  public async addQuestCommit(
    quest: Quest,
    body: { sha: string; message?: string; repo?: string },
    user: UserAccountToken,
  ): Promise<QuestResource> {
    const updated = await this.quests.updateById(quest.id, {
      commits: this.appendCommits(
        quest.commits,
        [body],
        user.id,
        this.dt.nowISOString(),
      ),
    });
    await this.logQuest("commit", updated, user, { sha: body.sha });

    return this.questMapper.mapQuestToResource(updated, user);
  }

  /**
   * Create a new quest inside an already-gated project.
   */
  public async createQuest(
    body: Infer<typeof questCreateSchema>,
    project: Project,
    user: UserAccountToken,
    callbacks?: {
      attachEpic?: (epicId: number, questId: number) => Promise<void>;
      assignQuest?: (questId: number, userId: string) => Promise<QuestResource>;
    },
  ): Promise<QuestResource> {
    if (body.feedbackId != null) {
      await this.ranks.assert(project.organizationId!, "feedback:triage", user);
      const item = await this.feedback.findOne({
        where: {
          id: { eq: body.feedbackId },
          projectId: { eq: body.projectId },
        },
      });
      if (!item) {
        throw new BadRequestError("Feedback not found in this project");
      }
      if (item.status !== "accepted") {
        throw new BadRequestError(
          "Feedback must be accepted before quests can be linked",
        );
      }
    }

    if (body.dependsOn != null) {
      const predecessor = await this.quests.findOne({
        where: {
          id: { eq: body.dependsOn },
          projectId: { eq: body.projectId },
        },
      });
      if (!predecessor) {
        throw new BadRequestError("dependsOn quest not found in this project");
      }
    }

    const target =
      body.releaseId != null
        ? await this.releaseAttachment.resolveTarget(
            body.projectId,
            undefined,
            body.releaseId,
          )
        : undefined;
    const releaseId = target?.releaseId ?? undefined;

    // Validate draft compatibility before writing when filing into an epic
    // (#E178, #Q5474). Existence, project ownership, `epic:write`, and plan
    // editability are enforced by `EpicController.moveQuest` inside the
    // transaction below so every refusal rolls back cleanly.
    // Both checks are about a draft, so nothing is read without one.
    if (body.epicId != null && (body.draft || target?.draft)) {
      const epic = await this.epics.findOne({
        where: {
          id: { eq: body.epicId },
          projectId: { eq: body.projectId },
        },
      });
      if (epic) {
        this.drafts.assertDraftableInto(epic, body.draft);
        if (target?.draft) {
          this.releaseDrafts.assertCreatableIn(target.draft, epic);
        }
      }
    }

    const attachments = await this.attachments.ownUploads(
      this.questService.mergeEmbeddedAttachments(
        [body.description],
        body.attachments ?? [],
      ),
      user,
    );

    // Create, optionally attach to an epic, and optionally assign in one
    // transaction (#Q5474) so MCP (`quest_create`), CLI (`lore quest create`)
    // and direct API callers share the exact same atomic behavior and never
    // leave an orphaned quest behind on a failed attach or assign.
    return await this.database.transactional(async () => {
      const quest = await this.questService.createQuest({
        projectId: body.projectId,
        releaseId,
        title: body.title,
        description: body.description ?? "",
        area: body.area,
        priority: body.priority,
        size: body.size,
        estimateMinutes:
          body.estimateMinutes && body.estimateMinutes > 0
            ? body.estimateMinutes
            : undefined,
        dueAt: body.dueAt ?? undefined,
        objectives: body.objectives,
        attachments,
        tags: body.tags,
        dependsOn: body.dependsOn,
        feedbackId: body.feedbackId,
        // Born a draft in a draft release, asked or not (#Q6382).
        draft: body.draft || target?.draft !== undefined,
        createdBy: user.id,
        project,
      });

      await this.database.afterCommit(() =>
        this.bestEffort.run("createQuest: link sync failed", () =>
          this.syncQuestLinks(quest, { created: true }),
        ),
      );
      await this.logQuest("create", quest, user);

      if (body.epicId != null && callbacks?.attachEpic) {
        await callbacks.attachEpic(body.epicId, quest.id);
      }

      if (body.assigneeId != null && callbacks?.assignQuest) {
        return await callbacks.assignQuest(quest.id, body.assigneeId);
      }

      if (body.epicId != null) {
        const refreshed = await this.quests.getById(quest.id);
        return this.questMapper.mapQuestToResource(refreshed, user);
      }

      return this.questMapper.mapQuestToResource(quest, user);
    });
  }

  /**
   * Update a gate-loaded quest, its epic included (#Q6389).
   *
   * A change of epic comes with the other fields and is judged on where the
   * quest ends: the release given goes with the epic given. All of it is one
   * transaction, so a refusal of either writes nothing. The fields are saved
   * first, since that save is what the concurrency token guards, then the
   * epic moves through `EpicController`, which reads the quest again with its
   * new release. An epic alone, without a token, is only that move.
   */
  public async updateQuest(
    quest: Quest,
    project: Project,
    body: QuestUpdateInput & { epicId?: number | null },
    user: UserAccountToken,
    moves: {
      attachEpic: (epicId: number, questId: number) => Promise<void>;
      detachEpic: (epicId: number, questId: number) => Promise<void>;
    },
  ): Promise<QuestResource> {
    const { epicId, ...fields } = body;
    if (epicId === undefined) {
      const written = await this.updateFields(quest, project, fields, user);
      return this.answer(written.quest, written.changes, user);
    }

    const from = quest.epicId ?? null;
    const updated = await this.database.transactional(async () => {
      const written = Object.values(fields).some((it) => it !== undefined)
        ? await this.updateFields(quest, project, fields, user, epicId)
        : { quest, changes: [] };
      if (epicId === from) return written;
      if (epicId !== null) await moves.attachEpic(epicId, quest.id);
      else if (from !== null) await moves.detachEpic(from, quest.id);
      return {
        quest: await this.quests.getById(quest.id),
        changes: [...written.changes, await this.epicChange(from, epicId)],
      };
    });
    return this.answer(updated.quest, updated.changes, user);
  }

  /**
   * The quest as the update leaves it, with what the update changed
   * (#Q6591).
   */
  protected async answer(
    quest: Quest,
    changes: QuestChange[],
    user: UserAccountToken,
  ): Promise<QuestResource> {
    const resource = await this.questMapper.mapQuestToResource(quest, user);
    return { ...resource, metadata: { ...resource.metadata, changes } };
  }

  protected async epicChange(
    from: number | null,
    to: number | null,
  ): Promise<QuestChange> {
    const numbers = await this.epicNumbers([from, to]);
    return {
      field: "epic",
      from: from ? numbers.get(from) : undefined,
      to: to ? numbers.get(to) : undefined,
    };
  }

  /**
   * Write the fields of a gate-loaded quest, saving through `save()` on the
   * gate's row to preserve optimistic-locking (`db.version()`) 409 semantics.
   *
   * @param epicId the epic the quest is about to be in, `null` for none: what
   *   a release is judged with. Absent when its epic does not change.
   */
  protected async updateFields(
    quest: Quest,
    project: Project,
    body: QuestUpdateInput,
    user: UserAccountToken,
    epicId: number | null | undefined = quest.epicId,
  ): Promise<{ quest: Quest; changes: QuestChange[] }> {
    await this.editAccess.assert(quest, project, user);
    if (
      body.expectedVersion !== undefined &&
      body.expectedVersion !== quest.version
    ) {
      throw new ConflictError("Quest version changed; re-read before writing");
    }

    if (
      body.expectedUpdatedAt != null &&
      body.expectedUpdatedAt !== quest.updatedAt
    ) {
      const last = quest.history.at(-1);
      throw new ConflictError(
        `Quest ${formatReference("quest", quest.shortId)} changed since you read it: its updatedAt is ${quest.updatedAt}, you passed ${body.expectedUpdatedAt}${
          last ? ` (last change: ${last.action})` : ""
        }. Re-read the quest before writing.`,
      );
    }

    if (
      body.objectives &&
      exceedsObjectiveCap(body.objectives.length, quest.objectives.length)
    ) {
      throw new BadRequestError(objectiveCapMessage(body.objectives.length));
    }

    if (quest.completedAt) {
      const otherEdits = Object.entries(body).filter(
        ([key, value]) =>
          !this.editableAfterCompletion.has(key) &&
          key !== "expectedUpdatedAt" &&
          key !== "expectedVersion" &&
          value !== undefined,
      );
      if (otherEdits.length > 0) {
        throw new BadRequestError(
          `Only ${[...this.editableAfterCompletion].join(", ")} can be edited on a completed quest`,
        );
      }
    }

    let ensuredArea: Awaited<ReturnType<typeof this.areaService.ensureArea>>;
    if (body.area !== undefined) {
      ensuredArea = await this.areaService.ensureArea(
        quest.projectId,
        body.area,
      );
    }

    const patch: Record<string, unknown> = { ...body };
    delete patch.expectedUpdatedAt;
    delete patch.expectedVersion;
    if (body.area !== undefined) {
      patch.area = ensuredArea?.name ?? body.area.trim();
    }
    if (body.objectives !== undefined) {
      patch.objectives = this.questService.ensureObjectiveIds(body.objectives);
    }
    if (body.tags !== undefined) {
      patch.tags = normalizeQuestTags(body.tags);
    }
    if (body.dependsOn !== undefined) {
      if (body.dependsOn === null) {
        patch.dependsOn = null;
      } else {
        if (body.dependsOn === quest.id) {
          throw new BadRequestError("A quest cannot depend on itself");
        }
        const predecessor = await this.quests.findOne({
          where: {
            id: { eq: body.dependsOn },
            projectId: { eq: quest.projectId },
          },
        });
        if (!predecessor) {
          throw new BadRequestError(
            "dependsOn quest not found in this project",
          );
        }
        patch.dependsOn = body.dependsOn;
      }
    }
    if (body.feedbackId !== undefined) {
      if (body.feedbackId === null) {
        patch.feedbackId = null;
      } else {
        await this.ranks.assert(
          project.organizationId!,
          "feedback:triage",
          user,
        );
        const item = await this.feedback.findOne({
          where: {
            id: { eq: body.feedbackId },
            projectId: { eq: quest.projectId },
          },
        });
        if (!item) {
          throw new BadRequestError("Feedback not found in this project");
        }
        if (item.status !== "accepted") {
          throw new BadRequestError(
            "Feedback must be accepted before quests can be linked",
          );
        }
        patch.feedbackId = body.feedbackId;
        if (item.untrusted) {
          patch.untrusted = true;
          if (item.trustedAt && !quest.untrustedConfirmedAt) {
            patch.untrustedConfirmedAt = item.trustedAt;
            patch.untrustedConfirmedBy = item.trustedBy ?? undefined;
          }
        }
      }
    }
    // Into a draft release a to-do quest becomes a draft, as into a draft
    // epic; one that cannot be is refused (#Q6382).
    let draftedAt: string | undefined;
    if (body.releaseId !== undefined) {
      const target = await this.releaseAttachment.resolveTarget(
        quest.projectId,
        quest.releaseId,
        body.releaseId,
      );
      patch.releaseId = target.releaseId;
      const leaves = target.releaseId === null && quest.releaseId != null;
      const epic =
        target.draft || leaves
          ? await this.epicWorkflow.epicOf({ epicId: epicId ?? undefined })
          : undefined;
      // Out of its own release, it ships with its epic: that one counts too.
      const draftRelease = leaves
        ? await this.releaseDrafts.draftReleaseOf({}, epic)
        : target.draft;
      if (draftRelease) {
        this.releaseDrafts.assertQuestEnters(draftRelease, quest, epic);
        if (!quest.draftAt) {
          draftedAt = this.dt.nowISOString();
          patch.draftAt = draftedAt;
        }
      }
    }
    if (
      body.completionMessage !== undefined &&
      body.completionMessage !== quest.completionMessage
    ) {
      patch.completionMessageUpdatedAt = this.dt.nowISOString();
    }
    patch.attachments = await this.attachments.withOwnEmbedded(
      quest.attachments,
      this.questService.mergeEmbeddedAttachments(
        [body.description, body.completionMessage],
        (patch.attachments as string[] | undefined) ?? quest.attachments,
      ),
      user,
    );

    const changes = await this.diffQuest(quest, patch);
    if (!quest.completedAt || changes.length > 0) {
      patch.history = [
        ...quest.history,
        await this.entries.signed({
          at: this.dt.nowISOString(),
          by: user.id,
          action: "updated",
          changes,
        }),
        ...(draftedAt
          ? [
              await this.entries.signed({
                at: draftedAt,
                by: user.id,
                action: "drafted",
              }),
            ]
          : []),
      ];
    }

    const updated: Quest = { ...quest };
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) {
        (updated as Record<string, unknown>)[key] = value;
      }
    }
    await this.quests.save(updated);
    if (draftedAt) {
      await this.statusEvents.changed(
        updated,
        this.questMapper.questStatus(quest),
        this.questMapper.questStatus(updated),
        user.id,
        project,
      );
    }

    const textChanged =
      updated.description !== quest.description ||
      updated.completionMessage !== quest.completionMessage;
    await Promise.all([
      textChanged
        ? this.database.afterCommit(() =>
            this.bestEffort.run("updateQuestById: link sync failed", () =>
              this.syncQuestLinks(updated),
            ),
          )
        : undefined,
      this.logQuest("update", updated, user, {
        fields: changes.map((change) => change.field),
      }),
    ]);

    return {
      quest: updated,
      changes: this.changeSummary.of(quest, updated, changes),
    };
  }

  /**
   * Toggle one objective on a gate-loaded in-progress quest.
   */
  public async completeObjective(
    quest: Quest,
    objectiveId: number,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "tick an objective on", [
      "in_progress",
    ]);

    const objectives = quest.objectives;
    const target = objectives.find((o) => o.id === objectiveId);
    if (!target) {
      throw new BadRequestError("Objective not found");
    }
    target.completed = !target.completed;

    const history = target.completed
      ? [
          ...quest.history,
          await this.entries.signed({
            at: this.dt.nowISOString(),
            by: user.id,
            action: "objective_completed",
            objectiveId: target.id,
          }),
        ]
      : quest.history.filter(
          (h) =>
            !(
              h.action === "objective_completed" && h.objectiveId === target.id
            ),
        );

    const updated = await this.quests.updateById(quest.id, {
      objectives,
      history,
    });
    await this.logQuest("update", updated, user, {
      fields: ["objectives"],
      objectiveId: target.id,
      completed: target.completed,
    });

    return this.questMapper.mapQuestToResource(updated, user);
  }

  /**
   * Replace the objectives list on a gate-loaded quest.
   */
  public async updateQuestObjectives(
    quest: Quest,
    project: Project,
    objectives: Array<{ id?: number; title: string; completed: boolean }>,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "edit the objectives of", [
      "draft",
      "todo",
      "in_progress",
      "on_hold",
      "shelved",
    ]);

    if (
      quest.createdBy !== user.id &&
      !(await this.ranks.can(project.organizationId!, "quest:delete", user))
    ) {
      throw new ForbiddenError(
        "Only the quest creator, or somebody who may delete quests here, can edit objectives",
      );
    }

    const updated = await this.quests.updateById(quest.id, {
      objectives: this.questService.ensureObjectiveIds(objectives),
      history: [
        ...quest.history,
        await this.entries.signed({
          at: this.dt.nowISOString(),
          by: user.id,
          action: "updated",
          changes: [{ field: "objectives" }],
        }),
      ],
    });
    await this.logQuest("update", updated, user, {
      fields: ["objectives"],
      edited: true,
    });

    return this.questMapper.mapQuestToResource(updated, user);
  }

  /**
   * Delete a gate-loaded quest after author/permission and epic-freeze checks.
   */
  public async deleteQuest(
    quest: Quest,
    project: Project,
    user: UserAccountToken,
  ): Promise<void> {
    if (
      quest.createdBy !== user.id &&
      !(await this.ranks.can(project.organizationId!, "quest:delete", user))
    ) {
      throw new ForbiddenError(
        "Only the quest creator, or somebody who may delete quests here, can delete this quest",
      );
    }

    await this.epicWorkflow.assertQuestDeletable(quest);
    await this.deletion.delete(quest, user);
  }

  /**
   * Move an in-progress quest to another configured kanban sub-column.
   */
  public async setQuestKanbanColumn(
    quest: Quest,
    project: Project,
    kanbanColumn: string,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "move", ["in_progress"]);
    const columns = project.kanbanColumns ?? [];
    if (!columns.includes(kanbanColumn)) {
      throw new BadRequestError("Unknown kanban column for this project.");
    }
    const moved = quest.kanbanColumn !== kanbanColumn;
    quest.kanbanColumn = kanbanColumn;
    if (moved) {
      quest.history.push(
        await this.entries.signed({
          at: this.dt.nowISOString(),
          by: user.id,
          action: "moved",
          column: kanbanColumn,
        }),
      );
    }
    await this.quests.save(quest);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Configure or clear the periodic reminder for an assigned quest.
   */
  public async setQuestReminder(
    quest: Quest,
    project: Project,
    interval: ReminderInterval | null,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "set a reminder on", [
      "todo",
      "in_progress",
    ]);

    if (quest.acceptedBy !== user.id) {
      throw new ForbiddenError(
        "Only the quest's assignee can set its reminder",
      );
    }

    if (
      interval != null &&
      !this.security.capabilityOption(
        await this.security.capabilitiesOf(project.id),
        "plan",
        "reminder",
      )
    ) {
      throw new ForbiddenError("Quest Reminder is disabled for this project.");
    }

    if (interval == null) {
      quest.reminderInterval = undefined;
      quest.reminderNextAt = undefined;
    } else {
      quest.reminderInterval = interval;
      quest.reminderNextAt = new Date(
        this.dt.nowMillis() + REMINDER_INTERVAL_MS[interval],
      ).toISOString();
    }
    await this.quests.save(quest);
    return this.questMapper.mapQuestToResource(quest, user);
  }

  /**
   * Start the timer on a gate-loaded in-progress quest.
   */
  public async startTimer(
    quest: Quest,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "start a timer on", [
      "in_progress",
    ]);

    const sessions = quest.timerSessions || [];
    const lastSession = sessions[sessions.length - 1];
    if (lastSession && !lastSession.stoppedAt) {
      throw new BadRequestError("Timer is already running");
    }

    sessions.push({
      startedAt: this.dt.nowISOString(),
    });

    const updated = await this.quests.updateById(quest.id, {
      timerSessions: sessions,
    });

    return this.questMapper.mapQuestToResource(updated, user);
  }

  /**
   * Stop a running timer on a gate-loaded in-progress or held quest.
   */
  public async stopTimer(
    quest: Quest,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "stop a timer on", [
      "in_progress",
      "on_hold",
    ]);

    const sessions = quest.timerSessions || [];
    const lastSession = sessions[sessions.length - 1];
    if (!lastSession || lastSession.stoppedAt) {
      throw new BadRequestError("No timer is running");
    }

    lastSession.stoppedAt = this.dt.nowISOString();

    const updated = await this.quests.updateById(quest.id, {
      timerSessions: sessions,
    });

    return this.questMapper.mapQuestToResource(updated, user);
  }

  protected async diffQuest(
    before: Quest,
    patch: Partial<Quest>,
  ): Promise<Array<{ field: string; from?: string; to?: string }>> {
    const changes: Array<{ field: string; from?: string; to?: string }> = [];

    type Scalar = string | number | null | undefined;
    const scalar = (field: string, next: Scalar, prev: Scalar) => {
      if (next === undefined || next === prev) return;
      changes.push({
        field,
        from: prev == null ? undefined : String(prev),
        to: next == null ? undefined : String(next),
      });
    };

    scalar("priority", patch.priority, before.priority);
    scalar("area", patch.area, before.area);
    scalar("size", patch.size, before.size);
    scalar("dueAt", patch.dueAt, before.dueAt);

    if (patch.epicId !== undefined && patch.epicId !== before.epicId) {
      const numbers = await this.epicNumbers([patch.epicId, before.epicId]);
      changes.push({
        field: "epic",
        from: before.epicId ? numbers.get(before.epicId) : undefined,
        to: patch.epicId ? numbers.get(patch.epicId) : undefined,
      });
    }

    if (patch.releaseId !== undefined && patch.releaseId !== before.releaseId) {
      const tags = await this.releaseTags([patch.releaseId, before.releaseId]);
      changes.push({
        field: "release",
        from: before.releaseId ? tags.get(before.releaseId) : undefined,
        to: patch.releaseId ? tags.get(patch.releaseId) : undefined,
      });
    }

    if (patch.title !== undefined && patch.title !== before.title) {
      changes.push({ field: "title", from: before.title });
    }

    if (
      patch.description !== undefined &&
      patch.description !== before.description
    ) {
      changes.push({ field: "description" });
    }

    const list = (
      field: string,
      next: string[] | undefined,
      prev: string[],
      label: (value: string) => string = (value) => value,
    ) => {
      if (!next) return;
      const added = next.filter((value) => !prev.includes(value));
      const removed = prev.filter((value) => !next.includes(value));
      if (added.length) {
        changes.push({ field, to: added.map(label).join(", ") });
      }
      if (removed.length) {
        changes.push({ field, from: removed.map(label).join(", ") });
      }
    };

    list("tags", patch.tags, before.tags ?? []);

    if (patch.attachments) {
      const names = await this.attachments.attachmentNames([
        ...patch.attachments,
        ...before.attachments,
      ]);
      list(
        "attachments",
        patch.attachments,
        before.attachments,
        (id) => names.get(id) ?? id,
      );
    }

    return changes;
  }

  protected async epicNumbers(
    ids: Array<number | undefined | null>,
  ): Promise<Map<number, string>> {
    const unique = [...new Set(ids.filter((id): id is number => !!id))];
    if (unique.length === 0) return new Map();
    const rows = await this.epics
      .findMany({ where: { id: { inArray: unique } } })
      .catch(() => []);
    return new Map(
      rows.map((row) => [row.id, formatReference("epic", row.number)]),
    );
  }

  protected async releaseTags(
    ids: Array<number | undefined | null>,
  ): Promise<Map<number, string>> {
    const unique = [...new Set(ids.filter((id): id is number => !!id))];
    if (unique.length === 0) return new Map();
    const rows = await this.releases
      .findMany({ where: { id: { inArray: unique } } })
      .catch(() => []);
    return new Map(rows.map((row) => [row.id, row.tag ?? String(row.number)]));
  }
}

/**
 * The fields `updateQuest` writes on the quest itself, and its two
 * concurrency tokens.
 */
export interface QuestUpdateInput {
  title?: string;
  description?: string;
  area?: string;
  priority?: Quest["priority"];
  size?: Quest["size"];
  objectives?: Array<{
    id?: number;
    title: string;
    completed: boolean;
    waivedReason?: string;
    waivedBy?: string;
    waivedAt?: string;
  }>;
  attachments?: string[];
  completionMessage?: string;
  tags?: string[];
  dependsOn?: number | null;
  releaseId?: number | null;
  feedbackId?: number | null;
  estimateMinutes?: number | null;
  dueAt?: string | null;
  expectedUpdatedAt?: string;
  expectedVersion?: number;
}
