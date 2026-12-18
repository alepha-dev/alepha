import {
  BestEffort,
  CommentService,
  HostJobs,
  MAX_REF_NUMBERS,
  MentionNotifier,
  $ownsProject,
  ProjectSecurityService,
  ResourceLinkService,
  auditResource,
  parseRefNumbers,
} from "@lore/core/api";
import {
  formatReference,
  prioritySchema,
  type Project,
} from "@lore/core/schemas";
import { $inject, AlephaError, createPagination, z } from "alepha";
import { FileService } from "alepha/api/files";
import { RankService } from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DatabaseProvider,
  db,
  pageQuerySchema,
  sql,
} from "alepha/orm";
import {
  OwnedResourceProvider,
  $secure,
  type UserAccountToken,
} from "alepha/security";
import {
  $action,
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  okSchema,
} from "alepha/server";

import { type Epic, epics } from "../entities/epics.ts";
import { feedback } from "../entities/feedback.ts";
import {
  normalizeQuestTags,
  type Quest,
  quests,
  REMINDER_INTERVAL_MS,
  REMINDER_INTERVAL_VALUES,
} from "../entities/quests.ts";
import { type Release, releases } from "../entities/releases.ts";
import {
  appendPullRequests,
  pullRequestInputSchema,
} from "../schemas/pullRequestSchema.ts";
import { questCommitSchema } from "../schemas/questCommitSchema.ts";
import { questCreateSchema } from "../schemas/questCreateSchema.ts";
import { QUEST_EPIC_NONE } from "../schemas/questEpicFilter.ts";
import {
  exceedsObjectiveCap,
  objectiveCapMessage,
} from "../schemas/questObjectivesLimit.ts";
import {
  QUEST_PRESET_KEYS,
  questFilterExtrasShape,
  type QuestPresetKey,
  type QuestPresetQuery,
  type QuestPresets,
  questPresetQuery,
  questPresetsSchema,
} from "../schemas/questPresets.ts";
import { QUEST_RELEASE_NONE } from "../schemas/questReleaseFilter.ts";
import {
  type QuestResource,
  type QuestStatus,
  questResourceSchema,
  questStatusSchema,
} from "../schemas/questResourceSchema.ts";
import { QUEST_STATUSES_WITH_DRAFTS } from "../schemas/questStatusesWithDrafts.ts";
import { questUsageInputSchema } from "../schemas/questUsageInputSchema.ts";
import type { ReleaseCascade } from "../schemas/releaseCascadeSchema.ts";
import { AreaService } from "../services/AreaService.ts";
import { DefaultReleaseService } from "../services/DefaultReleaseService.ts";
import { EpicWorkflowService } from "../services/EpicWorkflowService.ts";
import { OpenQuestScope } from "../services/OpenQuestScope.ts";
import { PlanAudits } from "../services/PlanAudits.ts";
import { PlanCommentSubjects } from "../services/PlanCommentSubjects.ts";
import { PlanLiveQuests } from "../services/PlanLiveQuests.ts";
import { QuestCommitTrail } from "../services/QuestCommitTrail.ts";
import { QuestDeletionService } from "../services/QuestDeletionService.ts";
import { QuestDraftService } from "../services/QuestDraftService.ts";
import { QuestEditAccess } from "../services/QuestEditAccess.ts";
import { QuestEventSources } from "../services/QuestEventSources.ts";
import { QuestJobStamp } from "../services/QuestJobStamp.ts";
import { QuestLandingService } from "../services/QuestLandingService.ts";
import { QuestResourceMapper } from "../services/QuestResourceMapper.ts";
import { QuestService } from "../services/QuestService.ts";
import { QuestShelvingService } from "../services/QuestShelvingService.ts";
import { QuestUsageService } from "../services/QuestUsageService.ts";
import { ReleaseAttachmentService } from "../services/ReleaseAttachmentService.ts";
import { WorkBuckets } from "../services/WorkBuckets.ts";
import { WorkEventSources } from "../services/WorkEventSources.ts";
import { EpicController } from "./EpicController.ts";

/**
 * What `questListWhere` reads of the quest list's query.
 */
interface QuestListQuery {
  search?: string;
  status?: string;
  statusOp?: "is" | "not";
  releaseId?: string;
  epic?: number;
  epicId?: string;
  area?: string;
  tag?: string;
  tagOp?: "any" | "all" | "none";
  sort?: string;
  assignee?: string;
  priority?: string;
  staleDays?: number;
  completedDays?: number;
}

export class QuestController {
  /**
   * A user id, as the assignee filter takes one (#Q4820).
   */
  protected static readonly UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  protected readonly editAccess = $inject(QuestEditAccess);

  protected readonly eventSources = $inject(WorkEventSources);
  /**
   * What `updateQuestById` still accepts once a quest is completed.
   *
   * ⚠️ **The rule is "not the body", not "almost nothing".** On a completed
   * quest the quest BODY - title, description, objectives - is frozen as an
   * audit record of what was closed, and `addAttachment` already carries that
   * sentence: the body stays frozen, "which is what the audit record is
   * actually protecting". Everything here is metadata about the record rather
   * than the record, so freezing it makes the history less accurate, not more:
   *
   * - `completionMessage`, because project memory is curatable.
   * - `releaseId`, because which release a finished quest ships in is planning
   *   metadata decided after completion at least as often as before it. A
   *   release HOLDS quests by assignment, so the assignment has to stay
   *   editable until the release is published - and the published-release
   *   refusal in `ReleaseAttachmentService` is what enforces that end.
   * - `feedbackId`, because which reported issue the work turned out to resolve
   *   is usually only established afterwards. There is no other writer:
   *   `createQuest`, this path and `feedback_accept` (which spawns a NEW quest)
   *   are the only three, and the feedback side has no "link an existing quest"
   *   endpoint at all. Added for #1752, found while trying to link 22 completed
   *   quests to the feedback they resolved.
   * - `area`, because it is already mutable on a completed quest through
   *   another door: `AreaService.rename` issues an `updateMany` with no
   *   `completedAt` filter, so the areas settings page rewrites completed
   *   quests wholesale. A field a bulk rename can change but a single-quest
   *   correction cannot is an inconsistency, not a guarantee.
   * - `tags`, on the same axis argument as `area` and with no side door at all:
   *   both are what reports and insights group by, retro-classification is
   *   normal, and a new tag in a project's vocabulary was unusable on exactly
   *   the history that motivated it.
   *
   * Deliberately NOT here: `priority` (what was prioritised at the time),
   * `size` / `estimateMinutes` / `dueAt` (the PLANNED values - actuals live in
   * the timer, and editing a plan after seeing the outcome erases the only
   * thing they are good for), `dependsOn` (it draws the recorded questline and
   * its live effect is dead post-completion either way) and `attachments`,
   * which has its own door: `addAttachment` allows `completed` on purpose,
   * because evidence arrives at the end.
   *
   * ⚠️ This gate runs BEFORE the field-specific guards below it, not instead of
   * them. Widening it widens what reaches `ensureArea`, the owner-only check on
   * `feedbackId` and the "feedback must exist in this project and be accepted"
   * check - all of which still run on the completed path.
   *
   * ⚠️ Three prose surfaces restate this list and go stale silently:
   * `QuestTools.quest_update`'s description, and the `feedback_shortId` and
   * `completionMessage` field descriptions in `questSchemas.ts`.
   */
  protected readonly editableAfterCompletion = new Set([
    "completionMessage",
    "releaseId",
    "feedbackId",
    "area",
    "tags",
  ]);

  /**
   * How many numbers one `listQuestRefs` call reads. A document naming more
   * quests than this is not one anybody writes by hand; the cap keeps a
   * crafted query from turning into dozens of D1 statements.
   */
  static readonly MAX_REF_IDS = MAX_REF_NUMBERS;

  /**
   * How many quests `listQuestRefs` answers without `shortIds`: the `[[`
   * picker's page of the most recently updated.
   */
  static readonly PICKER_REF_COUNT = 100;

