import {
  JobKeyService,
  LiveQuestRegistry,
  ProjectMembershipService,
  PullRequestStateService,
} from "@lore/core/api";
import {
  AttachmentContentService,
  AttachmentPushCommand,
  DiagramCheckService,
  ProjectTools,
} from "@lore/core/mcp";
import { formatReference, displayName } from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { $tool } from "alepha/mcp";
import { currentUserAtom } from "alepha/security";
import { BadRequestError, NotFoundError } from "alepha/server";

import { EpicController } from "../../api/controllers/EpicController.ts";
import { QuestAttachmentController } from "../../api/controllers/QuestAttachmentController.ts";
import { QuestCommentController } from "../../api/controllers/QuestCommentController.ts";
import { QuestController } from "../../api/controllers/QuestController.ts";
import { QuestUsageController } from "../../api/controllers/QuestUsageController.ts";
import { ReleaseController } from "../../api/controllers/ReleaseController.ts";
import { QUEST_EPIC_NONE } from "../../api/schemas/questEpicFilter.ts";
import type { QuestStatus } from "../../api/schemas/questResourceSchema.ts";
import { FeedbackTriageService } from "../../api/services/FeedbackTriageService.ts";
import { PlanLiveQuests } from "../../api/services/PlanLiveQuests.ts";
import { QuestAssignedAt } from "../../api/services/QuestAssignedAt.ts";
import { QuestAttachmentService } from "../../api/services/QuestAttachmentService.ts";
import { QuestCommentService } from "../../api/services/QuestCommentService.ts";
import { QuestDraftService } from "../../api/services/QuestDraftService.ts";
import { QuestQueryService } from "../../api/services/QuestQueryService.ts";
import { QuestResourceMapper } from "../../api/services/QuestResourceMapper.ts";
import { QuestUsageService } from "../../api/services/QuestUsageService.ts";
import {
  pullRequestBodyOf,
  pullRequestRefsOf,
} from "../schemas/pullRequestSchemas.ts";
// Same helper the UI labels a user with, so a name reads identically over
// MCP and on the page. Precedent for reaching across: `FolioAttachmentService`
// imports `folioAssetPath` from the same tree. It is a pure function with no
// imports of its own.
import {
  questAcceptParamsSchema,
  questAcceptResultSchema,
  questApproveParamsSchema,
  questAttachmentAddParamsSchema,
  questAttachmentAddResultSchema,
  questAttachmentGetParamsSchema,
  questCommentAddParamsSchema,
  questCommentAddResultSchema,
  questCommitAddParamsSchema,
  questUsageAddParamsSchema,
  questUsageAddResultSchema,
  questCommitAddResultSchema,
  questPullRequestAddParamsSchema,
  questPullRequestAddResultSchema,
  questCompleteParamsSchema,
  questCompleteResultSchema,
  questCreateParamsSchema,
  questCreateResultSchema,
  questDeleteParamsSchema,
  questDeleteResultSchema,
  questDraftParamsSchema,
  questDraftResultSchema,
  questGetParamsSchema,
  questGetResultSchema,
  questListParamsSchema,
  questListResultSchema,
  questObjectiveSetParamsSchema,
  questObjectiveSetResultSchema,
  questShelveParamsSchema,
  questShelveResultSchema,
  questTagsParamsSchema,
  questTagsResultSchema,
  questReadyParamsSchema,
  questReadyResultSchema,
  questReminderSetParamsSchema,
  questReminderSetResultSchema,
  questUnassignParamsSchema,
  questUnassignResultSchema,
  questAssignParamsSchema,
  questAssignResultSchema,
  questHoldParamsSchema,
  questHoldResultSchema,
  questUnholdParamsSchema,
  questUnholdResultSchema,
  questUnshelveParamsSchema,
  questUnshelveResultSchema,
  questUpdateParamsSchema,
  questUpdateResultSchema,
  questMarkLandedParamsSchema,
  questMarkLandedResultSchema,
  questRequestChangesParamsSchema,
  questReviewParamsSchema,
  questReviewResultSchema,
} from "../schemas/questSchemas.ts";
import { EpicRefService } from "../services/EpicRefService.ts";
import { ProjectMemberResolver } from "../services/ProjectMemberResolver.ts";

/**
 * MCP tools for quest operations.
 */
export class QuestTools {
  protected readonly questController = $inject(QuestController);
  protected readonly questQuery = $inject(QuestQueryService);
  protected readonly questAttachments = $inject(QuestAttachmentService);
  protected readonly questComments = $inject(QuestCommentService);
  protected readonly feedbackTriage = $inject(FeedbackTriageService);
  protected readonly membership = $inject(ProjectMembershipService);
  protected readonly usage = $inject(QuestUsageService);
  protected readonly pullRequestStates = $inject(PullRequestStateService);
  protected readonly drafts = $inject(QuestDraftService);
  protected readonly jobKeys = $inject(JobKeyService);
  protected readonly epicRefs = $inject(EpicRefService);
  protected readonly members = $inject(ProjectMemberResolver);
  protected readonly questMapper = $inject(QuestResourceMapper);
  /**
   * When a quest nobody started was handed to its assignee (#Q4822): the
   * triage and status prompts read it as how long the quest has waited.
   */
  protected readonly assignedAt = $inject(QuestAssignedAt);
  protected readonly attachmentContent = $inject(AttachmentContentService);
  protected readonly attachmentPush = $inject(AttachmentPushCommand);
  protected readonly diagrams = $inject(DiagramCheckService);
  protected readonly projectTools = $inject(ProjectTools);
  protected readonly liveQuests = $inject(LiveQuestRegistry);
  protected readonly livePlan = $inject(PlanLiveQuests);
  protected readonly alepha = $inject(Alepha);

  /**
   * How many comments `quest_get` inlines. A quest that ever carries more
   * than this is the day this grows a cursor; until then a second list tool
   * would be a surface with no readers.
   */
  protected readonly discussionCap = 50;

  /**
   * Who actually wrote a comment.
   *
   * Absent provenance means a human typed it in the UI: `source` is written
   * only by `quest_comment_add`, and the web client never sends it.
   */
  protected authorKindOf(comment: {
    source?: { kind?: string };
  }): "human" | "agent" {
    return comment.source ? "agent" : "human";
  }

  /**
   * A quest's discussion, with authors resolved to names.
   *
   * `getProjectUsers` is one call for the whole thread, not one per comment,
   * and it is read beside the comments rather than after them: on D1 a
   * second step costs a round trip, which is dearer than reading a roster
   * an empty thread does not need (#Q2636). The caller must already have
   * read the quest through its gate.
   */
  protected async loadDiscussion(
    questId: number,
    projectId: number,
  ): Promise<{
    discussion: Array<{
      id: number;
      author?: string;
      authorKind: "human" | "agent";
      client?: string;
      body: string;
      createdAt: string;
      editedAt?: string;
    }>;
    discussionTruncated: boolean;
  }> {
    const [rows, users] = await Promise.all([
      this.questComments.latestCommentsOf(questId, this.discussionCap + 1),
      this.membership.membersOf(projectId),
    ]);
    if (rows.length === 0) {
      return { discussion: [], discussionTruncated: false };
    }

    const discussionTruncated = rows.length > this.discussionCap;
    const kept = discussionTruncated ? rows.slice(-this.discussionCap) : rows;

    return {
      discussion: kept.map((comment) => ({
        id: comment.id,
        author: comment.authorId
          ? displayName(
              users.find((u) => u.id === comment.authorId),
              comment.authorId,
            )
          : undefined,
        // The account name is the same either way over MCP, which is
        // exactly why this field has to exist.
        authorKind: this.authorKindOf(comment),
        client: comment.source?.client,
        body: comment.body,
        createdAt: comment.createdAt,
        editedAt: comment.editedAt,
      })),
      discussionTruncated,
    };
  }

  /**
   * Resolve a per-project feedback `shortId` to its global feedback id, so a
   * quest can be linked to it. Throws if no feedback in the project carries
   * that shortId.
   */
  protected async resolveFeedbackId(
    projectId: number,
    shortId: number,
  ): Promise<number> {
    const found = await this.feedbackTriage.resolveShortId(projectId, shortId);
    if (found == null) {
      throw new NotFoundError(
        `Feedback with shortId ${shortId} not found in this project`,
      );
    }
    return found;
  }

  /**
   * Resolve a release tag to its global id, within one project.
   *
   * By tag rather than by number, everywhere in this surface: an agent writes
   * `0.28.0`, not `3`. Case-sensitive, because a tag's case is preserved so
   * it can match `artifacts.tag` byte for byte - see `releaseTagSchema`.
   */
  protected async resolveReleaseId(
    projectId: number,
    tag: string,
  ): Promise<number> {
    const found = (
      await this.alepha
        .inject(ReleaseController)
        .getReleases({ params: { projectId } })
    ).find((release) => release.tag === tag);
    if (!found) {
      throw new NotFoundError(`Release '${tag}' not found in this project`);
    }
    return found.id;
  }

  /**
   * Resolve project ID from params (by ID or name).
   */
  protected async resolveProjectId(
    project?: number,
    projectName?: string,
  ): Promise<number> {
    // One implementation, in `ProjectTools`. See the note there.
    return await this.projectTools.resolveProjectId(project, projectName);
  }

  /**
   * Get quest status from quest data. Delegates so the MCP surface cannot
   * drift from the status the REST resource and the controller's transition
   * guards report — this used to be a third, independently-ordered copy.
   *
   * ⚠️ **Every timestamp the mapper reads must be listed here.** They are all
   * optional on `Quest`, so an object type that omits one is still assignable
   * to the mapper's `Pick` and typecheck stays green — the status simply
   * comes back as whatever the missing column would have overridden. Leaving
   * `heldAt` out reported every held quest as `in_progress` or `todo`, across
   * `quest_list`, `quest_get` and every transition result at once.
   */
  protected getQuestStatus(quest: {
    acceptedAt?: string;
    completedAt?: string;
    landingAt?: string;
    shelvedAt?: string;
    heldAt?: string;
    draftAt?: string;
  }): QuestStatus {
    return this.questMapper.questStatus(quest);
  }

  /**
   * Accept either a global `id` or a per-project `shortId` reference
   * (with `project` / `project_name`) and return the global quest id.
   */
  protected async resolveQuestId(params: {
    id?: number;
    shortId?: number;
    project?: number;
    project_name?: string;
  }): Promise<number> {
    if (params.id != null) return params.id;
    if (params.shortId != null) {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const quest = await this.questController.getQuestByShortId({
        params: { projectId, shortId: params.shortId },
      });
      return quest.id;
    }
    throw new BadRequestError(
      "Quest reference required: pass `id` (global) or `shortId` (per-project — also requires `project` or `project_name`).",
    );
  }

  /**
   * Leave a comment on a quest.
   */
  quest_comment_add = $tool({
    description:
      "Leave a comment on a quest, as yourself. Comments interleave with the quest's own history into its Discussion, and are what an agent uses to report what it decided, what it could not do, or what the next session should know. Read them back with `quest_get`. " +
      "Anything posted through this tool is recorded as agent-authored and shown that way in Lore, so do not sign your messages or announce that you are an AI: the thread already says so. " +
      "⚠️ **`@name` reaches a person.** A handle matching a project member puts a message in their inbox and, unless they have turned it off, sends them an email. Mention somebody when you need them, not to address the room. " +
      "That includes the owner of the API key you are working as: a comment written here is yours, not theirs, so `@<their handle>` lands in their bell, named after your `as`. Use it when you need their decision.",
    title: "Comment on a quest",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: {
      params: questCommentAddParamsSchema,
      result: questCommentAddResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const comment = await this.alepha
        .inject(QuestCommentController)
        .createQuestComment({
          params: { id },
          // Stamped unconditionally: this tool is only ever reached over MCP,
          // so every comment it writes was written by a machine. Without it
          // the row is indistinguishable from one the owner typed, because
          // over MCP the session user IS the owner's account.
          // `client` is self-reported, exactly as `clientInfo.name` would be,
          // so taking it as a param costs nothing in trust. Reading it off
          // `initialize` instead needs framework plumbing: the Streamable HTTP
          // transport keeps no per-session state, and the provider is a
          // process-global singleton, which is the same shape that already had
          // to be backed out for protocol-version negotiation.
          body: {
            body: params.body,
            source: { kind: "mcp", client: params.as },
          },
        });

      // The author is the session user, so it is whoever the caller is —
      // resolving the name here would cost a round-trip to tell them
      // something they already know.
      return {
        id: comment.id,
        authorKind: this.authorKindOf(comment),
        client: comment.source?.client,
        body: comment.body,
        createdAt: comment.createdAt,
        editedAt: comment.editedAt,
        ...this.diagrams.warn(params.body),
      };
    },
  });

  /**
   * `getQuests`' `epicId` from the tool's two params: the ids, and the
   * sentinel for `loose`. Absent when neither is given, so the key is not
   * sent.
   */
  protected epicFilter(
    epics: number[] | undefined,
    loose: boolean | undefined,
  ): string | undefined {
    const values = [...(loose ? [QUEST_EPIC_NONE] : []), ...(epics ?? [])];
    return values.length > 0 ? values.join(",") : undefined;
  }