  protected readonly log = $logger();
  protected readonly quests = $repository(quests);
  protected readonly feedback = $repository(feedback);
  /**
   * Read-only here, and only so a history line can name the epic or release a
   * quest moved to by its `number` / `tag` rather than by a row id nobody
   * recognises. Every MUTATION of either lives on its own controller, and
   * attaching to a release still goes through `ReleaseAttachmentService`
   * because a published release has to refuse it.
   */
  protected readonly epics = $repository(epics);
  /**
   * Read only to name a quest's assignee in `acceptQuest`'s refusal.
   */
  protected readonly users = $repository(users);
  protected readonly releases = $repository(releases);
  /**
   * Where a finished quest goes when nobody said where (#E48). Read-only from
   * here, and best effort: see `attachToDefaultRelease`.
   */
  protected readonly defaults = $inject(DefaultReleaseService);
  /**
   * Write-only here, and for one act: `holdQuest` posts its reason into the
   * Discussion instead of into a `heldReason` column, so that `@mentions`
   * reach people through the notifier the thread already uses.
   *
   * Deliberately NOT `$inject(QuestCommentController)`. That controller's
   * create action reads its own gate's `owned` resource and stamps an audit
   * row of type `comment`; a hold is one act with one audit row
   * (`logQuest("hold", …)`), and reaching through another controller to get
   * a row inserted would couple the two for the sake of eight lines.
   */
  protected readonly comments = $inject(CommentService);
  protected readonly ranks = $inject(RankService);
  protected readonly epicController = $inject(EpicController);
  protected readonly liveQuests = $inject(PlanLiveQuests);
  protected readonly landing = $inject(QuestLandingService);
  protected readonly jobStamp = $inject(QuestJobStamp);
  protected readonly commitTrail = $inject(QuestCommitTrail);
  protected readonly mentions = $inject(MentionNotifier);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly audits = $inject(PlanAudits);
  protected readonly owned = $inject(OwnedResourceProvider);
  /**
   * Kept for {@link isMemberById} alone - the assignee check in
   * `assignQuest` and the member filter of `getQuests` (#Q4820), which ask
   * about somebody other than the caller and so are not gates. Every gate on
   * this class is `$ownsProject`.
   */
  protected readonly security = $inject(ProjectSecurityService);
  /**
   * The epic phase gate (epic #31): a quest can be worked only while its
   * epic is `ready` or `in_progress`, and deleted only while it is `draft`
   * or `ready`. Every refusal and its wording is written on the service,
   * once; the handlers below only say which verb they are. The service also
   * performs the epic's two automatic moves (#Q2223), which the accept,
   * assign, complete and shelve handlers trigger after their own write.
   */
  protected readonly epicWorkflow = $inject(EpicWorkflowService);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly questEvents = $inject(QuestEventSources);
  protected readonly openQuests = $inject(OpenQuestScope);
  protected readonly fileService = $inject(FileService);
  protected readonly questMapper = $inject(QuestResourceMapper);
  protected readonly questService = $inject(QuestService);
  protected readonly deletion = $inject(QuestDeletionService);
  protected readonly shelving = $inject(QuestShelvingService);
  protected readonly drafts = $inject(QuestDraftService);
  protected readonly areaService = $inject(AreaService);
  protected readonly releaseAttachment = $inject(ReleaseAttachmentService);
  protected readonly linkService = $inject(ResourceLinkService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly usage = $inject(QuestUsageService);

  /**
   * The bucket, declared on `WorkBuckets` so that this controller holds no boot
   * primitive and stays pure (#Q3404): a `$storage` is looked up by name on
   * every upload, so it must exist at boot.
   */
  protected readonly buckets = $inject(WorkBuckets);

  public get attachments() {
    return this.buckets.questAttachments;
  }

  /**
   * The four gates this controller needs.
   *
   * Declared above the actions on purpose: `use: [this.ownsQuest()]` is a
   * field initializer reading another field, so a gate declared below its
   * first use is `undefined` at construction time.
   *
   * ## ⚠️ The gate is the READ HALF of every check-then-write here
   *
   * Every status change reads the quest through the gate, decides in JS, and
   * `save()`s that same row. `quests` carries `db.version()`, so a write
   * landing in between makes the `save()` answer 409 instead of reverting it.
   * Keep the write on the gate's row: a fresh read in the handler would
   * compare against the wrong version.
   */
  protected ownsProject = (requires: string | string[]) =>
    $ownsProject({ requires, param: "projectId" });

  protected ownsProjectFromBody = (requires: string | string[]) =>
    $ownsProject({ requires, param: "projectId", from: "body" });

  protected ownsProjectFromQuery = (requires: string | string[]) =>
    $ownsProject({ requires, param: "projectId", from: "query" });

  /**
   * Member gate on the project the quest named by `params.id` belongs to.
   *
   * The quest lands on `this.owned.get<Quest>()` and its project on
   * `this.owned.authority<Project>()`, which is what lets
   * {@link getQuestForTransition} keep only the status check.
   */
  protected ownsQuest = (requires: string | string[]) =>
    $ownsProject({ requires, repository: () => this.quests, param: "id" });

  /**
   * The same three gates, plus the Plan capability.
   *
   * ⚠️ **Writes only.** Every read on this class keeps the plain gate, because
   * disabling a capability HIDES and never deletes: a project that turns Work
   * back on has to find every quest exactly where it left them, and an
   * endpoint that refuses to read them would make that impossible to verify.
   */
  protected ownsProjectForWork = (requires: string | string[]) =>
    $ownsProject({ requires, param: "projectId", capability: "plan" });

  protected ownsProjectFromBodyForWork = (requires: string | string[]) =>
    $ownsProject({
      requires,
      param: "projectId",
      from: "body",
      capability: "plan",
    });

  protected ownsQuestForWork = (requires: string | string[]) =>
    $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
      capability: "plan",
    });

  /**
   * Enrich a quest entity with computed metadata.
   */
  mapQuestToResource(quest: Quest): QuestResource {
    return this.questMapper.mapQuestToResource(quest);
  }

  /**
   * One project-layer audit row for something that happened to a quest.
   *
   * Every quest mutation in this file goes through here rather than calling
   * `this.audits.quest` directly, because four of the five fields are the same
   * every time and the one that is not - the scope - is the one a hand-written
   * call site silently omits. A row without it is written, accepted, and never
   * appears on the Activity page.
   *
   * `resourceId` is the **shortId**, not the row id: it is what
   * `/:projectSlug/quests/:shortId` takes, so the feed can build a link out of
   * the row alone.
   *
   * Awaited inline, after the mutation it records. Best effort: a failing
   * audit insert is logged by `LoreAuditService.record` and never fails the
   * mutation, which has already landed and cannot be rolled back on D1.
   */
  protected async logQuest(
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
   * The lifecycle precondition for a state-changing endpoint, and nothing
   * else.
   *
   * These handlers used to fold the precondition into the `getOne`
   * where-clause (`acceptedAt: { isNotNull: true }`, …). A quest in the
   * wrong state then matched no row and came back as the ORM's
   * `DbEntityNotFoundError` — "Entity from 'quests' was not found" — which
   * says nothing about what to do next. MCP agents hit this constantly:
   * `quest_complete` on a quest still in "todo" reported the quest as
   * missing when the real answer was "accept it first". Reading the row and
   * checking the status separately keeps 404 honest and turns a precondition
   * failure into a 400 naming both the current status and the required one.
   *
   * It used to load the quest and assert membership too, in that order, so
   * that a non-member learned nothing about the quest beyond its existence.
   * **That ordering is now structural**: `this.ownsQuest()` is middleware, so
   * it runs to completion before any handler that reaches this. It also
   * leaves the rows behind, which is why nothing is queried here.
   */
  protected getQuestForTransition(
    action: string,
    allowed: QuestStatus[],
  ): { quest: Quest; project: Project } {
    const quest = this.owned.get<Quest>();
    const project = this.owned.authority<Project>();

    const status = this.questMapper.questStatus(quest);
    if (!allowed.includes(status)) {
      // A hold gets its own sentence because the generic one is unhelpful
      // exactly where it is read most: `expected "in_progress"` does not tell
      // an agent that the quest IS accepted underneath and that one call
      // fixes it. Naming the fix here rather than in accept / complete /
      // shelve keeps it true for every verb added later.
      if (status === "on_hold") {
        throw new BadRequestError(
          `Cannot ${action} quest ${formatReference("quest", quest.shortId)}: it is on hold. Lift the hold first, then ${action} it.`,
        );
      }
      // A draft gets its own sentence for the same reason (#E178): it says
      // what makes the quest workable, rather than which status was wanted.
      // A quest in an epic is a draft because its epic is, and only the
      // epic's status releases it: the sentence says so from `epicId` alone,
      // without reading the epic for its number.
      if (status === "draft") {
        const ref = formatReference("quest", quest.shortId);
        throw new BadRequestError(
          quest.epicId != null
            ? `Cannot ${action} quest ${ref}: it is a draft, because its epic is not marked ready yet. Its quests become ready together when the epic is marked ready (epic_set_status, or lore epic set status).`
            : `Cannot ${action} quest ${ref}: it is a draft, not ready to be taken. Mark it ready first, then ${action} it.`,
        );
      }
      const expected = allowed.map((s) => `"${s}"`).join(" or ");
      throw new BadRequestError(
        `Cannot ${action} quest ${formatReference("quest", quest.shortId)}: it is "${status}", expected ${expected}.`,
      );
    }

    return { quest, project };
  }

  /**
   * A comma-separated query param, as a list of trimmed, non-empty values.
   *
   * ⚠️ Never throws and never rejects. A hand-edited link, a stale bookmark
   * or a value from a future version of the page must land on the unfiltered
   * list rather than on an error page or an empty table with no visible
   * cause. Everything unusable is dropped, so the worst outcome is a filter
   * that does nothing.
   */
  protected parseList(value: string | undefined): string[] {
    if (!value) return [];
    return value
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  }

  /**
   * The same, restricted to values the status filter understands. An
   * unknown status is dropped rather than rejected, and duplicates are
   * collapsed so `?status=todo,todo` is one condition.
   */
  protected parseStatusList(value: string | undefined): QuestStatus[] {
    const known = new Set<string>(z.schema.enumOptions(questStatusSchema));
    return [...new Set(this.parseList(value))].filter(
      (entry): entry is QuestStatus => known.has(entry),
    );
  }

  /**
   * The same, for a list of numeric ids. A non-numeric entry is dropped,
   * which is what keeps `?releaseId=abc` a no-op instead of a 400.
   */
  protected parseIdList(value: string | undefined): number[] {
    return [
      ...new Set(
        this.parseList(value)
          .map((entry) => Number(entry))
          .filter((entry) => Number.isInteger(entry)),
      ),
    ];
  }

  /**
   * The release filter, which is ids plus one sentinel.
   *
   * `QUEST_RELEASE_NONE` selects the quests attached to no release at all -
   * the question a release planner asks most often and the one every option
   * being a release could not answer. It rides in the same multi-value
   * parameter as the ids rather than in one of its own, because the filter's
   * selections OR together and two parameters would AND: "no release, or
   * 0.29.0" has to be expressible.
   *
   * `parseIdList` drops it on its own, since it is not an integer, which is
   * exactly why it is safe to put there.
   */
  protected parseReleaseFilter(value: string | undefined): {
    ids: number[];
    unattached: boolean;
  } {
    return {
      ids: this.parseIdList(value),
      unattached: this.parseList(value).includes(QUEST_RELEASE_NONE),
    };
  }

  /**
   * The epic filter: ids plus the `QUEST_EPIC_NONE` sentinel, read the way
   * {@link parseReleaseFilter} reads its own.
   */
  protected parseEpicFilter(value: string | undefined): {
    ids: number[];
    loose: boolean;
  } {
    return {
      ids: this.parseIdList(value),
      loose: this.parseList(value).includes(QUEST_EPIC_NONE),
    };
  }

  /**
   * What one status means as a set of column conditions.
   *
   * Extracted because a status is not a column: each is a combination of
   * four nullable timestamps, so a multi-status filter has to OR whole
   * condition objects rather than values, and the single-status branch and
   * the OR branch must not be allowed to drift apart.
   *
   * ⚠️ **`on_hold` is EXCLUSIVE with `todo` and `in_progress`, and it has to be.**
   * A held quest still has its `acceptedAt` (or its absence) underneath, so
   * without the `heldAt: isNull` conjunct below, filtering "To do" would
   * return rows the table renders with an **On hold** badge, a filter
   * disagreeing with the label on its own results. This mirrors the
   * precedence in `QuestResourceMapper.questStatus`: whatever that returns
   * for a row is the one bucket the filter puts it in.
   */
  protected statusConditions(status: QuestStatus): Record<string, any> {
    switch (status) {
      case "draft":
        // ⚠️ Its own case, never the `default` below: that one answers the
        // shelved quests, so `?status=draft` would list the shelf (#E178).
        return {
          draftAt: { isNotNull: true },
          acceptedAt: { isNull: true },
          completedAt: { isNull: true },
          shelvedAt: { isNull: true },
          heldAt: { isNull: true },
        };
      case "todo":
        // `draftAt IS NULL`, so To do never returns a row the table shows
        // with a Draft chip, for the reason `on_hold` gives above.
        return {
          acceptedAt: { isNull: true },
          completedAt: { isNull: true },
          shelvedAt: { isNull: true },
          heldAt: { isNull: true },
          draftAt: { isNull: true },
        };
      case "in_progress":
        return {
          acceptedAt: { isNotNull: true },
          completedAt: { isNull: true },
          heldAt: { isNull: true },
        };
      case "on_hold":
        // `completedAt IS NULL` restates the precedence rather than trusting
        // it: `completeQuest` refuses a held quest, so the pair cannot arise
        // legitimately, and a row that carries both reads as completed
        // everywhere else.
        //
        // `draftAt IS NULL` keeps a held draft out (#E178): a held quest of a
        // `draft` epic carries `draftAt` under its hold and reads On hold,
        // but it is not ready work, so it stays off the On hold filter as it
        // stays off the default list. The epic filter and the epic page
        // still show it.
        return {
          heldAt: { isNotNull: true },
          completedAt: { isNull: true },
          draftAt: { isNull: true },
        };
      case "landing":
        // Completed, its pull request still open (#Q5099).
        return {
          completedAt: { isNotNull: true },
          landingAt: { isNotNull: true },
        };
      case "completed":
        return {
          completedAt: { isNotNull: true },
          landingAt: { isNull: true },
        };
      case "shelved":
        return { shelvedAt: { isNotNull: true } };
      default:
        throw new AlephaError(
          `Unknown quest status: ${status satisfies never}`,
        );
    }
  }

  /**
   * What an edit actually changed, as display-ready lines for the feed.
   *
   * Every mutation used to write one `updated` row, so uploading an
   * attachment and renaming a quest produced the same "updated the quest"
   * and two unrelated edits looked identical (feedback #2004).
   *
   * ⚠️ Only fields with something worth SAYING. A `patch` carries
   * bookkeeping too (`attachments` is rewritten on every save to fold in
   * embedded images, `completionMessageUpdatedAt` is a stamp), and a diff
   * that reported those would trade one useless line for several.
   *
   * Attachment ids are resolved to filenames here, on the server, because
   * this is the only place a REMOVED file's name still exists: by the time
   * the feed renders, it is gone from the quest.
   */
  protected async diffQuest(
    before: Quest,
    patch: Partial<Quest>,
  ): Promise<Array<{ field: string; from?: string; to?: string }>> {
    const changes: Array<{ field: string; from?: string; to?: string }> = [];

    // Narrowed rather than `unknown`: every caller passes a scalar column,
    // and a wider type would let an object through to `String()` and print
    // "[object Object]" into somebody's activity feed.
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
    // Epic and release are named rather than numbered: an id says nothing to
    // a reader, and both are cheap to resolve on a field that rarely moves.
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
      // The old title, not the new one: the new one is the heading above
      // the feed, so printing it again says nothing.
      changes.push({ field: "title", from: before.title });
    }

    if (
      patch.description !== undefined &&
      patch.description !== before.description
    ) {
      // No values. A markdown diff in a one-line feed entry is unreadable,
      // and "edited the description" is the honest whole of it.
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
      const names = await this.attachmentNames([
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

  /**
   * Per-project epic numbers for a set of epic ids, for the history lines.
   */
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

  /**
   * Release tags for a set of release ids, for the history lines.
   */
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

  /**
   * Filenames for a set of file ids, for the history lines.
   *
   * Best effort: a file the lookup cannot resolve falls back to its id at
   * the call site rather than dropping the line, because "an attachment was
   * removed" is still true and more useful than silence.
   */
  protected async attachmentNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await this.fileService.fileRepository
      .findMany({ where: { id: { inArray: unique } } })
      .catch(() => []);
    return new Map(rows.map((row) => [row.id, row.name]));
  }

  /**
   * The shape a caller sends to record a commit. `at` and `by` are stamped
   * server-side, so a caller cannot backdate the trail or credit someone
   * else with it.
   */
  protected readonly commitInputSchema = questCommitSchema
    .pick({ sha: true, message: true, repo: true })
    .extend({
      sha: z
        .string()
        .regex(/^[0-9a-fA-F]{7,40}$/)
        .describe("Commit sha, 7 to 40 hex characters."),
    });

  /**
   * Append commits to a quest's trail, deduped on the commit: a short sha
   * and a full one naming it are one entry (#Q4876).
   *
   * Normalized to lowercase because git prints shas in lowercase but a
   * caller may not, and a trail listing the same commit twice under two
   * casings is worse than useless. Idempotent: recording a sha the quest
   * already carries leaves the trail alone rather than erroring, so an
   * agent retrying a dropped call is safe.
   */
  protected appendCommits(
    existing: Quest["commits"],
    incoming: Array<{ sha: string; message?: string; repo?: string }>,
    userId: string,
    at: string,
  ): Quest["commits"] {
    // A short sha and a full one are one commit (#Q4876): the trail keeps
    // the longer of each, see `QuestCommitTrail`.
    return this.commitTrail.merge(existing, incoming, (commit) => ({
      sha: commit.sha,
      message: commit.message?.trim() || undefined,
      repo: commit.repo?.trim() || undefined,
      at,
      by: userId,
    })).trail;
  }

  /**
   * Record what shipped for a quest.
   *
   * Allowed on completed quests, like `completionMessage`: the trail is
   * project memory, and the sha is usually known only after the merge.
   */
  addQuestCommit = $action({
    method: "POST",
    path: "/addQuestCommit/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: this.commitInputSchema,
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const quest = this.owned.get<Quest>();

      const updated = await this.quests.updateById(params.id, {
        commits: this.appendCommits(
          quest.commits,
          [body],
          user.id,
          this.dt.nowISOString(),
        ),
      });
      await this.logQuest("commit", updated, user, { sha: body.sha });

      return this.mapQuestToResource(updated);
    },
  });

  /**
   * Record a pull request a quest shipped through (#Q3707), deduped on the
   * URL.
   *
   * Allowed on completed quests, like `addQuestCommit`: a pull request is
   * often recorded after the fact. A quest in an epic usually needs none,
   * since it shows the epic's (`EpicController.addEpicPullRequest`).
   */
  addQuestPullRequest = $action({
    method: "POST",
    path: "/addQuestPullRequest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: pullRequestInputSchema,
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const quest = this.owned.get<Quest>();

      // With `pull_request.added` the first time the project records it
      // (#Q4276).
      const updated = (await this.eventSources.addPullRequest(
        { kind: "quest", row: quest },
        appendPullRequests(
          quest.pullRequests,
          [body],
          user.id,
          this.dt.nowISOString(),
        ),
        body.url,
        user.id,
      )) as Quest;
      await this.logQuest("pull_request", updated, user, { url: body.url });

      return this.mapQuestToResource(updated);
    },
  });

  createQuest = $action({
    method: "POST",
    path: "/createQuest",
    use: [this.ownsProjectFromBodyForWork("quest:create")],
    schema: {
      body: questCreateSchema,
      response: questResourceSchema,
    },
    handler: async ({ body, user }) => {
      // The gate loaded this row to decide on it; the owner-only rule below
      // reads it back rather than querying the project again.
      const project = this.owned.authority<Project>();

      // Validate feedback link: must exist in this project, must be accepted.
      // Anyone with quest:create can pass any id otherwise, so we check here
      // and not via FK alone.
      if (body.feedbackId != null) {
        // `feedback:triage` rather than `project.createdBy === user.id`:
        // linking a quest to a feedback item IS triage, and `createdBy`
        // stopped being an authorization input in epic #E39.
        await this.ranks.assert(
          project.organizationId!,
          "feedback:triage",
          user,
        );
        const feedback = await this.feedback.findOne({
          where: {
            id: { eq: body.feedbackId },
            projectId: { eq: body.projectId },
          },
        });
        if (!feedback) {
          throw new BadRequestError("Feedback not found in this project");
        }
        if (feedback.status !== "accepted") {
          throw new BadRequestError(
            "Feedback must be accepted before quests can be linked",
          );
        }
      }

      // Validate optional `dependsOn` — must be in the same project and
      // cannot point at the quest itself (we don't have the shortId yet,
      // so the self-check fires on update). NULL-by-default schema means
      // `dependsOn: null` from the client clears the link.
      if (body.dependsOn != null) {
        const predecessor = await this.quests.findOne({
          where: {
            id: { eq: body.dependsOn },
            projectId: { eq: body.projectId },
          },
        });
        if (!predecessor) {
          throw new BadRequestError(
            "dependsOn quest not found in this project",
          );
        }
      }

      // Same rule as `updateQuestById`, through the same service: a quest
      // cannot be created straight into a published release, and the release
      // has to belong to this project.
      const releaseId =
        body.releaseId != null
          ? ((await this.releaseAttachment.resolve(
              body.projectId,
              undefined,
              body.releaseId,
            )) ?? undefined)
          : undefined;

      // Validate draft compatibility before writing when filing into an epic
      // (#E178, #Q5474). Existence, project ownership, `epic:write`, and plan
      // editability are enforced by `EpicController.attachQuest` inside the
      // transaction below so every refusal rolls back cleanly.
      if (body.epicId != null) {
        const epic = await this.epics.findOne({
          where: {
            id: { eq: body.epicId },
            projectId: { eq: body.projectId },
          },
        });
        if (epic) {
          this.drafts.assertDraftableInto(epic, body.draft);
        }
      }

      const attachments = await this.ownUploads(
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
        // Quest-creation mechanics (shortId sequence, area-ensure, defaults)
        // live in QuestService — the single path shared with
        // ProjectErrorController.forwardProjectErrorToQuest.
        const quest = await this.questService.createQuest({
          projectId: body.projectId,
          releaseId,
          title: body.title,
          // Title-only quests are allowed; default the optional description to
          // "" so the NOT-NULL column never sees undefined.
          description: body.description ?? "",
          area: body.area,
          priority: body.priority,
          size: body.size,
          // `z.nullable` skips the schema's `minimum: 1`, so guard here: a
          // non-positive estimate is stored as none (the UI can't produce it).
          estimateMinutes:
            body.estimateMinutes && body.estimateMinutes > 0
              ? body.estimateMinutes
              : undefined,
          // `null` and `undefined` both mean "no deadline" on create; the
          // three-way clear only matters on update.
          dueAt: body.dueAt ?? undefined,
          objectives: body.objectives,
          attachments,
          tags: body.tags,
          dependsOn: body.dependsOn,
          feedbackId: body.feedbackId,
          draft: body.draft,
          createdBy: user.id,
        });

        // A brand-new id has no links to clear, so the delete is skipped.
        // Best effort (#Q2555) and deferred after commit (#Q5327, #Q5474) so a
        // rollback on attach/assign neither runs `BestEffort` inside an open
        // transaction nor leaves dangling links behind.
        await this.database.afterCommit(() =>
          this.bestEffort.run("createQuest: link sync failed", () =>
            this.syncQuestLinks(quest, { created: true }),
          ),
        );
        await this.logQuest("create", quest, user);

        if (body.epicId != null) {
          await this.epicController.attachQuest(
            {
              params: { id: body.epicId },
              body: { questId: quest.id },
            },
            { user },
          );
        }

        if (body.assigneeId != null) {
          return await this.assignQuest(
            {
              params: { id: quest.id },
              body: { userId: body.assigneeId },
            },
            { user },
          );
        }

        if (body.epicId != null) {
          const refreshed = await this.quests.getById(quest.id);
          return this.mapQuestToResource(refreshed);
        }

        return this.mapQuestToResource(quest);
      });
    },
  });

  /**
   * Re-sync this quest's outbound `[[...]]` links.
   *
   * Scans both of a quest's markdown fields together — `description` and
   * `completionMessage` — because a link row records only that quest #N
   * references X, with no column for WHICH field it was written in. Syncing
   * from one field would silently drop the references in the other the
   * moment that field was saved.
   *
   * Takes the stored row rather than the request body for the same reason:
   * a handler that only touches one field still has to sync against the
   * ones it did not send.
   *
   * Called from every path that writes one of those fields. Nothing
   * enforces that — a new write path that forgets simply leaves the graph
   * stale.
   */
  protected async syncQuestLinks(
    quest: Quest,
    opts: { created?: boolean } = {},
  ): Promise<void> {
    await this.linkService.syncLinks(
      { kind: "quest", id: quest.id, projectId: quest.projectId },
      [quest.description, quest.completionMessage].filter(Boolean).join("\n\n"),
      opts,
    );
  }

  uploadAttachment = $action({
    method: "POST",
    use: [$secure({ permissions: ["quest:create"] })],
    path: "/quests/attachments",
    schema: {
      body: z.object({
        file: z.file({ maxBytes: WorkBuckets.QUEST_MAX_SIZE_MB * 1024 * 1024 }),
      }),
      response: z.object({
        fileId: z.uuid(),
        url: z.string(),
      }),
    },
    handler: async ({ body, user }) => {
      const file = await this.attachments.upload(body.file, { user });
      return {
        fileId: file.id,
        url: `/api/files/${file.id}`,
      };
    },
  });

  addAttachment = $action({
    method: "POST",
    path: "/addAttachment/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        fileId: z.uuid(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const { quest } = this.getQuestForTransition(
        "attach a file to",
        // Completed included, unlike every other write on a quest: evidence
        // arrives at the END. A screenshot or a probe log proving the work
        // is what an agent has to hand once it closes the quest, and the
        // alternative is numbers pasted into prose. The quest BODY stays
        // frozen (`updateQuestById` still refuses), which is what the audit
        // record is actually protecting.
        //
        // Held included on the same argument from the other end: a hold
        // stops work, and the screenshot of whatever is blocking it is
        // evidence about the hold. Refusing it would mean the one moment
        // somebody has a picture of the problem is the one moment they
        // cannot attach it.
        [
          "draft",
          "todo",
          "in_progress",
          "on_hold",
          "shelved",
          "landing",
          "completed",
        ],
      );

      if (quest.attachments.includes(body.fileId)) {
        return this.mapQuestToResource(quest);
      }

      // Listing an id here is what grants every member read access to the
      // bytes, so only the caller's own uploads into the quest bucket may be
      // listed: an avatar, a folio attachment or another project's attachment
      // used to become readable by naming its id.
      const [owned] = await this.ownUploads([body.fileId], user);
      if (!owned) {
        throw new NotFoundError("File not found among your uploads");
      }

      const updated = await this.quests.updateById(params.id, {
        attachments: [...quest.attachments, body.fileId],
      });
      await this.logQuest("attachment", updated, user, { added: body.fileId });

      return this.mapQuestToResource(updated);
    },
  });

  /**
   * Name and type for each of a quest's attachments, so the UI can label a
   * chip with the real filename instead of a truncated uuid.
   *
   * A quest-scoped read rather than a general file lookup: `findFiles` is
   * `admin:file:read`, and membership on the quest's project is the right
   * gate for the files hanging off it. Ids not present on the quest are
   * ignored rather than fetched, so this cannot be used to probe for
   * arbitrary files by id.
   */
  listQuestAttachments = $action({
    path: "/listQuestAttachments/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: z.array(
        z.object({
          fileId: z.uuid(),
          name: z.string(),
          mimeType: z.string(),
          size: z.integer(),
        }),
      ),
    },
    handler: async () =>
      this.attachmentFilesOf(this.owned.get<Quest>().attachments ?? []),
  });

  /**
   * Name and type for each of a quest's attachments, in the order they were
   * attached: the body of {@link listQuestAttachments}, without its gate.
   *
   * A plain method so `quest_get` can read the files in the same parallel
   * step as the rest of its enrichment, instead of re-reading the quest
   * through a second gate first (#Q2636). Every caller has already read the
   * quest through one, and passes that row's own `attachments`, which is what
   * keeps this from probing for arbitrary files by id.
   */
  async attachmentFilesOf(
    attachments: readonly string[],
  ): Promise<
    Array<{ fileId: string; name: string; mimeType: string; size: number }>
  > {
    if (attachments.length === 0) {
      return [];
    }

    // One lookup for the whole list, the same shape `attachmentNames`
    // above already uses. It replaces a `getFileById` per attachment,
    // which on D1 was a round trip each.
    const rows = await this.fileService.fileRepository.findMany({
      where: { id: { inArray: [...new Set(attachments)] } },
      columns: ["id", "name", "mimeType", "size"],
    });
    const byId = new Map(rows.map((row) => [row.id, row]));

    // A row can outlive its blob (purge job, manual delete), and one
    // missing file must not take the whole list down with it — absent
    // from the result set is exactly the old per-file catch. What it no
    // longer swallows is a FAILING lookup: that used to drop the files it
    // could not read and answer 200 with a short list, which reads as
    // "the attachment is gone".
    //
    // Driven by `attachments` rather than by `rows` so the order the
    // owner attached them in is preserved.
    return attachments.flatMap((fileId) => {
      const file = byId.get(fileId);
      return file
        ? [
            {
              fileId,
              name: file.name,
              mimeType: file.mimeType,
              size: file.size,
            },
          ]
        : [];
    });
  }

  /**
   * The `shortId` of one quest of a project, or `undefined` when there is no
   * such row: how `quest_get` names a predecessor without a gated read of
   * the predecessor (#Q2636). Ungated, so every caller has already proven
   * membership on `projectId`; the project in the WHERE is what keeps an id
   * from another project from naming anything.
   */
  async shortIdOf(projectId: number, id: number): Promise<number | undefined> {
    const rows = await this.quests.findMany({
      where: { id: { eq: id }, projectId: { eq: projectId } },
      columns: ["shortId"],
      limit: 1,
    });
    return rows[0]?.shortId;
  }

  /**
   * One quest attachment's bytes (base64) plus its metadata.
   *
   * Backs the `quest_attachment_get` MCP tool, which wraps the bytes into
   * an MCP `image` content block so an agent can actually look at the
   * screenshot the owner attached. Before this existed, a file on a quest
   * was invisible to every agent working it.
   *
   * Same two gates as `FeedbackController.getFeedbackAttachment`, which is
   * the shape this copies: project membership, plus an IDOR guard that the
   * `fileId` is one of THIS quest's own attachments. Without the second, a
   * member could read any file in the system by id through a quest they
   * can see. The 10 MB storage cap bounds the base64 payload (~13.4 MB).
   */
  getQuestAttachment = $action({
    path: "/getQuestAttachment/:id/:fileId",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({
        id: z.integer(),
        fileId: z.uuid(),
      }),
      response: z.object({
        id: z.uuid(),
        name: z.string(),
        mimeType: z.string(),
        size: z.integer(),
        data: z.string().describe("Base64-encoded file bytes."),
      }),
    },
    handler: async ({ params }) => {
      const quest = this.owned.get<Quest>();

      // IDOR guard: only files hanging off THIS quest are readable.
      if (!(quest.attachments ?? []).includes(params.fileId)) {
        throw new NotFoundError("Attachment not found on this quest");
      }

      const file = await this.fileService.getFileById(params.fileId).catch(
        // A row can outlive its blob (purge job, manual delete);
        // `listQuestAttachments` silently drops those, so a caller reading
        // from that list can legitimately arrive here with a dead id.
        () => undefined,
      );
      if (!file) {
        throw new NotFoundError("Attachment file missing");
      }

      const blob = await this.attachments.download(file);
      const data = Buffer.from(await blob.arrayBuffer()).toString("base64");

      return {
        id: file.id,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
        data,
      };
    },
  });

  /**
   * The subset of `ids` that are files this user uploaded into the quest
   * bucket, in the order given. Anything else is dropped: another user's
   * upload, an avatar, a folio attachment, a foreign id. Being listed in
   * `quest.attachments` is what lets every project member read the bytes
   * (see `LoreFileAccessProvider`), so a caller must not be able to list a
   * file that is not theirs.
   */
  protected async ownUploads(
    ids: string[],
    user: UserAccountToken,
  ): Promise<string[]> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) {
      return [];
    }
    const rows = await this.fileService.fileRepository.findMany({
      where: {
        id: { inArray: wanted },
        bucket: { eq: this.attachments.name },
        creator: { eq: user.id },
      },
    });
    const owned = new Set(rows.map((row) => row.id));
    return wanted.filter((id) => owned.has(id));
  }

  /**
   * Apply `ownUploads` to what a write ADDS to a quest: ids the quest
   * already lists were vetted when they were added and stay as the merge
   * left them (a patch may drop some), new ones must be the caller's own.
   */
  protected async withOwnEmbedded(
    current: string[],
    merged: string[],
    user: UserAccountToken,
  ): Promise<string[]> {
    const kept = merged.filter((id) => current.includes(id));
    const added = merged.filter((id) => !current.includes(id));
    return [...kept, ...(await this.ownUploads(added, user))];
  }

  removeAttachment = $action({
    method: "POST",
    path: "/removeAttachment/:id/:fileId",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
        fileId: z.uuid(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) => {
      const { quest } = this.getQuestForTransition(
        "remove an attachment from",
        // Held mirrors the attach side above: a hold must not turn a file
        // somebody just attached by mistake into one they cannot take back.
        ["draft", "todo", "in_progress", "on_hold", "shelved"],
      );

      // Only an id this quest lists can be removed through it. The handler
      // used to delete ANY file in the instance by id (avatars, project
      // icons, folio attachments): `FileService.deleteFile` has no owner check.
      if (!quest.attachments.includes(params.fileId)) {
        throw new NotFoundError("Attachment not found on this quest");
      }

      const updatedAttachments = quest.attachments.filter(
        (id) => id !== params.fileId,
      );

      // The bytes go only for a file of the quest bucket. An embedded image
      // can be merged into several quests (`mergeEmbeddedAttachments`), so
      // a deletion here can still break another quest's embed; that is the
      // pre-existing behaviour and a narrower problem than the one above.
      const file = await this.fileService
        .getFileById(params.fileId)
        .catch(() => undefined);
      if (file && file.bucket === this.attachments.name) {
        await this.fileService.deleteFile(file.id).catch((error) => {
          this.log.warn("Attachment bytes could not be deleted", {
            fileId: file.id,
            error,
          });
        });
      }

      const updated = await this.quests.updateById(params.id, {
        attachments: updatedAttachments,
      });
      await this.logQuest("attachment", updated, user, {
        removed: params.fileId,
      });

      return this.mapQuestToResource(updated);
    },
  });

  /**
   * The `where` of the quest list for these filters: what `getQuests` lists
   * and what `getQuestPresets` counts, so a preset's badge and the list it
   * opens cannot disagree. Sets `query.sort` when one status implies a date
   * to sort by.
   */
  protected async questListWhere(
    projectId: number,
    query: QuestListQuery,
    userId: string | undefined,
  ): Promise<Record<string, any>> {
    const where = this.quests.createQueryWhere();
    where.projectId = { eq: projectId };

    if (query.search) {
      // ID-by-search: a bare integer or `#N` form means "find this
      // specific quest by its per-project shortId" (Lore #94 — UX
      // shortcut for typing #42 into the same search box). Anything
      // else stays title `ilike`.
      const idMatch = query.search.trim().match(/^#?(\d+)$/);
      if (idMatch) {
        where.shortId = { eq: Number.parseInt(idMatch[1], 10) };
      } else {
        where.title = { ilike: `%${query.search}%` };
      }
    }

    // Every multi-value filter is OR'd within itself and AND'd against the
    // others, so `status=todo,in_progress` + `area=a,b` reads as "(todo or
    // in progress) and (area a or b)". The groups collect here because `where`
    // itself carries only one `or`.
    const groups: Array<Record<string, any>> = [];

    const release = this.parseReleaseFilter(query.releaseId);
    if (release.unattached && release.ids.length > 0) {
      // "No release" OR'd with named ones, through the same `groups` array
      // the tag filter uses - `where` itself carries only one `or`.
      groups.push({
        or: [
          { releaseId: { isNull: true } },
          release.ids.length === 1
            ? { releaseId: { eq: release.ids[0] } }
            : { releaseId: { inArray: release.ids } },
        ],
      });
    } else if (release.unattached) {
      where.releaseId = { isNull: true };
    } else if (release.ids.length === 1) {
      where.releaseId = { eq: release.ids[0] };
    } else if (release.ids.length > 1) {
      where.releaseId = { inArray: release.ids };
    }

    if (query.epic) {
      where.epicId = { eq: query.epic };
    }

    // Always a group, never `where.epicId`: `epic` above may hold that key.
    const epic = this.parseEpicFilter(query.epicId);
    const epicFiltered = epic.loose || epic.ids.length > 0;
    if (epicFiltered) {
      const named =
        epic.ids.length === 1
          ? { epicId: { eq: epic.ids[0] } }
          : { epicId: { inArray: epic.ids } };
      const none = { epicId: { isNull: true } };
      groups.push(
        epic.loose && epic.ids.length > 0
          ? { or: [none, named] }
          : epic.loose
            ? none
            : named,
      );
    }

    const areas = this.parseList(query.area);
    if (areas.length === 1) {
      where.area = { eq: areas[0] };
    } else if (areas.length > 1) {
      where.area = { inArray: areas };
    }

    const tags = this.parseList(query.tag);
    if (tags.length > 0) {
      // tags are stored as a JSON array; LIKE the serialized form
      // matches an exact (normalized) value. Mirrors folio tag search.
      //
      // ⚠️ LIKE rather than the ORM's `arrayContains` / `arrayOverlaps`,
      // which refuse to run on sqlite/D1: the array is JSON text there, so
      // postgres array operators have nothing to apply to.
      //
      // `any` (the default) is the reading the other filters get: a quest
      // matching ANY of the asked-for tags qualifies. `all` is one LIKE per
      // tag, AND'd through `groups`; `none` is one NOT LIKE per tag.
      const pattern = (tag: string) => `%"${tag.toLowerCase()}"%`;
      if (query.tagOp === "all") {
        groups.push(...tags.map((tag) => ({ tags: { like: pattern(tag) } })));
      } else if (query.tagOp === "none") {
        groups.push(
          ...tags.map((tag) => ({ tags: { notLike: pattern(tag) } })),
        );
      } else {
        groups.push({
          or: tags.map((tag) => ({ tags: { like: pattern(tag) } })),
        });
      }
    }

    // Drafts are named or they stay out (#E178): the default scope and "is
    // not" leave a quest carrying `draftAt` out, as they leave a shelved one
    // out, and `status=draft` (its own condition) lists them. A held draft
    // reads On hold and is out too, as a quest of a draft epic always was.
    //
    // ⚠️ Except inside a named epic. A caller addressing an epic (`epic`, or
    // `epicId` naming ids) is looking at that epic's own quests, draft or
    // not, which is what lets an agent that just filed a quest into a draft
    // epic read it back with no status. `epicId` naming "no epic" alone is
    // not an epic: the loose drafts stay out of it.
    const scopeOutDrafts = () => {
      if (query.epic) {
        return;
      }
      if (epic.ids.length === 0) {
        where.draftAt = { isNull: true };
      } else if (epic.loose) {
        groups.push({
          or: [
            { draftAt: { isNull: true } },
            epic.ids.length === 1
              ? { epicId: { eq: epic.ids[0] } }
              : { epicId: { inArray: epic.ids } },
          ],
        });
      }
    };

    const statuses = this.parseStatusList(query.status);
    if (statuses.length > 0 && query.statusOp === "not") {
      // "Is not" is the negation of the same conditions "is" applies, and
      // it keeps the no-filter scope: shelved quests and drafts stay out
      // unless the reader asks for them by name. "Everything but completed"
      // is a question about the work still in scope, not an invitation to
      // bring back what was set aside - the same reason an absent filter
      // hides them (see below).
      where.shelvedAt = { isNull: true };
      scopeOutDrafts();
      groups.push({
        not:
          statuses.length === 1
            ? this.statusConditions(statuses[0])
            : { or: statuses.map((status) => this.statusConditions(status)) },
      });
    } else if (statuses.length === 0) {
      // No status filter means "everything I still care about" — shelved
      // quests and drafts are deliberately out of scope, so they only ever
      // surface through the explicit `shelved` and `draft` filters. An empty
      // list and an absent filter are the same question: selecting nothing
      // cannot mean "show nothing". Selecting all six is NOT the same as
      // neither: it names `shelved` and `draft`, so it brings both back.
      //
      // ⚠️ HELD quests are NOT excluded here, and the asymmetry with
      // shelved is the point. Shelved means out of scope; held means
      // blocked and still wanted, so hiding it by default would hide
      // exactly the rows somebody needs to unblock. A held DRAFT is the one
      // held quest left out, by `scopeOutDrafts` above.
      where.shelvedAt = { isNull: true };
      scopeOutDrafts();
    } else if (statuses.length === 1) {
      Object.assign(where, this.statusConditions(statuses[0]));
      // A default sort belongs to ONE chosen status. With several selected
      // there is no single date the list is about, so `-updatedAt` stands.
      if (statuses[0] === "completed" || statuses[0] === "landing") {
        query.sort ??= "-completedAt";
      }
      if (statuses[0] === "shelved") query.sort ??= "-shelvedAt";
      if (statuses[0] === "on_hold") query.sort ??= "-heldAt";
    } else {
      groups.push({
        or: statuses.map((status) => this.statusConditions(status)),
      });
    }

    // The preset bar's filters (`questPresets.ts`). Each is AND'd with the
    // rest through `groups`, so none overwrites a key a status set.
    if (query.assignee === "me" && userId) {
      groups.push({ acceptedBy: { eq: userId } });
    } else if (query.assignee === "none") {
      groups.push({ acceptedBy: { isNull: true } });
    } else if (query.assignee === "agent") {
      // The quests an agent job is working now (#Q4350, #Q4353): the job's
      // end clears the stamp, so a stamp is a running job.
      groups.push({ agentJobId: { isNotNull: true } });
    } else if (
      query.assignee &&
      QuestController.UUID.test(query.assignee) &&
      (await this.security.isMemberById(projectId, query.assignee))
    ) {
      // One member's quests (#Q4820). An id that is not a member of this
      // project filters nothing, as any other unknown value does: the list
      // never says whom a stranger's id took quests for.
      groups.push({ acceptedBy: { eq: query.assignee } });
    }
    const knownPriorities: string[] = z.schema.enumOptions(prioritySchema);
    const priorities = this.parseList(query.priority).filter((value) =>
      knownPriorities.includes(value),
    );
    if (priorities.length > 0) {
      groups.push(
        priorities.length === 1
          ? { priority: { eq: priorities[0] } }
          : { priority: { inArray: priorities } },
      );
    }
    // Stale reads as Reports reads it: taken more than N days ago, still
    // open. Not `updatedAt`, which any edit resets.
    if (query.staleDays) {
      groups.push({
        acceptedAt: {
          isNotNull: true,
          lt: this.dt.now().subtract(query.staleDays, "day").toISOString(),
        },
      });
    }
    if (query.completedDays) {
      groups.push({
        completedAt: {
          gte: this.dt.now().subtract(query.completedDays, "day").toISOString(),
        },
      });
    }

    if (groups.length > 0) {
      where.and = groups;
    }

    return where;
  }

  getQuests = $action({
    path: "/getQuests/:projectId",
    method: "GET",
    use: [this.ownsProject("quest:read")],
    schema: {
      params: z.object({
        projectId: z.integer(),
      }),
      query: pageQuerySchema.extend({
        /**
         * One status, or several comma-separated (`todo,in_progress`). Several
         * means the union, and an empty or unparseable value means no status
         * filter at all rather than an error - the Quests page is reachable
         * by hand-edited link and by stale bookmark, and both must land on
         * the unfiltered list (quest #1644).
         *
         * A list rather than repeated keys because
         * `ServerProvider.parseQueryString` returns `Record<string, string>`:
         * `?status=todo&status=in_progress` would keep only the last one.
         */
        status: z.string().optional(),
        search: z.string().optional(),
        /**
         * One release id, or several comma-separated. Kept as text for the
         * same reason `status` is: this is a query param, and the parsing
         * lives in one place below rather than in the schema for one of the
         * four and in the handler for the rest.
         */
        releaseId: z.string().optional(),
        epic: z.integer().optional(),
        /**
         * One epic id, or several comma-separated, with `QUEST_EPIC_NONE`
         * for the quests filed under no epic. Text for the reason
         * `releaseId` is. `epic` above stays the single-epic form its
         * callers already send; both given, both apply.
         */
        epicId: z.string().optional(),
        area: z.string().optional(),
        tag: z.string().optional(),
        /**
         * How `status` compares: `is` (the default, and what an absent key
         * means) or `not`. Read only beside a status, so a link carrying the
         * operator alone filters nothing.
         */
        statusOp: z.enum(["is", "not"]).optional(),
        /**
         * How `tag` compares: `any` (the default), `all` or `none`. Tags are
         * the one filter here whose column holds several values, which is
         * why only it has `all`.
         */
        tagOp: z.enum(["any", "all", "none"]).optional(),
        /**
         * Rows to skip, when `page` cannot express it.
         *
         * MCP `quest_list` offers a raw `offset` and used to convert it to a
         * page with integer division, so `offset: 25, limit: 20` silently
         * returned rows 20-39 - the tool answered a question next to the one
         * it was asked, and an agent paging by anything other than a multiple
         * of its own limit re-read rows it had already seen.
         *
         * Wins over `page` when both are given, because it is the more
         * specific of the two.
         */
        offset: z.integer().min(0).optional(),
        /**
         * `not`: completed quests with a recorded commit that no deployed
         * copy runs (#E154). Empty while any copy Lore deployed has an
         * unknown or partial set: "not live" is never claimed from one.
         * Anything else filters nothing.
         */
        live: z.string().optional(),
        /**
         * Carry on each row the deployed copies running it
         * (`metadata.live`), read once for the page from Ship (#E154).
         */
        withLive: z.boolean().optional(),
        ...questFilterExtrasShape,
      }),
      response: db.page(questResourceSchema),
    },
    handler: async ({ params, query, user }) => {
      const where = await this.questListWhere(
        params.projectId,
        query,
        user?.id,
      );

      query.sort ??= "-updatedAt";

      const {
        offset,
        live: askedLive,
        withLive: askedWithLive,
        ...pageQuery
      } = query;
      // Live data names apps, which is `app:read` (#Q3794): without it both
      // switches are ignored, as an unknown filter value is.
      const readsApps =
        (askedLive === "not" || askedWithLive === true) &&
        (await this.liveQuests.readsApps(params.projectId, user));
      const liveFilter = readsApps ? askedLive : undefined;
      const withLive = readsApps && askedWithLive;
      const result =
        liveFilter === "not"
          ? await this.liveQuests.notLivePage(
              params.projectId,
              where,
              pageQuery,
              offset,
            )
          : offset === undefined
            ? await this.quests.paginate(pageQuery, { where }, { count: true })
            : await this.rawOffsetPage(pageQuery, where, offset);
      const live = withLive
        ? await this.liveQuests.liveByNumber(params.projectId)
        : undefined;
      return {
        ...result,
        content: result.content.map((quest) => {
          const resource = this.mapQuestToResource(quest);
          return {
            ...resource,
            metadata: {
              ...resource.metadata,
              ...(live ? { live: live.get(quest.shortId) ?? [] } : {}),
            },
          };
        }),
      };
    },
  });

  /**
   * One window of the quest list from a raw `offset` (MCP `quest_list`), which
   * need not be a multiple of the page size: `offset: 3, size: 4` is rows 3
   * to 6. `paginate` pages only by `page * size`, so this reads the window
   * with `findMany` and counts beside it, in the same `Page` shape.
   */
  protected async rawOffsetPage(
    query: { size?: number; sort?: string },
    where: Record<string, any>,
    offset: number,
  ) {
    const size = query.size ?? 10;
    const orderBy = (query.sort ?? "-updatedAt").split(",").map((part) => {
      const column = part.trim().replace(/^-/, "");
      return {
        column,
        direction: part.trim().startsWith("-") ? "desc" : "asc",
      } as const;
    });
    const [rows, total] = await Promise.all([
      this.quests.findMany({
        where,
        limit: size + 1,
        offset,
        orderBy: orderBy as any,
      }),
      this.quests.count(where),
    ]);
    const page = createPagination(rows, size, offset, orderBy);
    page.page.totalElements = total;
    page.page.totalPages = Math.ceil(total / size);
    return page;
  }

  /**
   * Open-quest count for the sidebar badge. "Open" is everything neither
   * completed nor shelved — the same "still needs attention" meaning the
   * error and feedback badges carry, so all three numbers read the same way.
   *
   * Shelved quests are deliberately out of scope, and the list this badge
   * links to already hides them, so counting them made the sidebar disagree
   * with the page it opens.
   *
   * Readable by any project member.
   */
  /**
   * The viewer's own open quests in one project: assigned to them, started
   * or not (#E196), not completed. The Quest Log shows the ones not started
   * under Up next. What the sidebar's "my quests" list and the orientation tools'
   * `activeQuests` show.
   *
   * It rode on `ProjectController.getProjectById` / `getProjectBySlug` until
   * core stopped reading Work's tables (#E75, #Q2623): the project loader
   * asks for it beside the project now, in the same batched round.
   */
  getMyActiveQuests = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/my-active-quests",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.array(questResourceSchema),
    },
    handler: async ({ params, user }) => {
      const mine = await this.quests.findMany({
        where: {
          projectId: { eq: params.projectId },
          completedAt: { isNull: true },
          acceptedBy: { eq: user.id },
        },
      });
      return mine.map((quest) => this.questMapper.mapQuestToResource(quest));
    },
  });

  /**
   * How many quests each preset of the bar beside the Quests pages opens,
   * and which release Next means. Counted through `questListWhere` from the
   * presets' own queries, so every badge equals the list its click shows.
   */
  getQuestPresets = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/quests/presets",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: questPresetsSchema,
    },
    handler: async ({ params, user }) => {
      const [next] = await this.releases.findMany({
        where: {
          projectId: { eq: params.projectId },
          releasedAt: { isNull: true },
        },
        orderBy: [{ column: "number", direction: "asc" }],
        limit: 1,
      });
      const count = async (key: QuestPresetKey) => {
        const preset = questPresetQuery(key, next?.id);
        if (!preset) return 0;
        const where = await this.questListWhere(
          params.projectId,
          this.presetListQuery(preset),
          user?.id,
        );
        return this.quests.count(where);
      };
      const counts = await Promise.all(QUEST_PRESET_KEYS.map(count));
      return {
        nextRelease: next
          ? { id: next.id, label: next.tag ?? next.title }
          : undefined,
        counts: Object.fromEntries(
          QUEST_PRESET_KEYS.map((key, i) => [key, counts[i]]),
        ) as QuestPresets["counts"],
      };
    },
  });

  /**
   * A preset's URL query as `getQuests` reads it.
   */
  protected presetListQuery(preset: QuestPresetQuery): QuestListQuery {
    return {
      status: preset.status,
      assignee: preset.assignee,
      priority: preset.priority,
      tag: preset.tag,
      releaseId: preset.release,
      staleDays: preset.stale ? Number(preset.stale) : undefined,
      completedDays: preset.completed ? Number(preset.completed) : undefined,
      epicId: preset.epic,
    };
  }

  countOpenQuests = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/quests/count",
    schema: {
      params: z.object({ projectId: z.integer() }),
      response: z.object({ count: z.integer() }),
    },
    handler: async ({ params }) => {
      // `OpenQuestScope` owns what "open" means. This badge links to the
      // quest list, and the dashboard counts the same thing on the same
      // screen — an ungated or differently-gated count here reproduces
      // exactly the disagreement an e2e run once caught (badge said 2, list
      // showed none).
      const where = await this.openQuests.where([params.projectId]);

      const count = await this.quests.count(where);

      return { count };
    },
  });

  /**
   * The quests a document names, as `{ shortId, title }`, for the wiki-link
   * resolver (#Q2355).
   *
   * The resolver used to look a `[[#Q12]]` up in the picker's page of the
   * 100 most recently updated quests, so any older quest rendered as a
   * broken link. It now asks for exactly the numbers the body carries: two
   * columns per quest named, never a description, whatever the size of the
   * project. Draft epics are not gated, since a reference is direct
   * addressing and a link into a draft epic must still resolve.
   *
   * `shortIds` is comma-separated and parsed like every list filter here:
   * anything that is not a positive integer is dropped rather than refused.
   * At most {@link QuestController.MAX_REF_IDS} are read. Without
   * `shortIds`, the {@link QuestController.PICKER_REF_COUNT} most recently
   * updated quests: the `[[` picker's list, in the same two columns.
   */
  listQuestRefs = $action({
    use: [this.ownsProject("quest:read")],
    method: "GET",
    path: "/projects/:projectId/quests/refs",
    schema: {
      params: z.object({ projectId: z.integer() }),
      query: z.object({
        shortIds: z.string().optional(),
        /**
         * Global quest ids, comma-separated (#Q4817): what a picker holding
         * a quest by id reads its label from when the page does not list
         * it. Parsed and capped like `shortIds`.
         */
        ids: z.string().optional(),
        /**
         * Without `shortIds` or `ids`: a title, or `42` / `#42` for that
         * number, as the quest list's search reads it (#Q4817).
         */
        search: z.string().optional(),
        /**
         * Without `shortIds` or `ids`: the statuses to list,
         * comma-separated, as the quest list reads them (#Q4817). Absent,
         * every status but shelved, drafts included.
         */
        status: z.string().optional(),
      }),
      response: z.array(
        z.object({
          shortId: z.integer(),
          title: z.string(),
          /**
           * The quest's global id and its status (#Q4817), for a picker:
           * answered by the picker's page, its search and `ids`, never by
           * `shortIds`, whose rows are a document's references.
           */
          id: z.integer().optional(),
          status: questStatusSchema.optional(),
        }),
      ),
    },
    handler: async ({ params, query, user }) => {
      const columns = [
        "id",
        "shortId",
        "title",
        "acceptedAt",
        "completedAt",
        "landingAt",
        "shelvedAt",
        "heldAt",
        "draftAt",
      ] as const;
      const ref = (r: Pick<Quest, (typeof columns)[number]>) => ({
        shortId: r.shortId,
        title: r.title,
        id: r.id,
        status: this.questMapper.questStatus(r),
      });
      if (query.shortIds === undefined && query.ids === undefined) {
        // The picker's page: the most recently updated quests, as getQuests
        // answered it with whole rows (description and all) for a few
        // columns, through the quest list's own filter. Without a status,
        // every one but shelved, drafts named so the list keeps them.
        const where = await this.questListWhere(
          params.projectId,
          {
            status: query.status ?? QUEST_STATUSES_WITH_DRAFTS,
            ...(query.search ? { search: query.search } : {}),
          },
          user?.id,
        );
        const recent = await this.quests.findMany({
          where,
          columns: [...columns],
          orderBy: [{ column: "updatedAt", direction: "desc" }],
          limit: QuestController.PICKER_REF_COUNT,
        });
        return recent.map(ref);
      }
      const byId = query.ids !== undefined;
      const two = (r: { shortId: number; title: string }) => ({
        shortId: r.shortId,
        title: r.title,
      });
      const parsed = parseRefNumbers(byId ? query.ids : query.shortIds) ?? [];
      if (parsed.length === 0) return [];
      const rows = await this.quests.findMany({
        where: {
          projectId: { eq: params.projectId },
          ...(byId
            ? { id: { inArray: parsed } }
            : { shortId: { inArray: parsed } }),
        },
        columns: byId ? [...columns] : ["shortId", "title"],
      });
      return byId ? rows.map((r) => ref(r as Quest)) : rows.map(two);
    },
  });

  /**
   * Questline data for a single quest — the predecessor it depends on
   * (if any) and the quests that depend on it. Surfaces a "Blocked by"
   * badge and an "Unlocks" backlink in the UI; agents can read it via
   * `quest_get` (predecessor is `dependsOn_shortId`; dependents are
   * exposed there only in aggregate via separate calls).
   */
  /**
   * Everything the questline page needs, in one answer: whether this quest
   * belongs to an epic, and if it does not, the quests it is connected to.
   *
   * ## Why the two live on one call
   *
   * The page's whole job is a fork - a quest inside an epic is sent to that
   * epic's Flow tab, a quest outside one draws its own questline here - and
   * the fork is decided by data the client does not have. Answering it in a
   * second round trip would mean a page that renders, then navigates away.
   * When `epic` comes back set, `quests` is deliberately empty: the caller is
   * leaving, and building a component for it would be work thrown away.
   *
   * `epic` carries the per-project `number`, not the id, because that is what
   * the route is addressed by (`/epics/:epicNumber`). The quest row has only
   * `epicId`, so a client resolving this itself would need the epic list.
   *
   * ## Why the component is walked here
   *
   * "The quests connected to this one through `dependsOn`" is not a `WHERE`.
   * It is a graph walk, and the alternatives both cost more: walking it in
   * the browser needs the project's whole edge list shipped first (what the
   * retired `getDependencyGraph` did), and that edge list was too thin to
   * draw with - `Questline` reads `area` and `metadata`, so a second fetch
   * for the real rows followed.
   *
   * Two queries: the edge list to find the component, then the component's
   * rows in full. The first is deliberately `columns`-narrowed, since it is
   * read entirely to be thrown away.
   */
  getQuestline = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/quests/:shortId/questline",
    schema: {
      params: z.object({
        projectId: z.integer(),
        shortId: z.integer(),
      }),
      response: z.object({
        /**
         * Set when the quest belongs to an epic, which is the signal to open
         * that epic's Flow tab instead of drawing anything here.
         */
        epic: z
          .object({
            number: z.integer(),
            title: z.string(),
          })
          .optional(),
        /**
         * The connected `dependsOn` component containing this quest, the
         * quest itself included - so a quest with no relations comes back
         * alone rather than empty, and "no questline" stays distinguishable
         * from "could not read it".
         *
         * Empty when `epic` is set, and only then.
         */
        quests: z.array(questResourceSchema),
      }),
    },
    handler: async ({ params }) => {
      const focus = await this.quests.getOne({
        where: {
          projectId: { eq: params.projectId },
          shortId: { eq: params.shortId },
        },
      });

      if (focus.epicId != null) {
        const epic = await this.epics.findOne({
          where: { id: { eq: focus.epicId } },
        });
        // A missing epic row is not a reason to refuse: `quests.epicId` is a
        // real FK, so this is unreachable, and falling through to the
        // questline is a better answer than a 500 if it ever is not.
        if (epic) {
          return {
            epic: { number: epic.number, title: epic.title },
            quests: [],
          };
        }
      }

      const edges = await this.quests.findMany({
        where: { projectId: { eq: params.projectId } },
        columns: ["id", "dependsOn"],
      });

      const component = this.connectedQuests(edges, focus.id);

      // `inArray: []` throws, and cannot happen: `connectedQuests` always
      // returns at least the quest it started from.
      const rows = await this.quests.findMany({
        where: { id: { inArray: [...component] } },
      });

      return { quests: rows.map((row) => this.mapQuestToResource(row)) };
    },
  });

  /**
   * The ids reachable from `startId` through `dependsOn`, in either
   * direction, `startId` included.
   *
   * ⚠️ Undirected on purpose. What blocks a quest and what it unblocks are
   * both part of the questline the reader is looking at, and following only
   * the `dependsOn` direction would draw the chain above the quest while
   * hiding everything the quest itself unblocks.
   */
  protected connectedQuests(
    edges: Array<{ id: number; dependsOn?: number | null }>,
    startId: number,
  ): Set<number> {
    const neighbours = new Map<number, Set<number>>();
    const link = (from: number, to: number) => {
      const set = neighbours.get(from) ?? new Set<number>();
      set.add(to);
      neighbours.set(from, set);
    };

    for (const edge of edges) {
      if (edge.dependsOn == null) continue;
      link(edge.id, edge.dependsOn);
      link(edge.dependsOn, edge.id);
    }

    const seen = new Set<number>([startId]);
    const queue = [startId];
    while (queue.length > 0) {
      for (const next of neighbours.get(queue.shift()!) ?? []) {
        if (seen.has(next)) continue;
        seen.add(next);
        queue.push(next);
      }
    }

    return seen;
  }

  getQuestLine = $action({
    path: "/getQuestLine/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: z.object({
        predecessor: z
          .object({
            id: z.integer(),
            shortId: z.integer(),
            title: z.string(),
            completedAt: z.datetime().optional(),
            shelvedAt: z.datetime().optional(),
            draftAt: z.datetime().optional(),
          })
          .optional(),
        dependents: z.array(
          z.object({
            id: z.integer(),
            shortId: z.integer(),
            title: z.string(),
            completedAt: z.datetime().optional(),
            shelvedAt: z.datetime().optional(),
            draftAt: z.datetime().optional(),
          }),
        ),
      }),
    },
    handler: async ({ params }) => {
      const quest = this.owned.get<Quest>();

      const [predecessor, dependents] = await Promise.all([
        quest.dependsOn != null
          ? this.quests.findOne({
              where: { id: { eq: quest.dependsOn } },
            })
          : Promise.resolve(undefined),
        this.quests.findMany({
          where: { dependsOn: { eq: params.id } },
        }),
      ]);

      return {
        predecessor: predecessor
          ? {
              id: predecessor.id,
              shortId: predecessor.shortId,
              title: predecessor.title,
              completedAt: predecessor.completedAt,
              shelvedAt: predecessor.shelvedAt,
              draftAt: predecessor.draftAt,
            }
          : undefined,
        dependents: dependents.map((d) => ({
          id: d.id,
          shortId: d.shortId,
          title: d.title,
          completedAt: d.completedAt,
          shelvedAt: d.shelvedAt,
          draftAt: d.draftAt,
        })),
      };
    },
  });

  /**
   * Return the distinct set of tags used by any quest in a project —
   * fuel for chip autocomplete in the editor and the filter dropdown.
   * Mirrors `FolioController.listTags` but scope is project-level (tags
   * are a property of the project's quest taxonomy, not the user's).
   */
  listQuestTags = $action({
    path: "/listQuestTags",
    method: "GET",
    use: [this.ownsProjectFromQuery("quest:read")],
    description: "Return the distinct set of tags used in a project.",
    schema: {
      query: z.object({ projectId: z.integer() }),
      response: z.array(z.string()),
    },
    handler: async ({ query }) => {
      const t = this.quests.table;
      const statement =
        this.quests.provider.dialect === "sqlite"
          ? sql`SELECT DISTINCT je.value AS tag FROM ${t}, json_each(${t.tags}) AS je WHERE ${t.projectId} = ${query.projectId} AND ${t.deletedAt} IS NULL AND je.type = 'text'`
          : sql`SELECT DISTINCT tag_val.tag AS tag FROM ${t}, unnest(${t.tags}) AS tag_val(tag) WHERE ${t.projectId} = ${query.projectId} AND ${t.deletedAt} IS NULL AND tag_val.tag IS NOT NULL`;
      const rows = await this.quests.query(
        statement,
        z.object({ tag: z.string() }),
      );
      return rows.map((row) => row.tag).sort();
    },
  });

  /**
   * Hand a quest back to the backlog as "todo".
   *
   * A started quest loses its start and its assignee; an assigned quest
   * nobody started (a `todo` or draft one, #E196) loses its assignee, so a
   * planned quest goes back to the pool without a shelve or a reassign.
   *
   * `keepAssignee: true` clears only the start (`acceptedAt`, the board
   * column, the job stamp, the running timer) and keeps the assignee and
   * their reminder: "stop, back to `todo`, still mine". It is how a run
   * hands back a quest that was assigned to it before it started, and it is
   * refused on a quest that is not started. Gated by `quest:update`, as the
   * plain unassign: no separate right to reassign exists (#E196 review).
   *
   * Deliberately NOT behind the epic phase gate (epic #31), for the reason
   * `shelveQuest` is not: unassigning is the step before shelving, and both
   * move a quest toward resolution rather than opening work.
   */
  unassignQuest = $action({
    method: "POST",
    path: "/unassignQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      // A query, not a body: every existing caller posts no body, and a
      // body schema makes the server parse one.
      query: z.object({
        /**
         * Clear the start only and keep the assignee (#E196): the quest
         * goes back to `todo`, still theirs. Refused on a quest nobody
         * started.
         */
        keepAssignee: z.boolean().optional(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, query, user }) => {
      // `on_hold` is allowed. A held quest keeps its assignee, so handing it
      // back is a real thing to want, and unassigning does not touch
      // `heldAt`: the quest stays blocked and becomes unassigned, which is
      // exactly what happened. Shelving, by contrast, clears the hold too -
      // a quest that is out of scope is not waiting for anything - and says
      // so with its own `unheld` history event (#Q3546).
      const { quest } = this.getQuestForTransition("unassign", [
        "in_progress",
        "on_hold",
        "todo",
        "draft",
      ]);
      const ref = formatReference("quest", quest.shortId);

      // The status alone cannot stand in for the assignment: a held quest
      // reads "on_hold" whether or not anybody owns it, and a `todo` quest
      // may or may not carry an assignee (#E196). Without this, unassigning
      // a quest nobody owns would clear fields that are already empty and
      // write an "unassigned" event that never happened.
      if (!quest.acceptedBy && !quest.acceptedAt) {
        throw new BadRequestError(
          `Cannot unassign quest ${ref}: nobody is assigned to it.`,
        );
      }

      const at = this.dt.nowISOString();
      if (query.keepAssignee) {
        if (!quest.acceptedAt) {
          throw new BadRequestError(
            `Cannot stop quest ${ref}: it is not started. Unassign it without keepAssignee to free it.`,
          );
        }
        // The start goes, the assignee and their reminder stay.
        quest.acceptedAt = undefined;
        quest.agentJobId = undefined;
        quest.agentName = undefined;
        quest.kanbanColumn = undefined;
        const running = quest.timerSessions?.[quest.timerSessions.length - 1];
        if (running && !running.stoppedAt) running.stoppedAt = at;
        quest.history.push({ at, by: user.id, action: "stopped" });

        await this.quests.save(quest);
        await this.logQuest("unassign", quest, user, { keepAssignee: true });
        return this.mapQuestToResource(quest);
      }

      quest.acceptedAt = undefined;
      quest.acceptedBy = undefined;
      // Nobody works it now, a job no more than a person (#Q4350).
      quest.agentJobId = undefined;
      quest.agentName = undefined;
      quest.kanbanColumn = undefined;
      // Reminders are tied to the assignee — clear when the quest is
      // unassigned so the sweep doesn't keep emailing an absent owner.
      quest.reminderInterval = undefined;
      quest.reminderNextAt = undefined;
      quest.history.push({ at, by: user.id, action: "unassigned" });

      await this.quests.save(quest);
      await this.logQuest("unassign", quest, user);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Set a quest aside as out of scope without deleting it. Shelved quests
   * drop out of the default quest list and out of progress/stats
   * denominators — the backlog stops showing work nobody intends to do
   * right now, but the idea survives.
   *
   * An accepted or held quest is shelved in the same step (#Q3546): it is
   * handed back first, exactly as `unassignQuest` and `unholdQuest` would,
   * with its running timer stopped, and then shelved, in one write whose
   * history keeps every move (`unheld`, `unassigned`, `shelved`). Making the
   * caller unassign first was meant to keep that clearing explicit; in
   * practice it was a refusal toast on the row menu for a move nobody
   * misreads, since a quest out of scope has nobody working it. A hold is
   * lifted the same way rather than refused, as the epic shelve already did
   * (#E78): a quest set aside is not waiting for anything.
   *
   * Deliberately NOT behind the epic phase gate (epic #31). Shelving moves
   * a quest toward resolution, and it is the only exit for a `todo` quest
   * sitting in a completed epic from before that rule existed.
   *
   * Shelving the last open quest of an in-progress epic completes the epic
   * (#Q2223): shelving is the epic-level equivalent of waiving an objective.
   */
  shelveQuest = $action({
    method: "POST",
    path: "/shelveQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) => {
      // "shelved" is allowed so re-shelving stays idempotent below.
      const { quest } = this.getQuestForTransition("shelve", [
        "draft",
        "todo",
        "in_progress",
        "on_hold",
        "shelved",
      ]);

      if (quest.shelvedAt) {
        // A retried shelve converges: the epic move its first attempt may
        // have failed to make is made now (#Q2547).
        await this.epicWorkflow.completeIfResolved(quest, user);
        return this.mapQuestToResource(quest);
      }

      // The write is `QuestShelvingService`, shared with the epic shelve
      // (#E78), so both shelve a quest the same way: handed back to `todo`
      // in memory, then saved once with every history event.
      this.shelving.release(quest, user);
      await this.shelving.shelve(quest, user);
      // After the save, so the count sees this quest resolved.
      await this.epicWorkflow.completeIfResolved(quest, user);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Bring a shelved quest back into the backlog as "todo".
   */
  unshelveQuest = $action({
    method: "POST",
    path: "/unshelveQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) => {
      const { quest } = this.getQuestForTransition("unshelve", ["shelved"]);
      // Re-opening work inside a completed epic is refused; unshelving
      // inside a draft or ready one is allowed, since that edits an open
      // plan, and it starts nothing.
      await this.epicWorkflow.assertQuestWorkable(quest, "unshelve");

      await this.shelving.unshelve(quest, user);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Block a quest on something outside itself, with a reason.
   *
   * `dependsOn` already covers "waiting on another quest" and nothing else.
   * This covers the rest of what actually stalls work: an unanswered
   * question, a credential somebody else holds, a decision, a deploy window.
   *
   * **Reachable from `todo` and from `in_progress`**, and neither is a special
   * case: `heldAt` sits above `acceptedAt` in the derived status, so a held
   * quest keeps its assignee, its kanban column, its timer and its reminder,
   * and `unholdQuest` gives all of them back by clearing two columns.
   * Nothing records where the hold came from because nothing needs to.
   *
   * **The reason is required, and it is posted as a comment** rather than
   * stored on the quest. That is the feature, not plumbing: the Discussion is
   * where the conversation already is, and routing through it means an
   * `@handle` in the reason reaches that person's inbox through
   * `MentionNotifier` with no notification code of its own. A `heldReason`
   * column would be a second copy of the same sentence, drifting from the
   * thread the moment anyone replies.
   *
   * ⚠️ **The assignee is not notified.** Holding somebody's quest is not by
   * itself a message to them; mention them in the reason if it is. Adding a
   * second, implicit notification path here would make the explicit one
   * unreadable.
   *
   * Deliberately NOT behind the epic phase gate, for the reason
   * `shelveQuest` and `unassignQuest` are not: a hold moves a quest away from
   * work. `unholdQuest` IS gated, because it moves one back toward it.
   */
  holdQuest = $action({
    method: "POST",
    path: "/holdQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        /**
         * Why this quest is blocked, and what would unblock it. Posted to
         * the quest's Discussion as a comment authored by whoever held it,
         * so `@handle` works here exactly as it does in the composer.
         */
        reason: z.string().min(1).meta({ size: "rich" }),
        /**
         * Set by `QuestTools.quest_hold` and by nothing else: an agent wrote
         * `reason`, over MCP, as the key's owner. It only lets a self-mention
         * in the reason reach that owner (#Q2348). It is never stored: the
         * hold comment still carries no `source`, for the reason given below.
         */
        agent: z.boolean().optional(),
        /**
         * When the hold lifts on its own (#Q4408): the hourly sweep puts the
         * quest back in To do once this has passed, and notes it in the
         * discussion. Must be in the future. Without it the hold waits for
         * somebody to lift it.
         */
        until: z.datetime().optional(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) => {
      // "on_hold" is allowed through the generic guard so the refusal below is
      // the one that fires. Without it `getQuestForTransition` answers with
      // its own hold-specific message, which reads "Lift the hold first,
      // then hold it." for this verb and only this verb. Same shape as
      // `shelveQuest` allowing "shelved" so its own branch can answer.
      const { quest, project } = this.getQuestForTransition("hold", [
        "todo",
        "in_progress",
        "on_hold",
        "draft",
      ]);
      // A draft is not waiting on anything: it is not ready (#E178). Refused
      // on `draftAt`, as accept is.
      if (quest.draftAt) {
        this.drafts.assertNotDraft(
          quest,
          await this.epicWorkflow.epicOf(quest),
          "hold",
        );
      }

      // Not idempotent, unlike `shelveQuest`, and the difference is the
      // argument. Shelving takes none, so a second shelve can return the
      // row unchanged and lose nothing. Holding carries a reason somebody
      // just typed, and silently discarding it is worse than a refusal that
      // says what to do. Changing why a quest is held is a comment on the
      // thread, or an unhold and a fresh hold.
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
      quest.history.push({
        at,
        by: user.id,
        action: "held",
      });

      // No `source`: that column's semantic is "a machine wrote this", and
      // whoever clicked Hold did not. Over MCP the same is true — the
      // session user IS the account holding the key, and `quest_hold` is a
      // hold, not a comment posted by an agent in its own voice.
      //
      // The reason IS the hold's content, so the hold and its comment commit
      // in one transaction (#Q5327): if the comment fails, the hold rolls back.
      await this.database.transactional(async () => {
        await this.questEvents.held(quest, project, user.id);
        await this.comments.add({
          type: PlanCommentSubjects.QUEST,
          projectId: quest.projectId,
          subjectId: quest.id,
          authorId: user.id,
          body: body.reason,
        });
      });

      // The comment keeps no `source`, but the mention pass still needs to
      // know an agent wrote the reason: "waiting on @owner to pick X" is the
      // case where reaching the owner matters most.
      await this.mentions.notify({
        subject: this.questMentionSubject(quest, project),
        authorId: user.id,
        body: body.reason,
        agent: body.agent ? {} : undefined,
      });

      await this.logQuest("hold", quest, user);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Lift a hold. No reason, no conditions: whatever the quest was waiting
   * for either arrived or stopped mattering, and making somebody justify
   * that is how holds stop being lifted.
   *
   * Behind the epic phase gate, like `unshelveQuest` and for the same
   * reason: this returns a quest to workable.
   */
  unholdQuest = $action({
    method: "POST",
    path: "/unholdQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) => {
      const { quest } = this.getQuestForTransition("unhold", ["on_hold"]);
      await this.epicWorkflow.assertQuestWorkable(quest, "unhold");

      quest.heldAt = undefined;
      quest.heldBy = undefined;
      quest.heldUntil = undefined;
      quest.history.push({
        at: this.dt.nowISOString(),
        by: user.id,
        action: "unheld",
      });

      await this.quests.save(quest);
      await this.logQuest("unhold", quest, user);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Mark landed (#Q5099, review 27): a member clears a quest's `landing`
   * when its work shipped another way, or its pull request was dropped and
   * the work kept. Its pull request is left alone; its epic completes once
   * none of its quests is landing. Refused to job keys, a chat agent's
   * included: no agent goes round the landing job.
   */
  markQuestLanded = $action({
    method: "POST",
    path: "/markQuestLanded/:id",
    use: [this.ownsQuest("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) => {
      const quest = this.owned.get<Quest>();
      await this.landing.markLanded({ quest }, user);
      await this.logQuest("landed", quest, user);
      return this.mapQuestToResource(await this.quests.getById(params.id));
    },
  });

  /**
   * Mark a loose `todo` quest draft: specified, not ready to be taken
   * (#E178). Only from `todo`: an accepted, held, shelved or completed
   * quest is refused, and a quest filed under an epic too, since its
   * epic's status decides.
   *
   * A signal, not a permission: whoever may update the quest may mark it.
   */
  draftQuest = $action({
    method: "POST",
    path: "/draftQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) => {
      const quest = this.owned.get<Quest>();
      this.drafts.assertLoose(
        quest,
        await this.epicWorkflow.epicOf(quest),
        "draft",
      );
      const status = this.questMapper.questStatus(quest);
      // A retry converges.
      if (status === "draft") return this.mapQuestToResource(quest);
      if (status !== "todo") {
        throw new BadRequestError(
          `Cannot mark quest ${formatReference("quest", quest.shortId)} draft: it is "${status}". Only a to-do quest nobody has taken can go back to draft.`,
        );
      }

      await this.drafts.draft(quest, user);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Mark a loose draft ready: it becomes `todo`, and `readyAt` is stamped
   * (#E178). Only from `draft`; a quest filed under an epic is refused,
   * since its epic's status decides. A shelved draft is unshelved first.
   */
  readyQuest = $action({
    method: "POST",
    path: "/readyQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ user }) => {
      const quest = this.owned.get<Quest>();
      this.drafts.assertLoose(
        quest,
        await this.epicWorkflow.epicOf(quest),
        "ready",
      );
      const status = this.questMapper.questStatus(quest);
      if (status !== "draft") {
        if (status === "todo" && !quest.draftAt) {
          // Already ready: a retry converges.
          return this.mapQuestToResource(quest);
        }
        throw new BadRequestError(
          quest.draftAt
            ? `Cannot mark quest ${formatReference("quest", quest.shortId)} ready: it is "${status}". Unshelve it first, then mark it ready.`
            : `Cannot mark quest ${formatReference("quest", quest.shortId)} ready: it is "${status}", not a draft.`,
        );
      }

      await this.drafts.ready(quest, user);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Where a mention posted from this controller points, and what it is
   * called.
   *
   * The same shape `QuestCommentController.mentionSubject` builds, and
   * deliberately a second small implementation rather than a shared one:
   * both are four lines over rows each already holds, and the alternative
   * is a service whose whole job is reading two fields off a project.
   *
   * `project-<id>` is the documented fallback when a title derives no slug,
   * and it is what `ProjectSlugService` writes; a link built without it
   * would read `/undefined/quests/402`.
   */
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

  acceptQuest = $action({
    method: "POST",
    path: "/acceptQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) => {
      // "shelved" is allowed on purpose — see the un-shelving branch below.
      // "draft" is allowed through the generic guard so the epic's refusal
      // runs first, then the draft's own (#E178 review, item 8).
      const { quest, project } = this.getQuestForTransition("accept", [
        "todo",
        "shelved",
        "draft",
      ]);

      // A quest assigned to somebody else is theirs to start (#E196, review
      // item 1). Taking it over is explicit: assign it to yourself, then
      // accept. A job's key acts as the account that started the job, so
      // this, with `assignQuest` refusing a job's key the takeover, is what
      // keeps a run off a person's quest.
      if (quest.acceptedBy && quest.acceptedBy !== user.id) {
        throw new BadRequestError(
          await this.assignedElsewhereSentence(quest, quest.acceptedBy),
        );
      }

      // Epic phase gate (epic #31), BEFORE the questline gate: a quest can
      // be accepted only while its epic is ready or in progress, and a ready
      // epic's predecessor must be completed, since this accept is what
      // starts it.
      //
      // The epic and the predecessor are read together, and the epic once
      // for both of its rules (#Q2637); the refusals keep their order.
      const [epic, predecessor] = await Promise.all([
        this.epicWorkflow.epicOf(quest),
        quest.dependsOn != null
          ? this.quests.findOne({ where: { id: { eq: quest.dependsOn } } })
          : undefined,
      ]);
      await this.epicWorkflow.assertQuestWorkable(
        quest,
        "accept",
        epic ?? null,
      );
      // On `draftAt`, not the status: a shelved draft reads `shelved`, and
      // the implicit unshelve below would otherwise accept it.
      this.drafts.assertNotDraft(quest, epic, "accept");

      // Questline gate (Lore #32): refuse to accept while a non-null
      // predecessor is still in flight. The dependent quest stays
      // visible in the "todo" lane: the UI flips its badge to
      // "Unblocked" once the predecessor completes.
      if (quest.dependsOn != null) {
        if (predecessor && !predecessor.completedAt) {
          // A draft predecessor is named as one (#Q4380): its epic is read
          // only then, to say who marks it ready.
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

      quest.acceptedAt = this.dt.nowISOString();
      quest.acceptedBy = user.id;
      // The agent job whose key accepts it, if one does (#Q4350): a
      // member's accept stamps nothing.
      const stamp = await this.jobStamp.callerAgent();
      quest.agentJobId = stamp.jobId;
      quest.agentName = stamp.agent;
      // The job that worked it (#Q4433): set by a job's key only, never
      // cleared, so a member's accept keeps the job that last held it.
      if (stamp.jobId) quest.workedByJobId = stamp.jobId;
      // Accepting is a stronger signal than shelving: pick up a shelved
      // quest and it simply comes back off the shelf, rather than erroring
      // out and demanding an explicit unshelve first.
      if (quest.shelvedAt) {
        quest.shelvedAt = undefined;
        quest.shelvedBy = undefined;
        quest.history.push({
          at: this.dt.nowISOString(),
          by: user.id,
          action: "unshelved",
        });
      }
      // Drop the freshly-accepted quest into the board's first configured
      // sub-column so it has a place to live on it.
      quest.kanbanColumn = project.kanbanColumns?.[0];
      quest.history.push({
        at: this.dt.nowISOString(),
        by: user.id,
        action: "assigned",
      });

      await this.questEvents.assigned(quest, project, user.id);
      // The audit and the epic's start together (#Q2637): neither reads the
      // other. The audit is best effort; the start is one guarded statement,
      // healed by `EpicWorkflowService.sweep` if it fails, and a failure
      // fails the action after the accept landed, as it did before.
      //
      // The first accepted quest of a ready epic starts it (#Q2223). After
      // the save, so a refusal above never leaves an epic started with
      // nothing accepted in it.
      const [, cascade] = await Promise.all([
        this.logQuest("accept", quest, user),
        this.epicWorkflow.startIfReady(quest, user, epic ?? null),
      ]);
      return this.mapQuestToResource(await this.afterCascade(quest, cascade));
    },
  });

  /**
   * The quest as the database now holds it, when starting its epic carried
   * the project's default release down onto it.
   *
   * `startIfReady` writes that release onto every quest of the epic that
   * named none, the one just accepted included, so the row in hand is stale
   * by exactly that column. One re-read, and only when something moved.
   */
  protected async afterCascade(
    quest: Quest,
    cascade: ReleaseCascade | undefined,
  ): Promise<Quest> {
    if (!cascade || cascade.moved === 0) return quest;
    return await this.quests.getById(quest.id);
  }

  /**
   * Hand a quest to a member, the caller included: set its assignee only.
   *
   * Assigning and starting are two facts since #E196. Assigning names who
   * owns the quest; `acceptQuest` starts it, and is the one gated step
   * (`dependsOn`, the epic phase, drafts). So, here:
   *
   * - a `todo` quest stays `todo`, assigned: no `acceptedAt`, no
   *   `kanbanColumn` (a sub-column belongs to In progress only);
   * - a draft stays a draft, assigned (review item 2);
   * - a shelved quest comes back to `todo`, assigned, not started;
   * - an `in_progress` quest is reassigned: its start is kept and its
   *   running timer stopped;
   * - whatever `dependsOn` says, and it never starts the quest's epic:
   *   `assign` is a plan-only verb of `assertQuestWorkable`, refused only
   *   in a shelved or completed epic.
   *
   * Membership-gated on BOTH sides, the caller through `ownsQuestForWork`
   * and the target through the rank check, so a quest cannot be parked on
   * somebody who cannot work it.
   */
  assignQuest = $action({
    method: "POST",
    path: "/assignQuest/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        userId: z.uuid(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const { quest, project } = this.getQuestForTransition("assign", [
        "todo",
        "shelved",
        "in_progress",
        "draft",
      ]);

      // Refused only in a shelved or completed epic: assigning starts
      // nothing, so a draft or ready epic allows it (#E196).
      await this.epicWorkflow.assertQuestWorkable(quest, "assign");

      // The assignee must be able to work the quest: membership alone is
      // not enough, since anyone can join an open project as a viewer
      // (#Q3648).
      if (
        !(await this.security.holds(
          quest.projectId,
          body.userId,
          "quest:update",
        ))
      ) {
        throw new BadRequestError(
          "Cannot assign quest: that user is not a member of this project whose rank can work on quests (quest:update).",
        );
      }

      const previous = quest.acceptedBy;
      // An agent run acts as the member who started its job: it never
      // takes or moves a quest assigned to somebody else (#E196). Without
      // this, its key could assign the quest to itself and then accept it,
      // and the accept refusal would hold nothing.
      if (previous && previous !== user.id) {
        const caller = await this.jobStamp.callerAgent();
        if (caller.jobId) {
          throw new ForbiddenError(
            `Cannot assign quest ${formatReference("quest", quest.shortId)}: it is assigned to ${await this.assigneeLabel(previous)}, and an agent run never takes or moves a person's quest. Leave it to them.`,
          );
        }
      }
      if (previous === body.userId && !quest.shelvedAt) {
        // Already theirs. Returning the quest unchanged rather than
        // writing a second `assigned` row keeps the history readable.
        return this.mapQuestToResource(quest);
      }

      const at = this.dt.nowISOString();
      const started = !!quest.acceptedAt;

      // A running timer belongs to whoever was working, and a session
      // carries no user of its own: leaving it open would bill the new
      // assignee for the old one's time, in one unsplittable span.
      const running = quest.timerSessions?.[quest.timerSessions.length - 1];
      if (running && !running.stoppedAt) {
        running.stoppedAt = at;
      }

      // Reminders are a per-user nudge (`setQuestReminder` is gated on
      // `acceptedBy === user.id`), so they do not travel with the quest.
      // Same reasoning `unassignQuest` already applies: the alternative is
      // emailing somebody about work that is no longer theirs.
      quest.reminderInterval = undefined;
      quest.reminderNextAt = undefined;

      quest.acceptedBy = body.userId;
      if (started) {
        // Reassigned while in progress: the job that held it, if any, no
        // longer does, unless a job's key is the one assigning (#Q4350).
        const stamp = await this.jobStamp.callerAgent();
        quest.agentJobId = stamp.jobId;
        quest.agentName = stamp.agent;
        // As on accept (#Q4433): only a job's key sets it.
        if (stamp.jobId) quest.workedByJobId = stamp.jobId;
      } else {
        // Not started: nobody, a job no more than a person, works it yet.
        quest.agentJobId = undefined;
        quest.agentName = undefined;
      }
      // Coming off the shelf, as `todo`, assigned and not started.
      if (quest.shelvedAt) {
        quest.shelvedAt = undefined;
        quest.shelvedBy = undefined;
        quest.shelvedWithEpic = undefined;
        quest.history.push({ at, by: user.id, action: "unshelved" });
      }

      quest.history.push({
        at,
        by: user.id,
        action: "assigned",
        // Names the recipient, so the feed reads "X assigned this to Y"
        // rather than the "X took this" that a self-accept writes.
        targetUserId: body.userId,
        // An assign of a quest not in progress starts nothing (#E196): the
        // flow reports open no In progress interval on it.
        ...(started ? {} : { started: false }),
      });

      await this.questEvents.assigned(quest, project, user.id);
      await this.logQuest("assign", quest, user, { assigneeId: body.userId });
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * `acceptQuest`'s refusal of a quest assigned to somebody else (#E196):
   * it names the assignee and the takeover route.
   */
  protected async assignedElsewhereSentence(
    quest: Pick<Quest, "shortId">,
    assigneeId: string,
  ): Promise<string> {
    return `Cannot accept quest ${formatReference("quest", quest.shortId)}: it is assigned to ${await this.assigneeLabel(assigneeId)}, and only its assignee starts it. To take it over, assign it to yourself first (quest_assign, or lore quest assign), then accept it.`;
  }

  /**
   * An assignee as a refusal names them: their name, then their handle.
   */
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

  setQuestKanbanColumn = $action({
    method: "POST",
    path: "/setQuestKanbanColumn/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        kanbanColumn: z.string(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const { quest, project } = this.getQuestForTransition("move", [
        "in_progress",
      ]);
      const columns = project.kanbanColumns ?? [];
      if (!columns.includes(body.kanbanColumn)) {
        throw new BadRequestError("Unknown kanban column for this project.");
      }
      const moved = quest.kanbanColumn !== body.kanbanColumn;
      quest.kanbanColumn = body.kanbanColumn;
      if (moved) {
        // Stamped so card aging has an honest clock. `updatedAt` is not one:
        // it moves on every edit, so a card being discussed would look
        // freshly moved and a stalled one with a typo fix would look tended.
        quest.history.push({
          at: this.dt.nowISOString(),
          by: user.id,
          action: "moved",
          column: body.kanbanColumn,
        });
      }
      await this.quests.save(quest);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Configure (or clear) the periodic reminder for an assigned quest,
   * started or not (#E196): the assignee of a todo quest may set one too.
   * Only the assignee can set their own reminder — it's a per-user
   * nudge, not a project-wide notification. `interval: null` clears
   * any existing reminder; passing a preset schedules the next send
   * at `now + REMINDER_INTERVAL_MS[interval]`, and the hourly reminder
   * check (#Q3893) sends it and advances from there.
   */
  setQuestReminder = $action({
    method: "POST",
    path: "/setQuestReminder/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        interval: z
          .enum(REMINDER_INTERVAL_VALUES)
          .meta({ mode: "text" })
          .nullable(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const { quest, project } = this.getQuestForTransition(
        "set a reminder on",
        ["todo", "in_progress"],
      );

      if (quest.acceptedBy !== user.id) {
        throw new ForbiddenError(
          "Only the quest's assignee can set its reminder",
        );
      }

      // Reminders are an owner-controlled option inside Work. Disabling
      // (interval=null) is always allowed so a project that turned the option
      // off can still clear pre-existing reminders.
      // The `use:` gate above already refuses a project without Work, so this
      // only has to answer for the option.
      if (
        body.interval != null &&
        !this.security.capabilityOption(
          await this.security.capabilitiesOf(project.id),
          "plan",
          "reminder",
        )
      ) {
        throw new ForbiddenError(
          "Quest Reminder is disabled for this project.",
        );
      }

      if (body.interval == null) {
        quest.reminderInterval = undefined;
        quest.reminderNextAt = undefined;
      } else {
        quest.reminderInterval = body.interval;
        quest.reminderNextAt = new Date(
          this.dt.nowMillis() + REMINDER_INTERVAL_MS[body.interval],
        ).toISOString();
      }
      await this.quests.save(quest);
      return this.mapQuestToResource(quest);
    },
  });

  /**
   * Put a finished quest in the project's default release, if it is in no
   * release at all and there is one.
   *
   * ## ⚠️ The condition is the EFFECTIVE release, not the column
   *
   * `quest.releaseId IS NULL` does **not** mean "this quest has no release".
   * Per `ReleaseContentService.contentsOf`, a quest with a null `releaseId`
   * inside an epic attached to `1.0.0` **is in** `1.0.0`: the null is
   * precisely what lets it inherit, and an explicit id is what overrides its
   * epic's. Writing the default onto such a quest silently moves it out of
   * `1.0.0`, dropping a line from that release's changelog and a unit from
   * its progress bar - the exact dishonesty the frozen-changelog design
   * exists to prevent, arriving by a side door.
   *
   * So the epic is read too, whenever there is one. One extra query on a
   * completion, and non-negotiable.
   *
   * ⚠️ Rarer than it looks, and still mandatory. `ReleaseCascadeService`
   * writes an epic's release down onto its quests when the epic gains one,
   * when a quest joins one, and when the epic starts, so most quests
   * inside a release-bearing epic carry an explicit `releaseId` and never
   * reach the second branch at all. The null-inheritance case survives for
   * rows written before that service, and for any quest whose cascade was
   * refused.
   *
   * ## No epic guard, and that was weighed
   *
   * The alternative was to attach only when `epicId IS NULL`, so an epic's
   * work could never scatter into a release the epic is not in. Rejected on
   * 2026-09-09: a quest inside an epic that names no release still lands in
   * the default, and shows there as loose work while its epic shows nowhere.
   * That is the accepted cost of the start firing only once - an epic
   * started before a default existed keeps stamping its quests one at a time,
   * forever. The quests land somewhere, which is the point of the feature,
   * and the release page is honest about them being loose.
   *
   * ## The move is visible
   *
   * `completeQuest` writes no history entry of its own - the feed's completed
   * row is derived from `completedAt` - so this pushes one, in the same
   * `changes: [{ field: "release", … }]` shape `updateQuestById` writes and
   * `questDiscussionEntries` renders. The feed therefore reads identically
   * whether a human moved the quest or the default caught it. There is no
   * `from`, because this branch only runs when the quest named nothing.
   *
   * A quest turning up in a changelog nobody put it in is not acceptable in
   * a model this much of which rests on the changelog being honest.
   */
  protected async attachToDefaultRelease(
    quest: Quest,
    userId: string,
    now: string,
    epic: Pick<Epic, "releaseId"> | undefined,
    openDefault: Promise<Release | undefined>,
  ): Promise<void> {
    if (quest.releaseId != null) return;
    if (epic?.releaseId != null) return;

    // Read by the caller beside the epic, before it is known to be needed
    // (#Q2637): `openDefault` never throws, and one statement too many costs
    // less than a round trip on D1.
    const fallback = await openDefault;
    if (!fallback) return;

    quest.releaseId = fallback.id;
    quest.history = [
      ...quest.history,
      {
        at: now,
        by: userId,
        action: "updated",
        changes: [
          {
            field: "release",
            // The tag, never the id: `diffQuest` names releases the same way,
            // and an id says nothing to a reader.
            to: fallback.tag ?? String(fallback.number),
          },
        ],
      },
    ];
  }

  completeQuest = $action({
    method: "POST",
    path: "/completeQuest/:id",
    // No transaction (D1 has none): two concurrent completions both pass the
    // `completedAt IS NULL` read, and the second `save()` answers 409 on the
    // version the first one bumped.
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        /**
         * Optional summary of what was actually done to close the quest.
         * Stored on the quest row, surfaced in the UI completed-state and
         * exposed to LLM agents via MCP. Write-once: only persisted on the
         * accepted → completed transition.
         */
        message: z.string().meta({ size: "rich" }).optional(),
        /**
         * Objectives being closed WITHOUT having been done, each with the
         * reason. They stay unticked and carry the reason on the record.
         *
         * Half the objectives on a real quest are manual ("walk the plateau
         * in the live adventure"), and the all-ticked gate used to leave two
         * options: tick a box for work you did not do, or leave a finished
         * quest open. A false tick is the worse of the two, because nothing
         * downstream can tell it from a real one.
         *
         * Only accepted here, never on `updateQuest`: waiving is part of
         * closing, and a reason written at the moment of skipping says more
         * than any up-front classification of the objective could.
         */
        waive: z
          .array(
            z.object({
              objectiveId: z.integer().min(0),
              reason: z.string().min(1),
            }),
          )
          .optional(),
        /**
         * What shipped. Closing a quest and recording the commits is the
         * call the caller is already making, so this is the natural place
         * for it; `addQuestCommit` covers the sha that only turns up after
         * the merge.
         */
        commits: z.array(this.commitInputSchema).optional(),
        /**
         * What working the quest cost (#E212), one entry per model: the
         * shortcut for `addQuestUsage` at the close. Checked, and refused
         * to an agent job's key, before anything is written.
         */
        usage: z.array(questUsageInputSchema).max(20).optional(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const { quest } = this.getQuestForTransition("complete", ["in_progress"]);
      if (body?.usage?.length) {
        await this.usage.refuseJobKey(user);
        for (const entry of body.usage) this.usage.valuesOf(entry);
      }
      // The epic, read ONCE for every rule below (#Q2637), and beside it the
      // default release the completion may land in.
      const [epic, openDefault] = await Promise.all([
        this.epicWorkflow.epicOf(quest),
        quest.releaseId == null
          ? this.defaults.openDefault(quest.projectId)
          : undefined,
      ]);
      // Mostly settled by the accept already: a quest is accepted only in a
      // ready or in-progress epic, and a completed epic has no accepted
      // quest. Rows that pre-date epic #31 can still be here, and the
      // refusal has to be right for them too.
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
        waivedEvents.push({
          at: now,
          by: user.id,
          action: "objective_waived",
          objectiveId: target.id,
        });
      }

      // Ticked or waived closes an objective; anything else still blocks.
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
        quest.commits = this.appendCommits(
          quest.commits,
          body.commits,
          user.id,
          now,
        );
      }

      // The project's DEFAULT release catches a quest nobody filed anywhere
      // (#E48). Best effort, never fatal: a quest that will not close because
      // of a planning convenience is a worse bug than a missed attachment,
      // which is why this reads the row and branches rather than going
      // through `ReleaseAttachmentService.resolve`, which throws by design.
      await this.attachToDefaultRelease(
        quest,
        user.id,
        now,
        epic,
        Promise.resolve(openDefault),
      );

      // Landing (#Q5099): a quest carrying an open or draft pull request,
      // its own or else its epic's, a job's or a person's, completes with
      // `landingAt` beside `completedAt`; the merge clears it.
      if (await this.landing.landsOnComplete(quest, epic)) {
        quest.landingAt = now;
      }
      quest.completedAt = now;
      quest.completedBy = user.id;
      quest.agentJobId = undefined;
      quest.agentName = undefined;
      quest.kanbanColumn = undefined;
      // Reminders auto-stop when the quest is done (see Lore #42).
      quest.reminderInterval = undefined;
      quest.reminderNextAt = undefined;
      const message = body?.message?.trim();
      const textChanged = !!message && message !== quest.completionMessage;
      if (message) {
        quest.completionMessage = message;
        quest.completionMessageUpdatedAt = now;
        // Embedded editor images become quest attachments so every
        // member can read them (see mergeEmbeddedAttachments); only the
        // caller's own uploads qualify, like everywhere else.
        quest.attachments = await this.withOwnEmbedded(
          quest.attachments,
          this.questService.mergeEmbeddedAttachments(
            [message],
            quest.attachments,
          ),
          user,
        );
      }

      await this.eventSources.completeQuest(
        quest,
        this.owned.authority<Project>(),
      );
      for (const entry of body?.usage ?? []) {
        await this.usage.add(quest, entry, user);
      }

      // The tail, concurrently (#Q2637): none of the three reads what
      // another writes. What a failure halfway leaves behind is what the
      // sequence always left on D1, which rolls nothing back:
      // - the link sync is best effort, and only runs when the completion
      //   message changed the text it reads; a failure leaves the quest's
      //   mentions as they were, re-synced by its next text edit;
      // - the audit is best effort (`LoreAuditService.record`);
      // - the epic moves are each one guarded statement, so a failure leaves
      //   a ready epic unstarted or an in-progress one with no open quest,
      //   both healed by `EpicWorkflowService.sweep`. A thrown move fails
      //   the action after the quest completed, as it did before.
      await Promise.all([
        textChanged
          ? this.bestEffort.run("completeQuest: link sync failed", () =>
              this.syncQuestLinks(quest),
            )
          : undefined,
        this.logQuest("complete", quest, user),
        // The quest's build workspace on the Agent hosts that ran it
        // (#Q4218), best effort: a clone left behind is disk, not data.
        this.bestEffort.run("completeQuest: workspace removal failed", () =>
          this.hostJobs.removeWorkspaces(quest.projectId, `q${quest.shortId}`),
        ),
        // The epic's two automatic moves (#Q2223), after the save so both
        // see this quest completed. The first only fires for a quest
        // accepted in a ready epic before that epic could start, which only
        // old rows do; the second completes an in-progress epic whose last
        // open quest this was. In order: a ready epic the first one starts
        // is re-read by the second, which then sees it in progress.
        (async () => {
          await this.epicWorkflow.startIfReady(quest, user, epic ?? null);
          await this.epicWorkflow.completeIfResolved(
            quest,
            user,
            epic?.status === "ready" ? undefined : (epic ?? null),
            this.owned.authority<Project>(),
          );
        })(),
      ]);

      return this.mapQuestToResource(quest);
    },
  });

  getQuestById = $action({
    path: "/getQuestById/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async () => this.mapQuestToResource(this.owned.get<Quest>()),
  });

  getQuestByShortId = $action({
    method: "GET",
    use: [this.ownsProject("quest:read")],
    path: "/projects/:projectId/quests/:shortId",
    schema: {
      params: z.object({
        projectId: z.integer(),
        shortId: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params }) => {
      const quest = await this.quests.getOne({
        where: {
          projectId: { eq: params.projectId },
          shortId: { eq: params.shortId },
        },
      });

      return this.mapQuestToResource(quest);
    },
  });

  updateQuestById = $action({
    method: "POST",
    path: "/updateQuestById/:id",
    // The `expectedUpdatedAt` check is a read followed by a write. What
    // closes the window between them is the write, not a transaction (D1
    // has none): it goes through `save()` on the row the gate read, so a
    // write landing in between answers 409 on the version (#Q2546).
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: quests.schema
        .pick({
          title: true,
          description: true,
          area: true,
          priority: true,
          size: true,
          objectives: true,
          attachments: true,
          completionMessage: true,
          tags: true,
        })
        .partial()
        .extend({
          // An objective may arrive without its `id` (a row the editor just
          // added); `ensureObjectiveIds` gives it one before the write.
          objectives: z
            .array(
              quests.schema.shape.objectives.element.extend({
                id: z.integer().min(0).optional(),
              }),
            )
            .optional(),
          // `dependsOn` is special-cased: `null` clears the link, integer
          // sets it. Picking from the entity schema would emit
          // `optional<integer>` only, dropping the explicit-clear path.
          dependsOn: z.integer().nullable().optional(),
          /**
           * The release this quest ships in. `null` detaches it.
           *
           * Same three-way shape as `dependsOn`: picking it from the entity
           * schema would emit `optional<integer>` only, and there would be no
           * way to take a quest back out of a release.
           */
          releaseId: z.integer().nullable().optional(),
          // `feedbackId` links this quest back to an accepted feedback item
          // (what the feedback inbox's "linked quests" reads). `null` clears
          // the link; integer sets it. Owner-only + accepted-feedback checks
          // in the handler, mirroring `createQuest`.
          feedbackId: z.integer().nullable().optional(),
          // Optional time estimate (minutes). `null` clears the column,
          // integer sets it; the generic `patch = { ...body }` spread below
          // applies it as-is (set / clear / leave-unchanged).
          estimateMinutes: z.integer().min(1).nullable().optional(),
          // Optional deadline. Same three-way shape as `estimateMinutes`:
          // `null` clears the column, a datetime sets it, omitted leaves it
          // alone. Picking from the entity schema would collapse that to
          // set-or-leave and there would be no way to remove a due date.
          dueAt: z.datetime().nullable().optional(),
          // Overrides the bare `z.string()` picked from `quests.schema` —
          // mirrors `areas.name`'s `.max(48)` so a too-long area is a clean
          // 400 from THIS schema, not a 500 thrown out of `ensureArea`.
          area: z.string().max(48).optional(),
          /**
           * Optimistic concurrency, opt-in: the `updatedAt` the caller last
           * read. If the row has moved since, the update is refused with a
           * 409 instead of quietly overwriting whatever the other writer
           * put there.
           *
           * Never required. Two writers on one project is a when, not an
           * if, but a caller that deliberately wants last-write-wins is
           * still allowed to omit this, and every existing client does.
           */
          expectedUpdatedAt: z.datetime().optional(),
          expectedVersion: z.integer().nonnegative().optional(),
        }),
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const quest = this.owned.get<Quest>();
      const project = this.owned.authority<Project>();

      // Narrower than the gate above, and about the QUEST rather than the
      // project: membership lets you read it, authorship or project
      // ownership lets you rewrite it.
      // Narrower than the gate, and an OR no `use:` entry can express: the
      // author may always rewrite their own quest, and anybody who may delete
      // quests here may rewrite somebody else's.
      await this.editAccess.assert(quest, project, user);
      if (
        body.expectedVersion !== undefined &&
        body.expectedVersion !== quest.version
      )
        throw new ConflictError(
          "Quest version changed; re-read before writing",
        );

      // Checked before anything is validated or written. `history.at(-1)`
      // costs nothing (the row is already loaded) and turns "someone changed
      // it" into something the caller can act on. A write landing after this
      // check is caught by the version-guarded `save()` below.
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

      // ⚠️ The cap is "may not GROW past ten", not "may not BE over ten",
      // and the difference is the whole reason this is a handler check
      // rather than a `.max()` on the schema beside `createQuest`'s.
      //
      // Quests already exist above the cap. Renaming one sends its whole
      // objective array back unchanged, so a flat cap would refuse an edit
      // that adds nothing — and there would be no way to shrink it either,
      // leaving a quest nobody can touch. Ticking an objective and
      // completing the quest go through other endpoints entirely and never
      // reach this.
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
            // A concurrency token is not an edit: passing it alongside a
            // completionMessage rewrite must not read as trying to change
            // the frozen body.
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

      // The `areas` table is the sole source of truth for the list.
      // Only fires when this update actually carries an `area` — an
      // update that leaves the field alone (`undefined`) must not
      // register anything.
      //
      // If a later validation below this point throws — `dependsOn`
      // pointing at itself, an unaccepted feedback link — the area row this
      // call created stays committed even though the quest patch never
      // lands. That's a fine state to be in, not a bug: a zero-quest area is
      // a legal row (an owner can rename or delete it from the areas
      // settings page), not a dangling reference the way an orphaned quest
      // FK would be.
      // Store what `ensureArea` actually persisted (trimmed), not the raw
      // body value — otherwise `area: " foo "` registers the row `foo`
      // while the quest keeps pointing at `" foo "`, matching no row. A
      // blank/whitespace-only value clears the field (ensureArea no-ops on
      // it) rather than leaving stray whitespace on the quest.
      let ensuredArea: Awaited<ReturnType<typeof this.areaService.ensureArea>>;
      if (body.area !== undefined) {
        ensuredArea = await this.areaService.ensureArea(
          quest.projectId,
          body.area,
        );
      }

      const patch: Record<string, unknown> = { ...body };
      // A precondition, not a column.
      delete patch.expectedUpdatedAt;
      delete patch.expectedVersion;
      if (body.area !== undefined) {
        patch.area = ensuredArea?.name ?? body.area.trim();
      }
      // An objectives replace is an EDIT, not a fresh array: items that
      // carry an id keep it, items that do not get a new one minted above
      // the highest in use. Writing `body.objectives` straight through
      // instead left ids off whatever the caller omitted, and the next read
      // re-derived them by array position, so reordering or dropping one
      // silently repointed every `objective_completed` history row at a
      // different objective.
      if (body.objectives !== undefined) {
        patch.objectives = this.questService.ensureObjectiveIds(
          body.objectives,
        );
      }
      if (body.tags !== undefined) {
        patch.tags = normalizeQuestTags(body.tags);
      }
      if (body.dependsOn !== undefined) {
        if (body.dependsOn === null) {
          // `null` (not `undefined`) so updateById actually clears the column —
          // an undefined patch value is treated as "leave unchanged".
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
      // Link / unlink a feedback item. Same guard as `createQuest`: linking
      // needs `feedback:triage`, and only to a feedback item that exists in
      // this project and is already accepted. `null` clears the link.
      if (body.feedbackId !== undefined) {
        if (body.feedbackId === null) {
          patch.feedbackId = null;
        } else {
          await this.ranks.assert(
            project.organizationId!,
            "feedback:triage",
            user,
          );
          const feedback = await this.feedback.findOne({
            where: {
              id: { eq: body.feedbackId },
              projectId: { eq: quest.projectId },
            },
          });
          if (!feedback) {
            throw new BadRequestError("Feedback not found in this project");
          }
          if (feedback.status !== "accepted") {
            throw new BadRequestError(
              "Feedback must be accepted before quests can be linked",
            );
          }
          patch.feedbackId = body.feedbackId;
          // A quest linked to untrusted feedback carries the marker, for
          // good (#Q3987): an agent works it only once a member confirms.
          if (feedback.untrusted) {
            patch.untrusted = true;
            // Trusted by a member (#Q4216): that confirmation carries over.
            if (feedback.trustedAt && !quest.untrustedConfirmedAt) {
              patch.untrustedConfirmedAt = feedback.trustedAt;
              patch.untrustedConfirmedBy = feedback.trustedBy ?? undefined;
            }
          }
        }
      }
      // Attach to / detach from a release. The refusal on a PUBLISHED
      // release lives in the service, not here: three other write paths need
      // the same rule and a copy in each is how they drift apart.
      if (body.releaseId !== undefined) {
        patch.releaseId = await this.releaseAttachment.resolve(
          quest.projectId,
          quest.releaseId,
          body.releaseId,
        );
      }
      if (
        body.completionMessage !== undefined &&
        body.completionMessage !== quest.completionMessage
      ) {
        patch.completionMessageUpdatedAt = this.dt.nowISOString();
      }
      // Markdown carried by this patch may embed editor-uploaded images —
      // fold their file ids into attachments so members can read them.
      patch.attachments = await this.withOwnEmbedded(
        quest.attachments,
        this.questService.mergeEmbeddedAttachments(
          [body.description, body.completionMessage],
          (patch.attachments as string[] | undefined) ?? quest.attachments,
        ),
        user,
      );
      // On a completed quest most of what could be edited is frozen, so an
      // "updated" entry usually says nothing and used to be skipped outright.
      // Since #1702 the release can still move, and that IS history: which
      // release something shipped in is exactly the kind of thing somebody
      // reconstructs months later. So the entry is written when the diff
      // found something - which keeps a summary-only edit silent, as before,
      // and records the release change.
      //
      // An open quest keeps appending unconditionally: "somebody touched
      // this" is itself worth a line while the quest is live.
      const changes = await this.diffQuest(quest, patch);
      if (!quest.completedAt || changes.length > 0) {
        patch.history = [
          ...quest.history,
          {
            at: this.dt.nowISOString(),
            by: user.id,
            action: "updated",
            changes,
          },
        ];
      }

      // Through `save()` on the row the gate read, not `updateById`: the
      // write is then conditional on the version this request compared the
      // token against, so a write landing since answers 409 (#Q2546). Not an
      // `updatedAt` equality in the WHERE: on Postgres a never-updated row's
      // microsecond default reads back at millisecond precision.
      const updated: Quest = { ...quest };
      for (const [key, value] of Object.entries(patch)) {
        // `undefined` means "leave it", as it did for `updateById`; `save()`
        // would write it as NULL.
        if (value !== undefined) {
          (updated as Record<string, unknown>)[key] = value;
        }
      }
      await this.quests.save(updated);
      // The tail, concurrently (#Q2637), both best effort: a failure of one
      // leaves the other written, and the quest saved either way. The link
      // sync runs only when the text it reads changed, and a failed one
      // leaves the old mentions until the next text edit re-syncs them.
      const textChanged =
        updated.description !== quest.description ||
        updated.completionMessage !== quest.completionMessage;
      await Promise.all([
        textChanged
          ? this.bestEffort.run("updateQuestById: link sync failed", () =>
              this.syncQuestLinks(updated),
            )
          : undefined,
        // The field NAMES only, never the values. `diffQuest` carries `from`
        // / `to` for the quest's own history, which is member-gated behind
        // the quest; an audit row is read on a page listing every project
        // the reader belongs to, and a description's before-and-after has
        // no business being duplicated there. The names are what the feed
        // prints.
        this.logQuest("update", updated, user, {
          fields: changes.map((change) => change.field),
        }),
      ]);

      return this.mapQuestToResource(updated);
    },
  });

  completeObjective = $action({
    method: "POST",
    path: "/completeObjective/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        /**
         * Per-quest objective id (see `QuestService.ensureObjectiveIds`),
         * carried on every objective the API hands out.
         */
        objectiveId: z.integer().min(0),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user, body }) => {
      const { quest } = this.getQuestForTransition("tick an objective on", [
        "in_progress",
      ]);

      const objectives = quest.objectives;
      const target = objectives.find((o) => o.id === body.objectiveId);
      if (!target) {
        throw new BadRequestError("Objective not found");
      }
      target.completed = !target.completed;

      // Manage history: tick → append; untick → drop the matching entry
      // (this is the fix for quest #23 "History Spam"). For untick we
      // remove all matching rows, not just the most recent one, in case a
      // legacy state somehow accumulated duplicates.
      const history = target.completed
        ? [
            ...quest.history,
            {
              at: this.dt.nowISOString(),
              by: user.id,
              action: "objective_completed" as const,
              objectiveId: target.id,
            },
          ]
        : quest.history.filter(
            (h) =>
              !(
                h.action === "objective_completed" &&
                h.objectiveId === target.id
              ),
          );

      const updated = await this.quests.updateById(params.id, {
        objectives,
        history,
      });
      // `update` with `fields`, not an `objective` verb of its own: ticking a
      // box is a field edit like any other, so it reads like one in the feed
      // and folds into the same 5-minute bursts as the rest of the quest's
      // edits (#1872).
      await this.logQuest("update", updated, user, {
        fields: ["objectives"],
        objectiveId: target.id,
        completed: target.completed,
      });

      return this.mapQuestToResource(updated);
    },
  });

  updateQuestObjectives = $action({
    method: "POST",
    path: "/updateQuestObjectives/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        objectives: z.array(
          z.object({
            /**
             * The id this objective already has. Optional so the web
             * editor can add a row without inventing one, but a caller
             * that HAS the id must send it back: `ensureObjectiveIds`
             * numbers an array with no ids at all from 0, which repoints
             * every `objective_completed` history row at whatever now sits
             * at that index.
             */
            id: z.integer().min(0).optional(),
            title: z.string(),
            completed: z.boolean(),
          }),
        ),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const { quest, project } = this.getQuestForTransition(
        "edit the objectives of",
        // Held is allowed: rewriting what a quest is FOR is planning, and a
        // blocked quest is a normal thing to re-plan. Ticking one is not,
        // and `toggleQuestObjective` still requires `in_progress` - a tick is
        // a claim that work happened, which is exactly what a hold says is
        // not happening.
        ["draft", "todo", "in_progress", "on_hold", "shelved"],
      );

      // The author, or somebody who may delete quests here: the same rule
      // as `updateQuestById`. Never `project.createdBy`, which records who
      // created the project and stopped deciding access in epic #E39 - an
      // ownership transfer does not move it (#Q2515).
      if (
        quest.createdBy !== user.id &&
        !(await this.ranks.can(project.organizationId!, "quest:delete", user))
      ) {
        throw new ForbiddenError(
          "Only the quest creator, or somebody who may delete quests here, can edit objectives",
        );
      }

      const updated = await this.quests.updateById(params.id, {
        objectives: this.questService.ensureObjectiveIds(body.objectives),
        history: [
          ...quest.history,
          {
            at: this.dt.nowISOString(),
            by: user.id,
            action: "updated",
            // The one edit whose field is known without a diff.
            changes: [{ field: "objectives" }],
          },
        ],
      });
      await this.logQuest("update", updated, user, {
        fields: ["objectives"],
        edited: true,
      });

      return this.mapQuestToResource(updated);
    },
  });

  deleteQuest = $action({
    method: "POST",
    path: "/deleteQuest/:id",
    // What a delete does is `QuestDeletionService`, shared with
    // `EpicController.deleteEpic` (#Q2666); this handler is who may, and
    // whether the epic allows it.
    use: [this.ownsQuestForWork("quest:delete")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: okSchema,
    },
    handler: async ({ user }) => {
      const quest = this.owned.get<Quest>();
      const project = this.owned.authority<Project>();

      // Same narrowing as `updateQuestById`: the gate asks for `quest:delete`,
      // and a quest's author may delete it too. The rank is asked again here
      // because the gate's check is on the WORK scope, and this is the one
      // place the OR with authorship lives. Never `project.createdBy`, which
      // an ownership transfer does not move (#Q2515).
      if (
        quest.createdBy !== user.id &&
        !(await this.ranks.can(project.organizationId!, "quest:delete", user))
      ) {
        throw new ForbiddenError(
          "Only the quest creator, or somebody who may delete quests here, can delete this quest",
        );
      }

      // The plan freeze (epic #31): a quest leaves a frozen plan by being
      // shelved, never by being deleted, or "no quest leaves the plan" would
      // hold against detach and not against delete. Free while a draft or
      // ready.
      await this.epicWorkflow.assertQuestDeletable(quest);

      await this.deletion.delete(quest, user);

      return { ok: true };
    },
  });

  startTimer = $action({
    method: "POST",
    path: "/startTimer/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) => {
      const { quest } = this.getQuestForTransition("start a timer on", [
        "in_progress",
      ]);

      // Check if timer is already running (last session has no stoppedAt)
      const sessions = quest.timerSessions || [];
      const lastSession = sessions[sessions.length - 1];
      if (lastSession && !lastSession.stoppedAt) {
        throw new BadRequestError("Timer is already running");
      }

      // Add new timer session
      sessions.push({
        startedAt: this.dt.nowISOString(),
      });

      const updated = await this.quests.updateById(params.id, {
        timerSessions: sessions,
      });

      return this.mapQuestToResource(updated);
    },
  });

  stopTimer = $action({
    method: "POST",
    path: "/stopTimer/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) => {
      // ⚠️ `on_hold` is allowed here and NOT on `startQuestTimer`, and the
      // asymmetry is the whole point. `holdQuest` deliberately touches
      // nothing else on the quest, so a quest held with its timer running
      // still has it running. If stopping required `in_progress`, that timer
      // would keep accruing until somebody lifted the hold - the hold would
      // silently bill the blocker to the assignee. Starting one on a held
      // quest is a different claim, and stays refused.
      const { quest } = this.getQuestForTransition("stop a timer on", [
        "in_progress",
        "on_hold",
      ]);

      // Find the running timer session
      const sessions = quest.timerSessions || [];
      const lastSession = sessions[sessions.length - 1];
      if (!lastSession || lastSession.stoppedAt) {
        throw new BadRequestError("No timer is running");
      }

      // Stop the timer
      lastSession.stoppedAt = this.dt.nowISOString();

      const updated = await this.quests.updateById(params.id, {
        timerSessions: sessions,
      });

      return this.mapQuestToResource(updated);
    },
  });
}