  /**
   * List quests for a project.
   */
  quest_list = $tool({
    description:
      "List quests for the project. Can filter by status (draft, todo, in_progress, on_hold, landing, completed, shelved), search by title, filter by a single tag (use `quest_tags` to discover existing tag values), or by `assignee` (`me`, `none`, `agent`, or a member's handle). " +
      "Each row carries its `assignee` handle. A `todo` quest with an assignee is assigned, not started: theirs to start, and `assignedAt` says since when. Take a quest that is unassigned or assigned to you; leave one assigned to somebody else to them. " +
      'With no status this list is the set of quests that can be worked: drafts (specified, not ready to be taken: a loose quest marked draft, or a quest of a `draft` epic) and shelved quests (set aside as out of scope) are left out, and `status: "draft"` or `status: "shelved"` lists them. `epic:` (an epic\'s global id) reads one epic\'s quests, its drafts included, whatever its status; `epics:` takes several, and `loose: true` keeps only the quests under no epic. ' +
      "Rows carry `updatedAt`, `commentCount` and `lastCommentAt`, and the default order is newest-updated first: keep the timestamp of your last call, and any row whose `lastCommentAt` is later than it means someone spoke since. Read that quest with `quest_get` before writing back to it, or you will answer a conversation you have not seen. " +
      'Descriptions and objectives are NOT inlined by default; pass `detail: "full"` only when you mean to read them all, and `quest_get` when you want one quest in depth.',
    title: "List quests",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: questListParamsSchema,
      result: questListResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );

      const size = params.limit ?? 20;
      const assignee = params.assignee
        ? await this.members.filter(projectId, params.assignee)
        : undefined;

      // The page and the epic refs in one step (#Q2636): the refs need
      // nothing from the page. One call for the whole page rather than one
      // per quest - `quest_list` can return up to 100 quests, and every one
      // of them needs its epic stamped (design §5.3).
      const [result, epicRefs] = await Promise.all([
        this.questController.getQuests({
          params: { projectId },
          query: {
            // Drafts are named or they stay out (#E178): `status: "draft"`
            // lists them, and an epic filter keeps its epic's own.
            status: params.status,
            search: params.search,
            tag: params.tag,
            epic: params.epic,
            epicId: this.epicFilter(params.epics, params.loose),
            ...(assignee ? { assignee } : {}),
            size,
            // Honoured as given. It used to be divided into a page number, so
            // `offset: 25, limit: 20` returned rows 20-39 while the tool doc
            // promised 25-44.
            offset: params.offset,
          },
        }),
        this.epicRefs.mapFor(projectId),
      ]);

      // Same shape, second signal: one query for the page's whole
      // discussion metadata, keyed on the page's ids. An agent listing a project has to be able to
      // tell that someone spoke since it last looked, and the alternative
      // is a `quest_get` per row. Beside it, side by side: what a job key
      // may not read (#Q4287) and each row's owner by handle (#Q4822), one
      // read, none when no row has one.
      const [commentStats, hidden, handleOf] = await Promise.all([
        this.questComments.commentStatsFor(
          result.content.map((quest) => quest.id),
        ),
        this.jobKeys.hiddenFor(projectId),
        this.members.handles(
          projectId,
          result.content.map((quest) => quest.acceptedBy),
        ),
      ]);

      // Bodies are opt-in. 24 quests came back as 61.9 KB when every
      // description was inlined, which the client spilled to a file; the
      // question a list answers is which quests exist and which ones moved.
      const full = params.detail === "full";
      // A job key reads no quest born of outside text nobody confirmed
      // (#Q4287).
      const rows = hidden
        ? result.content.filter((quest) => !hidden.quests.has(quest.shortId))
        : result.content;

      return {
        quests: rows.map((quest) => ({
          id: quest.id,
          shortId: quest.shortId,
          title: quest.title,
          description: full ? quest.description : undefined,
          area: quest.area,
          priority: quest.priority,
          size: quest.size,
          status: this.getQuestStatus(quest),
          objectives: full ? quest.objectives : undefined,
          objectivesProgress: quest.metadata.objectivesProgress,
          tags: quest.tags,
          createdAt: quest.createdAt,
          updatedAt: quest.updatedAt,
          // The list itself, deliberately not: it would be a payload per
          // row for a signal a count already carries. `quest.attachments`
          // is on the row already, so this costs no lookup.
          attachmentCount: quest.attachments.length,
          commitCount: quest.commits?.length ?? 0,
          commentCount: commentStats.get(quest.id)?.count ?? 0,
          lastCommentAt: commentStats.get(quest.id)?.lastAt,
          assignee: handleOf(quest.acceptedBy),
          assignedAt: this.assignedAt.of(quest),
          acceptedAt: quest.acceptedAt,
          agentJobId: quest.agentJobId,
          agentName: quest.agentName,
          completedAt: quest.completedAt,
          shelvedAt: quest.shelvedAt,
          heldAt: quest.heldAt,
          readyAt: quest.readyAt,
          epic: quest.epicId != null ? epicRefs.get(quest.epicId) : undefined,
        })),
        total: result.page.totalElements ?? 0,
        hasMore: !result.page.isLast,
      };
    },
  });

  /**
   * Create a new quest.
   */
  quest_create = $tool({
    description:
      "Create a new quest in the project. Pass `accept: true` to also accept it (assign it to yourself) in the same call — skips a separate quest_accept round-trip. Pass `assignee` to assign it to a member as it is created: it stays `todo`, theirs to start. " +
      "Work you found and do not intend to take now is filed as a quest to do, without `draft`: tag it `needs-answer` when it waits on a decision only the owner can take, or `needs-human` when it needs a person's hand. `draft: true` is for a quest a person marks not ready to be taken: it is left out of `quest_list`'s default, and nobody can accept it until it is marked ready (quest_ready). " +
      "⚠️ `epic_number` alone puts the quest in that epic's release. `epic_number` WITH `release_tag` keeps the tag you named: a quest may deliberately ship later than its epic, so an explicit release is never overruled.",
    title: "Create quest",
    annotations: { readOnlyHint: false, destructiveHint: false },
    schema: {
      params: questCreateParamsSchema,
      result: questCreateResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );

      // Resolve `dependsOn_shortId` → global quest id (same project).
      let dependsOn: number | undefined;
      if (params.dependsOn_shortId != null) {
        const pred = await this.questController.getQuestByShortId({
          params: { projectId, shortId: params.dependsOn_shortId },
        });
        dependsOn = pred.id;
      }
      // Resolve `feedback_shortId` → global feedback id (same project).
      let feedbackId: number | undefined;
      if (params.feedback_shortId != null) {
        feedbackId = await this.resolveFeedbackId(
          projectId,
          params.feedback_shortId,
        );
      }
      // Resolve `epic_number` → global epic id (same project). Read-only
      // lookup, so any project member can resolve it; the attach below is
      // what actually requires ownership.
      // A draft cannot be accepted, and a quest filed into an epic that is
      // not a draft cannot be one: both refused before anything is written
      // (#E178 review, items 7 and 23), since the create and the attach are
      // two calls and the server's own check would come after the quest
      // exists.
      this.drafts.assertCreatable({
        draft: params.draft,
        accept: params.accept,
      });
      // The assignee is resolved before anything is written (#E196): an
      // unknown handle, or `accept` beside it, refuses the whole call rather
      // than leave a quest behind. The pair is refused whoever it names, as
      // `lore quest create` refuses it: `accept` alone assigns the caller.
      if (params.assignee && params.accept) {
        throw new BadRequestError(
          `Cannot create quest with accept: true and assignee ${params.assignee}: accept assigns the quest to you and starts it, and only its assignee starts a quest. Drop assignee or accept.`,
        );
      }
      const assignee = params.assignee
        ? await this.members.assignable(projectId, params.assignee)
        : undefined;
      let epicId: number | undefined;
      if (params.epic_number != null) {
        const epic = await this.alepha.inject(EpicController).getEpicByNumber({
          params: { projectId, number: params.epic_number },
        });
        this.drafts.assertDraftableInto(epic, params.draft);
        epicId = epic.id;
      }
      // Resolve `release_tag` → global release id (same project). The
      // released-release refusal lives in `ReleaseAttachmentService`, which
      // `createQuest` calls: this only turns a name into an id.
      let releaseId: number | undefined;
      if (params.release_tag) {
        releaseId = await this.resolveReleaseId(projectId, params.release_tag);
      }
      // Create, attach to the epic, and assign atomically inside
      // `QuestController.createQuest` (#Q5474), shared with `lore quest create`.
      const quest = await this.questController.createQuest({
        body: {
          projectId,
          releaseId,
          title: params.title,
          description: params.description,
          area: params.area,
          priority: params.priority,
          size: params.size,
          dueAt: params.dueAt,
          objectives: params.objectives,
          tags: params.tags,
          dependsOn,
          feedbackId,
          draft: params.draft,
          epicId,
          assigneeId: assignee?.id,
        },
      });

      // `accept: true` mirrors the UI's "Create and accept" split button:
      // chain an accept onto the create so an agent about to work the quest
      // skips a second quest_accept round-trip. Best-effort and non-atomic
      // (same as the UI, which fires two sequential calls): if the accept is
      // refused, the quest stays created and the reason lands in
      // `acceptNote` instead of failing the whole tool call. The common
      // refusal is the epic phase gate (epic #31): filing into a `draft`
      // epic with `accept: true` creates the quest and answers that the
      // epic is not ready. The questline gate (`dependsOn` on an incomplete
      // predecessor) is the other one. Both messages are the server's own
      // words; nothing here rewrites them.
      let acceptedAt: string | undefined;
      let acceptNote: string | undefined;
      // The status the quest ends with (#Q4378, #Q5474): `createQuest` already
      // returns the post-attach, post-assign resource (draft into a draft epic,
      // assigned when `assigneeId` was passed), and `acceptQuest` supersedes it
      // when `accept: true` succeeds.
      let status = quest.metadata.status;
      if (params.accept) {
        try {
          const accepted = await this.questController.acceptQuest({
            params: { id: quest.id },
          });
          acceptedAt = accepted.acceptedAt;
          status = accepted.metadata.status;
        } catch (error) {
          acceptNote =
            error instanceof Error
              ? error.message
              : "Quest created, but it could not be accepted.";
        }
      }

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        createdAt: quest.createdAt,
        status,
        acceptedAt,
        acceptNote,
        ...(assignee ? { assignee: assignee.username ?? assignee.id } : {}),
        ...this.diagrams.warn(params.description),
      };
    },
  });

  /**
   * Accept a quest (assign it to yourself).
   */
  quest_accept = $tool({
    description:
      "Accept a quest to start working on it: it moves to 'in_progress'. An unassigned quest is assigned to you in the same step; a quest assigned to you starts; a quest assigned to somebody else is refused, naming them: theirs to start. Taking it over is quest_assign to yourself, then quest_accept; to hand a quest to someone else, quest_assign it. Refused while its predecessor (dependsOn) is not completed. A quest filed under an epic can be accepted only while that epic is 'ready' or 'in_progress'. Accepting the first quest of a 'ready' epic STARTS the epic: it moves to 'in_progress' and its quest set freezes, so anything discovered from then on is an objective on a quest already in it, or a new epic. It is refused while the epic's predecessor (dependsOn_number) is not completed. Under a 'draft' epic the answer is that it is not ready for development: that is the owner's call, so report it rather than marking the epic ready yourself. Under a 'completed' epic the answer is 'File this in a new epic'. A loose quest, which is most of them, is unaffected by its epic, and refused only while it is a draft: the refusal says to mark it ready first (quest_ready), which is yours to do when the work is in fact ready to be taken.",
    title: "Accept quest",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: questAcceptParamsSchema,
      result: questAcceptResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.acceptQuest({
        params: { id },
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        acceptedAt: quest.acceptedAt!,
      };
    },
  });

  /**
   * Shelve a quest — set it aside as out of scope without deleting it.
   */
  quest_shelve = $tool({
    description:
      "Shelve a quest: set it aside as out of scope for now without deleting it. Shelved quests disappear from the default `quest_list` and from project progress/stats, but keep their description, objectives and history — call `quest_unshelve` to bring one back. Any quest not completed can be shelved: an accepted one is unassigned (its timer stopped, its reminders cleared) and a held one has its hold lifted, in the same step, each move recorded in its history. Use this instead of `quest_delete` when the idea is worth keeping but nobody intends to work it now. Shelving the last open quest of an in-progress epic completes the epic.",
    title: "Shelve quest",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questShelveParamsSchema,
      result: questShelveResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.shelveQuest({
        params: { id },
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        shelvedAt: quest.shelvedAt!,
      };
    },
  });

  /**
   * Unshelve a quest — bring it back into the backlog.
   */
  quest_unshelve = $tool({
    description:
      "Bring a shelved quest back as 'todo', or as 'draft' when it was a draft before it was shelved (read `status` in the result). Use `quest_list` with `status: \"shelved\"` to see what is currently on the shelf. Refused inside a completed epic, where nothing reopens; allowed while the epic is draft or ready (that edits an open plan) or in progress.",
    title: "Unshelve quest",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questUnshelveParamsSchema,
      result: questUnshelveResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.unshelveQuest({
        params: { id },
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: this.getQuestStatus(quest),
      };
    },
  });

  /**
   * Hold a quest — block it on something outside itself, with a reason.
   */
  quest_hold = $tool({
    description:
      "Put a quest on hold: it is blocked on something outside itself and cannot move until that resolves. Use it when work is waiting on an answer, a credential, a decision or a deploy window — for waiting on ANOTHER QUEST use `dependsOn` on `quest_update` instead, which draws the questline. " +
      "A held quest keeps everything it had (its assignee, its objectives, its kanban column) and reads as `on_hold` rather than as `todo` or `in_progress`; `quest_unhold` gives the previous status back with nothing to restore by hand. While held, `quest_accept` and `quest_complete` are both refused and say so. " +
      "`reason` is REQUIRED and is posted as a comment on the quest's discussion, so an `@handle` in it reaches that project member's inbox: mention whoever you are waiting on rather than hoping they look, the owner of the API key you are working as included. " +
      "Pass `until` to hold it until a date: within the hour after it the hold lifts on its own and the quest goes back to `todo`, unassigned, with a line in its discussion and no notification. " +
      "Reachable from 'todo' and 'in_progress' only: a draft is refused, since it is not ready rather than blocked, and the refusal says what makes it ready (quest_ready for a loose one, the epic marked ready for an epic's). NOT idempotent: holding an already-held quest is refused rather than silently discarding the new reason, because a reason is what this call is for. To change why a quest is held, add a comment; to replace the hold, unhold and hold again.",
    title: "Hold quest",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
    schema: {
      params: questHoldParamsSchema,
      result: questHoldResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.holdQuest({
        params: { id },
        // Only ever reached over MCP, so an agent wrote the reason: that is
        // what lets an `@owner` in it reach the key's owner (#Q2348).
        body: { reason: params.reason, agent: true, until: params.until },
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        heldAt: quest.heldAt!,
        heldUntil: quest.heldUntil,
        status: this.getQuestStatus(quest),
      };
    },
  });

  /**
   * Unhold a quest — lift the block and give it its previous status back.
   */
  quest_unhold = $tool({
    description:
      "Lift a quest's hold. No reason and no conditions: whatever it was waiting for either arrived or stopped mattering. " +
      'The quest goes back to whatever it was before the hold — `in_progress` and still assigned to the same person if somebody had it, `todo` otherwise — so read `status` in the result rather than assuming. Use `quest_list` with `status: "on_hold"` to see what is currently blocked. ' +
      "Refused inside a completed epic, where nothing reopens; allowed while the epic is draft or ready (that edits an open plan) or in progress.",
    title: "Unhold quest",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questUnholdParamsSchema,
      result: questUnholdResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.unholdQuest({
        params: { id },
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: this.getQuestStatus(quest),
      };
    },
  });

  /**
   * Mark a loose draft ready (#E178): it becomes `todo`.
   */
  quest_ready = $tool({
    description:
      "Mark a loose draft ready: it becomes 'todo', can be accepted, and joins `quest_list`'s default view; `readyAt` is stamped. Use it when the work a draft describes is ready to be taken, by you or anybody. " +
      "Only on a quest filed under no epic: an epic's quests are drafts while their epic is, and become 'todo' together when the epic is marked ready with epic_set_status, so on one of them this is refused with a sentence naming the epic. Whether an epic's spec is done is the owner's call: report that refusal rather than marking the epic ready yourself. " +
      "Refused on a quest that is not a draft, except a to-do one, which it leaves as it is: a retry is safe. A shelved draft is unshelved first (quest_unshelve).",
    title: "Mark quest ready",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questReadyParamsSchema,
      result: questReadyResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.readyQuest({ params: { id } });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: this.getQuestStatus(quest),
        readyAt: quest.readyAt,
      };
    },
  });

  /**
   * Mark a loose to-do quest draft (#E178).
   */
  quest_draft = $tool({
    description:
      "Mark a loose to-do quest as a draft: specified, not ready to be taken. It leaves `quest_list`'s default view (`status: \"draft\"` lists it), and quest_accept refuses it until somebody marks it ready with quest_ready. Use it for a quest nobody should pick up yet, when a person asks for it; `quest_create`'s `draft: true` files one that way from the start. Work you found and will not take is not a draft: it is filed to do, tagged when it waits on a person. " +
      "Only from 'todo': an accepted, held, shelved or completed quest is refused, and so is a quest filed under an epic, whose status decides for all its quests (epic_set_status 'draft'; the refusal names the epic). A draft stays as it is: a retry is safe.",
    title: "Mark quest draft",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questDraftParamsSchema,
      result: questDraftResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.draftQuest({ params: { id } });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: this.getQuestStatus(quest),
      };
    },
  });

  /**
   * Send a quest back to the backlog, or stop it and keep its assignee.
   */
  quest_unassign = $tool({
    description:
      "Send a quest back to the backlog as 'todo', nobody's: clears the assignee and any reminders, and keeps everything written on it (description, objectives, comments, history). Works on a started quest and on an assigned one nobody started. Use it when you took a quest you are not going to work, or when handing one back. " +
      "`keepAssignee: true` clears only the start: the quest goes back to 'todo', still its assignee's, with their reminder. A run that stops on a quest that was assigned to it before it started hands it back this way; one that took an unassigned quest itself uses the plain call. " +
      "To set a quest aside for good, `quest_shelve` it directly: it unassigns in the same step. Nothing is deleted; `quest_delete` is the destructive one.",
    title: "Unassign quest",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questUnassignParamsSchema,
      result: questUnassignResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      // The UI renamed the action to Unassign on 2026-08-20 because it never
      // deleted anything; the controller method, which had stayed
      // `abandonQuest`, followed as `unassignQuest` with #Q2269.
      const quest = await this.questController.unassignQuest({
        params: { id },
        query: params.keepAssignee ? { keepAssignee: true } : {},
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: this.getQuestStatus(quest),
      };
    },
  });

  /**
   * Hand a quest to a member, yourself included, without starting it.
   */
  quest_assign = $tool({
    description:
      "Assign a quest to a member, by handle (`username`, as `project_info` lists the members) or user id, yourself included. Assigning is not starting: a 'todo' quest stays 'todo', assigned, and the assignee starts it with quest_accept; a draft (or a quest of a draft epic) may be assigned and stays a draft; a shelved quest comes back to 'todo'; an 'in_progress' quest is handed over with its start kept. Allowed whatever the quest depends on, and it never starts an epic. " +
      "Taking over somebody else's quest is quest_assign to yourself, then quest_accept. A handle that names nobody, or a member whose rank cannot work quests, is refused with the members who can.",
    title: "Assign quest",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questAssignParamsSchema,
      result: questAssignResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const current = await this.questController.getQuestById({
        params: { id },
      });
      const member = await this.members.assignable(
        current.projectId,
        params.user,
      );
      const quest = await this.questController.assignQuest({
        params: { id },
        body: { userId: member.id },
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: this.getQuestStatus(quest),
        assignee: member.username ?? member.id,
      };
    },
  });

  /**
   * The reminder the quest's Reminder panel sets (#Q3914).
   */
  quest_reminder_set = $tool({
    description:
      "Set or clear the reminder on a quest you hold: `daily`, `weekly` or `monthly` reminds its assignee in the app and by email at the top of the hour it falls due, `off` clears it. Only the assignee may set one, on a quest assigned to them, started or not, in a project with Plan's Reminders option on; clearing is always allowed.",
    title: "Set quest reminder",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questReminderSetParamsSchema,
      result: questReminderSetResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = (await this.questController.setQuestReminder({
        params: { id },
        body: { interval: params.interval === "off" ? null : params.interval },
      })) as { id: number; shortId: number; title: string } & {
        reminderNextAt?: string;
      };
      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        interval: params.interval,
        ...(quest.reminderNextAt ? { nextAt: quest.reminderNextAt } : {}),
      };
    },
  });

  /**
   * Complete a quest.
   */
  quest_complete = $tool({
    description:
      "Mark a quest as complete. Every objective must be either ticked or waived, and a quest filed under an epic completes only while that epic is 'ready' or 'in_progress' (the same rule as quest_accept). Completing (or shelving) the last open quest of an in-progress epic completes the epic. Pass `message` with a short summary of what was actually done — the summary is persisted on the quest, shown in the UI, and returned by `quest_get` / `project_context` so future agents working on this project can read it. Leaving it blank is allowed but wastes a free way to hand context to the next session. " +
      "An objective you did not do is waived with a reason, never ticked: pass it in `waive` and it stays unticked with the reason shown on the quest. Ticking it instead would be indistinguishable from work that actually happened. " +
      "If you know what shipped, pass `commits` too; `quest_commit_add` records any sha that turns up after the merge. " +
      "⚠️ A quest that names no release, and inherits none from its epic, lands in the project's DEFAULT release if it has one (see release_set_default). When that happens the result carries `release`; otherwise the quest completes attached to nothing, as before.",
    title: "Complete quest",
    annotations: {
      // Not a delete: destructiveHint is what holds a chat's call on a
      // card, and only a delete nobody can take back carries it (#Q5093).
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questCompleteParamsSchema,
      result: questCompleteResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const result = await this.questController.completeQuest({
        params: { id },
        body: {
          message: params.message,
          waive: params.waive,
          commits: params.commits,
          usage: params.usage,
        },
      });

      // ⚠️ Read off the quest's own history rather than guessed from
      // `releaseId`. `QuestController.attachToDefaultRelease` pushes an
      // `updated` entry carrying `changes: [{ field: "release", to: tag }]`
      // stamped with the SAME instant as the completion, and only when it
      // actually attached - so an entry at `completedAt` is the server saying
      // it fired, where a non-null `releaseId` says nothing about who put it
      // there.
      const caught = result.history
        .filter((entry) => entry.at === result.completedAt)
        .flatMap((entry) => entry.changes ?? [])
        .find((change) => change.field === "release" && !change.from)?.to;

      return {
        id: result.id,
        shortId: result.shortId,
        title: result.title,
        completedAt: result.completedAt!,
        ...(result.landingAt ? { landing: true } : {}),
        ...(caught ? { release: caught } : {}),
        ...this.diagrams.warn(params.message),
      };
    },
  });

  /**
   * Mark a landing quest, or every landing quest of an epic, landed.
   */
  quest_mark_landed = $tool({
    description:
      "Clear `landing` by hand: the quest (or, with `epic_number`, every landing quest of that epic) becomes `completed`, as if its pull request had merged. " +
      "A quest is `landing` when it was completed while it carried an open or draft pull request: its work is done and not on the default branch yet. A merge clears it on its own, and the landing job lands job pull requests, so this is for work that reached the default branch another way (a squash by hand, a cherry-pick, a pull request Lore never saw merge). " +
      "Refused to an agent job's key: the landing job lands its work, or a member marks it.",
    title: "Mark landed",
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
    },
    schema: {
      params: questMarkLandedParamsSchema,
      result: questMarkLandedResultSchema,
    },
    handler: async ({ params }) => {
      if (params.epic_number != null) {
        const projectId = await this.resolveProjectId(
          params.project,
          params.project_name,
        );
        const epicController = this.alepha.inject(EpicController);
        const epic = await epicController.getEpicByNumber({
          params: { projectId, number: params.epic_number },
        });
        const result = await epicController.markEpicLanded({
          params: { id: epic.id },
        });
        return { epic: { number: result.number, status: result.status } };
      }
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.markQuestLanded({
        params: { id },
      });
      return {
        quest: {
          id: quest.id,
          shortId: quest.shortId,
          title: quest.title,
          status: quest.metadata.status,
        },
      };
    },
  });

  quest_review = $tool({
    description:
      "Move an `in_progress` quest into `review` (Quest Flow): its branch is ready for human review before landing.",
    title: "Request review",
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
    },
    schema: {
      params: questReviewParamsSchema,
      result: questReviewResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.requestQuestReview({
        params: { id },
        body: params.message ? { message: params.message } : undefined,
      });
      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: quest.metadata.status,
      };
    },
  });

  quest_approve = $tool({
    description:
      "Approve a quest in `review` (Quest Flow): transitions `review -> landing` (or `completed` for non-code quests). Refused to agent job keys.",
    title: "Approve quest",
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
    },
    schema: {
      params: questApproveParamsSchema,
      result: questReviewResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.approveQuest({
        params: { id },
        body: params.message ? { message: params.message } : undefined,
      });
      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: quest.metadata.status,
      };
    },
  });

  quest_request_changes = $tool({
    description:
      "Request changes on a quest in `review` (Quest Flow): returns it to `in_progress` and posts the feedback reason in its discussion.",
    title: "Request changes",
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
    },
    schema: {
      params: questRequestChangesParamsSchema,
      result: questReviewResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.requestQuestChanges({
        params: { id },
        body: { reason: params.reason },
      });
      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        status: quest.metadata.status,
      };
    },
  });

  /**
   * Record what shipped for a quest.
   */
  quest_commit_add = $tool({
    description:
      'Record a commit against a quest, so "what shipped for #16" is a field on the quest instead of a grep of the git log for its number. Use it when a change lands, and pass the subject line too: a bare sha means nothing to a reader without the repository in front of them. ' +
      "Deduped on the commit: a short sha and a full one naming the same commit (one a prefix of the other) are one entry, keeping the full sha and the longer message, so recording a commit twice is a no-op. For a project connected to GitHub, a push to the default branch records the commits naming the quest (`#Q12`) on its own: after a merge, check `quest_get`'s `commits` before adding the sha. Allowed on completed quests, which is the common case: the sha is usually known only after the merge. `quest_complete` takes the same list, for the commits you already have when you close the quest.",
    title: "Record a commit on a quest",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questCommitAddParamsSchema,
      result: questCommitAddResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.addQuestCommit({
        params: { id },
        body: {
          sha: params.sha,
          message: params.message,
          repo: params.repo,
        },
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        commits: quest.commits ?? [],
      };
    },
  });

  /**
   * Record what working a quest cost (#E212, #Q5134).
   */
  quest_usage_add = $tool({
    description:
      "Record what working a quest cost: one entry per session and model, at any time, a completed quest included. " +
      'Measure, do not guess: run `lore quest usage add <quest>` in your session\'s working directory, which reads your session\'s own log and records a `measured` entry; call this tool yourself only with figures you read somewhere (`source: "measured"`), or, when nothing can be measured, what you believe (`source: "self-reported"`, shown as approximate and summed apart from the total). Never invent numbers, and never post zeros. ' +
      "Leave `costUsd` out unless the agent or its account said it: Lore prices the tokens. " +
      "Refused to an agent job's key: Lore records a job's usage itself when it ends.",
    title: "Record quest usage",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
    },
    schema: {
      params: questUsageAddParamsSchema,
      result: questUsageAddResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const {
        id: _id,
        shortId: _shortId,
        project: _p,
        project_name: _n,
        ...input
      } = params;
      const entry = await this.alepha
        .inject(QuestUsageController)
        .addQuestUsage({
          params: { id },
          body: input,
        });
      const [quest, usage] = await Promise.all([
        this.questController.getQuestById({ params: { id } }),
        this.usage.usageOf(id),
      ]);
      const { authorId: _author, ...shown } = entry;
      return {
        id: quest.id,
        shortId: quest.shortId,
        entry: shown,
        total: usage.total,
      };
    },
  });

  /**
   * Record a pull request a quest shipped through (#Q3707).
   */
  quest_pull_request_add = $tool({
    description:
      "Record a pull request against a quest, so the pull request a quest shipped through is a field on the quest rather than a link buried in its discussion. Use it when you open the pull request, and pass its number and title too. " +
      "For a quest in an epic, record the epic's one pull request with `epic_pull_request_add` instead: every quest of the epic with none of its own shows it. A run of loose quests landing as one pull request records it on each of its quests. " +
      "Deduped on the URL, so recording the same pull request twice is a no-op. Allowed on completed quests. For a project connected to GitHub, a pull request naming the quest or epic attaches itself, and epic_get and quest_get return its state (open, draft, merged, closed, checks, review) beside the record.",
    title: "Record a pull request on a quest",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questPullRequestAddParamsSchema,
      result: questPullRequestAddResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.addQuestPullRequest({
        params: { id },
        body: pullRequestBodyOf(params),
      });

      return {
        id: quest.id,
        shortId: quest.shortId,
        pullRequests: pullRequestRefsOf(quest.pullRequests),
      };
    },
  });

  /**
   * Get a single quest by ID.
   */
  quest_get = $tool({
    description:
      "Fetch a single quest by ID, including its current objectives, description, status, timestamps AND its discussion — the comments people have left on it, oldest first. Use this before quest_update to see current state, and to read what was said about the quest before working on it.",
    title: "Get quest",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: questGetParamsSchema,
      result: questGetResultSchema,
    },
    handler: async ({ params }) => {
      // The one gated read. A `shortId` is resolved by the project's gate
      // and answers the whole quest, so it is not read a second time by id.
      const quest =
        params.id == null && params.shortId != null
          ? await this.questController.getQuestByShortId({
              params: {
                projectId: await this.resolveProjectId(
                  params.project,
                  params.project_name,
                ),
                shortId: params.shortId,
              },
            })
          : await this.questController.getQuestById({
              params: { id: await this.resolveQuestId(params) },
            });

      // Everything else in one step (#Q2636): on D1 every sequential read
      // is a round trip to the primary. None of these re-reads the quest
      // through a gate of its own: the read above proved membership on its
      // project, and each one is scoped to this quest or its project.
      const [
        dependsOn_shortId,
        { ref: epic, pullRequests: epicPullRequests },
        { discussion, discussionTruncated },
        files,
        live,
        handleOf,
        usage,
      ] = await Promise.all([
        quest.dependsOn != null
          ? this.questQuery.shortIdOf(quest.projectId, quest.dependsOn)
          : undefined,
        // `quest_get` is direct addressing, so it never gates on the
        // epic's status (design §5.3): this is purely enrichment, and
        // skipped when the quest has no epic, the common case. The same
        // read carries the epic's pull requests (#Q3707).
        this.epicRefs.refWithPullRequestsFor(quest.projectId, quest.epicId),
        // Read as well as write: an agent that can comment but cannot see
        // the owner's reply has half the loop, and "do X differently" left
        // on a quest is exactly what the next session must find.
        this.loadDiscussion(quest.id, quest.projectId),
        // Skipped when the quest carries no files, the common case.
        this.questAttachments.attachmentFilesOf(quest.attachments ?? []),
        // Where its commits run (#E154), from Ship through core's registry;
        // undefined with no Ship module, and for a reader without
        // `app:read`, since it names apps (#Q3794).
        this.livePlan
          .readsApps(quest.projectId, this.alepha.store.get(currentUserAtom))
          .then((reads) =>
            reads
              ? this.liveQuests.whereLive(quest.projectId, quest.shortId)
              : undefined,
          ),
        // Its owner by handle (#Q4822); no read when it has none.
        this.members.handles(quest.projectId, [quest.acceptedBy]),
        // What it cost (#E212): one indexed read.
        this.usage.usageOf(quest.id),
      ]);
      const attachments = files.map((file) => ({
        id: file.fileId,
        name: file.name,
        mimeType: file.mimeType,
        size: file.size,
      }));

      // GitHub's state beside each record, from Lore's rows (#Q4367).
      const prStates = await this.pullRequestStates
        .statesFor(quest.projectId, [
          ...(quest.pullRequests ?? []).map((pr) => pr.url),
          ...epicPullRequests.map((pr) => pr.url),
        ])
        .catch(() => []);
      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        description: quest.description,
        area: quest.area,
        priority: quest.priority,
        size: quest.size,
        status: this.getQuestStatus(quest),
        objectives: quest.objectives,
        projectId: quest.projectId,
        releaseId: quest.releaseId,
        discussion,
        discussionTruncated,
        createdAt: quest.createdAt,
        updatedAt: quest.updatedAt,
        assignee: handleOf(quest.acceptedBy),
        assignedAt: this.assignedAt.of(quest),
        acceptedAt: quest.acceptedAt,
        agentJobId: quest.agentJobId,
        agentName: quest.agentName,
        completedAt: quest.completedAt,
        shelvedAt: quest.shelvedAt,
        heldAt: quest.heldAt,
        readyAt: quest.readyAt,
        dueAt: quest.dueAt,
        completionMessage: quest.completionMessage,
        completionMessageUpdatedAt: quest.completionMessageUpdatedAt,
        tags: quest.tags,
        dependsOn_shortId,
        commits: quest.commits ?? [],
        pullRequests: pullRequestRefsOf(quest.pullRequests, prStates),
        // The epic's, when the quest has none of its own (#Q3707): the
        // epic's one pull request is recorded once, not on every quest.
        ...(!quest.pullRequests?.length && epicPullRequests.length
          ? {
              epicPullRequests: pullRequestRefsOf(epicPullRequests, prStates),
            }
          : {}),
        attachments,
        epic,
        ...(usage.entries.length
          ? {
              usage: {
                entries: usage.entries.map(
                  ({ authorId: _author, ...entry }) => entry,
                ),
                total: usage.total,
              },
            }
          : {}),
        ...(live
          ? {
              live: live.map((copy) => ({
                app: copy.app,
                env: copy.env,
                dirty: copy.dirty,
                ...(copy.since ? { since: copy.since } : {}),
              })),
            }
          : {}),
      };
    },
  });

  /**
   * Open one of a quest's attachments.
   */
  quest_attachment_get = $tool({
    description:
      "Fetch the actual content of one file attached to a quest. For images the bytes come back inline as an image block, so a screenshot the owner attached to explain a bug is something you can look at, not just a filename. Text-like files (txt/csv/json/markdown) are returned decoded; other binary types return a metadata note only. Pass `attachmentId` from a `quest_get` `attachments[].id`.",
    title: "Get quest attachment",
    annotations: { readOnlyHint: true, idempotentHint: true },
    rules: {
      "response.too-large": {
        limit: 16 * 1024 * 1024,
        reason:
          "Quest attachments up to 10 MiB are returned inline as base64 MCP content blocks (~13.3 MiB plus JSON-RPC envelope)",
      },
    },
    schema: {
      params: questAttachmentGetParamsSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      const file = await this.alepha
        .inject(QuestAttachmentController)
        .getQuestAttachment({
          params: { id, fileId: params.attachmentId },
        });

      return this.attachmentContent.render(file);
    },
  });

  /**
   * Say how to attach a file to a quest. It moves no bytes.
   *
   * ## ⚠️ It uploads nothing, and that IS the design
   *
   * Uploading over MCP means base64 inside a JSON-RPC frame, which is what
   * capped every attachment at 2 MB decoded. That cap was never a policy
   * anyone chose: `QuestController`'s own bucket allows 10 MB. The bytes
   * moved to `lore attachments push`, which streams them.
   *
   * The tool survives as a name, a description and a target check, because an
   * agent scanning its tool list for "attach a file to a quest" and finding
   * nothing would paste the file into a comment as text instead. It still
   * resolves the project and confirms the quest exists, so a wrong shortId
   * fails HERE rather than three steps later in a shell.
   */
  quest_attachment_add = $tool({
    description:
      "How to attach a file to a quest: a screenshot, a probe log, a CSV of measurements, an HTML mockup the next agent or the owner will open. Use it when you have evidence or material rather than a claim, since a file on the quest is something the owner can look at where numbers pasted into a comment are something they have to take your word for. " +
      "⚠️ This tool moves NO bytes. It confirms the quest exists and returns a `lore attachments push` command line to run in a shell, because base64 through a JSON-RPC frame capped uploads at 2 MB while the server accepts ten. Any file type, and the media type is guessed from the extension. Read one back with `quest_attachment_get`: images inline, text-like payloads (html, plain, csv, markdown, json) decoded, anything else a note naming the file. Allowed on completed quests: evidence usually arrives at the end.",
    title: "How to attach a file to a quest",
    annotations: { readOnlyHint: true, idempotentHint: true },
    schema: {
      params: questAttachmentAddParamsSchema,
      result: questAttachmentAddResultSchema,
    },
    handler: async ({ params }) => {
      // Resolved from whichever reference the caller gave, then read back, so
      // the answer always carries the shortId the command addresses - an
      // agent that passed a global `id` gets a runnable line rather than a
      // number the CLI does not take.
      //
      // ⚠️ The project comes from the QUEST rather than from `resolveProjectId`,
      // and it has to: `id` alone is a complete reference, so requiring
      // `project` beside it would refuse the very shape this tool takes.
      const id = await this.resolveQuestId(params);
      const quest = await this.questController.getQuestById({ params: { id } });

      return {
        command: this.attachmentPush.compose({
          file: params.file,
          projectId: quest.projectId,
          target: "quest",
          shortId: quest.shortId,
          name: params.name,
        }),
        authentication: this.attachmentPush.authentication,
        projectId: quest.projectId,
        shortId: quest.shortId,
      };
    },
  });

  /**
   * List the distinct set of tags used by any quest in a project — fuel
   * for autocomplete and dedup. Mirrors `folio_tags`.
   */
  quest_tags = $tool({
    description:
      "List every tag used by any quest in the project. Call before `quest_create` / `quest_update` so you reuse existing tags (`bug`, `feat`, `chore`, …) instead of inventing slight variants like `Bug` / `bugs`.",
    title: "List quest tags",
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
    },
    schema: {
      params: questTagsParamsSchema,
      result: questTagsResultSchema,
    },
    handler: async ({ params }) => {
      const projectId = await this.resolveProjectId(
        params.project,
        params.project_name,
      );
      const tags = await this.questController.listQuestTags({
        query: { projectId },
      });
      return { tags };
    },
  });

  /**
   * Tick or untick one objective, without resending the array.
   */
  quest_objective_set = $tool({
    description:
      "Set one objective's completed state on an accepted quest. Use this rather than `quest_update` whenever you are only ticking a box: a `quest_update` replace has to carry every objective, and one typo there renames an objective while one omission deletes it. " +
      "Sets rather than toggles, so it is safe to repeat. Only works while the quest is accepted, because ticking work on a quest nobody has started is meaningless: `quest_accept` first.",
    title: "Set a quest objective",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
    },
    schema: {
      params: questObjectiveSetParamsSchema,
      result: questObjectiveSetResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);

      // `completeObjective` FLIPS. Read first and call it only when the
      // state actually differs, which is what makes this tool idempotent:
      // an agent retrying after a dropped response must not untick the box
      // it just ticked.
      const quest = await this.questController.getQuestById({ params: { id } });
      const target = quest.objectives.find((o) => o.id === params.objectiveId);
      if (!target) {
        throw new NotFoundError(
          `Objective ${params.objectiveId} not found on quest ${formatReference("quest", quest.shortId)}.`,
        );
      }

      const after =
        target.completed === params.completed
          ? quest
          : await this.questController.completeObjective({
              params: { id },
              body: { objectiveId: params.objectiveId },
            });

      return {
        id: after.id,
        shortId: after.shortId,
        objectives: after.objectives,
      };
    },
  });

  /**
   * Update a quest.
   */
  quest_update = $tool({
    description:
      "Update a quest's properties. Non-completed quests accept any field. A COMPLETED quest freezes its BODY - title, description, objectives - as an audit record of what was closed, and accepts everything that is not the body: `completionMessage`, `release_tag`, `feedback_shortId`, `area`, `tags` and `epic_number`. Which feedback the work turned out to resolve, and how it should be classified for reporting, are usually only settled afterwards, so freezing them made the history less accurate rather than more. `epic_number` has one more gate, the epic's own: a quest enters or leaves an epic only while that epic is 'draft' or 'ready', whatever the quest's status. A completed quest cannot be re-filed into an in-progress or completed epic after the fact; that was allowed until epic #31 and was deliberately closed with the plan freeze. Filing a quest into an epic also puts it in that epic's release, unless the quest already names one of its own - a quest may deliberately ship later than its epic. Refused on a completed quest: `priority`, `size`, `estimateMinutes`, `dueAt` and `dependsOn_shortId`, which record what was planned at the time. Omitted fields stay unchanged. " +
      "Passing `objectives` REPLACES the entire array, so fetch the quest first and pass back the full list, each surviving item carrying the `id` it already had. That path is for rewording, reordering, adding or removing objectives; to tick or untick one, call `quest_objective_set` instead of resending everything. " +
      "Nothing here stops you overwriting an edit someone made while you were working: pass `expectedUpdatedAt` from your last `quest_get` and a 409 will tell you to re-read instead.",
    title: "Update quest",
    annotations: { readOnlyHint: false, idempotentHint: true },
    schema: {
      params: questUpdateParamsSchema,
      result: questUpdateResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      // `dependsOn_shortId` / `feedback_shortId` / `epic_number` all resolve
      // against the quest's OWN project; fetch it once if any is supplied.
      // `epic_number === 0` needs it too (unlike the other two) — clearing
      // the epic link means detaching from the quest's CURRENT epic, and
      // `current.epicId` is the only place that id comes from.
      const needsProject =
        (params.dependsOn_shortId != null && params.dependsOn_shortId !== 0) ||
        (params.feedback_shortId != null && params.feedback_shortId !== 0) ||
        params.epic_number != null ||
        // A non-empty tag needs the project to resolve against. An empty one
        // clears, which `updateQuestById` does from `null` alone.
        !!params.release_tag;
      // An epic move is a write of its own (`attachQuest` sets `epicId`,
      // which stamps `updatedAt`). The concurrency token is checked by the
      // controller only, whose write is version-guarded (#Q2546): a check
      // here, before the epic move, left a window no version closed. So
      // when a token comes with an epic move, the field update (and its
      // check) runs first and the epic move after it; without a token the
      // epic move stays first, for the reason given below.
      const epicMove = params.epic_number != null;
      const tokenFirst = epicMove && params.expectedUpdatedAt != null;
      const current = needsProject
        ? await this.questController.getQuestById({ params: { id } })
        : undefined;

      // Translate `dependsOn_shortId` for update: 0 = clear, integer =
      // resolve to global id within the same project as the quest.
      let dependsOn: number | null | undefined;
      if (params.dependsOn_shortId === 0) {
        dependsOn = null;
      } else if (params.dependsOn_shortId != null && current) {
        const pred = await this.questController.getQuestByShortId({
          params: {
            projectId: current.projectId,
            shortId: params.dependsOn_shortId,
          },
        });
        dependsOn = pred.id;
      }

      // Translate `feedback_shortId`: 0 = unlink, integer = resolve to the
      // underlying global id within the quest's project.
      let feedbackId: number | null | undefined;
      if (params.feedback_shortId === 0) {
        feedbackId = null;
      } else if (params.feedback_shortId != null && current) {
        feedbackId = await this.resolveFeedbackId(
          current.projectId,
          params.feedback_shortId,
        );
      }

      // Translate `epic_number`: 0 = detach from the quest's current epic
      // (a no-op if it has none), integer = resolve to a global epic id
      // within the quest's project and attach. Unlike `dependsOn` /
      // `feedbackId` above, this mutation goes through `EpicController`
      // rather than this action's own body — it has no `epicId` field.
      let epicAttachId: number | undefined;
      let epicDetachId: number | undefined;
      if (params.epic_number === 0) {
        if (current?.epicId != null) {
          epicDetachId = current.epicId;
        }
      } else if (params.epic_number != null && current) {
        const epic = await this.alepha.inject(EpicController).getEpicByNumber({
          params: { projectId: current.projectId, number: params.epic_number },
        });
        epicAttachId = epic.id;
      }

      // Translate `release_tag`: "" = detach, a tag = resolve to a global
      // release id in the quest's project. Unlike the epic move above this
      // is a plain field on `updateQuestById`, so it needs no second call
      // and no compensation - and the refusal on a published release (in
      // either direction) is applied there, by the shared service.
      let releaseId: number | null | undefined;
      if (params.release_tag === "") {
        releaseId = null;
      } else if (params.release_tag != null && current) {
        releaseId = await this.resolveReleaseId(
          current.projectId,
          params.release_tag,
        );
      }

      // Apply the epic mutation BEFORE the general field update, not after.
      // It is a separate call to a separate controller and can fail on its
      // own; doing it first means such a failure throws before any other
      // field is written, so there is no window where some fields land and
      // the epic link silently does not. (The refusal originally in view
      // was the owner gate on `attachQuest`/`detachQuest`, which is now
      // membership like `updateQuestById`'s — the ordering argument does
      // not depend on which failure it is.)
      //
      // ⚠️ Except with a token (`tokenFirst`): a stale write must be refused
      // before anything lands, and the controller's version-guarded check is
      // the only one that holds. Then an epic refusal arrives after the
      // fields were written, which is the cost of that order.
      const moveEpic = async () => {
        if (epicAttachId != null) {
          await this.alepha.inject(EpicController).attachQuest({
            params: { id: epicAttachId },
            body: { questId: id },
          });
        } else if (epicDetachId != null) {
          await this.alepha.inject(EpicController).detachQuest({
            params: { id: epicDetachId, questId: id },
          });
        }
      };
      if (!tokenFirst) {
        await moveEpic();
      }

      const written = await this.questController.updateQuestById({
        params: { id },
        body: {
          title: params.title,
          description: params.description,
          area: params.area,
          priority: params.priority,
          size: params.size,
          dueAt: params.dueAt,
          objectives: params.objectives,
          completionMessage: params.completionMessage,
          tags: params.tags,
          dependsOn,
          feedbackId,
          releaseId,
          expectedUpdatedAt: params.expectedUpdatedAt,
        },
      });

      let quest = written;
      if (tokenFirst) {
        await moveEpic();
        // The epic move stamped the row again: answer the token that is
        // current now, so a follow-up write does not refuse itself.
        quest = await this.questController.getQuestById({ params: { id } });
      }

      return {
        id: quest.id,
        shortId: quest.shortId,
        title: quest.title,
        updatedAt: quest.updatedAt,
        // An epic move can change it (#E178): into a draft epic a to-do
        // quest becomes a draft, into a ready one a draft becomes to do.
        status: this.getQuestStatus(quest),
        // Both markdown fields this tool can write. `completionMessage` is
        // the one an agent uses for a summary diagram, and it is the field
        // most likely to carry one.
        ...this.diagrams.warn(
          [params.description, params.completionMessage]
            .filter(Boolean)
            .join("\n\n"),
        ),
      };
    },
  });

  /**
   * Delete a quest.
   */
  quest_delete = $tool({
    description:
      "Permanently delete a quest. Use this to clean up mistakenly-created quests. Only the quest creator, or someone whose rank grants `quest:delete` (the Member rank does by default), can delete. Cannot be undone. Refused inside an 'in_progress' or 'completed' epic, whose quest set is frozen: a quest that will not be done there is shelved (quest_shelve), which keeps the record that it was specified and declined.",
    title: "Delete quest",
    annotations: {
      destructiveHint: true,
      idempotentHint: true,
    },
    schema: {
      params: questDeleteParamsSchema,
      result: questDeleteResultSchema,
    },
    handler: async ({ params }) => {
      const id = await this.resolveQuestId(params);
      await this.questController.deleteQuest({
        params: { id },
      });
      return { ok: true };
    },
  });
}
