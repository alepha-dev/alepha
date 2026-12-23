import {
  $ownsProject,
  CommentService,
  MentionNotifier,
  auditActor,
  auditScope,
} from "@lore/core/api";
import {
  type Comment,
  comments,
  claimedCommentSourceSchema,
  formatReference,
  type Project,
} from "@lore/core/schemas";
import { $inject, z } from "alepha";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider, type UserAccountToken } from "alepha/security";
import {
  $action,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  okSchema,
} from "alepha/server";

import { type Quest, quests } from "../entities/quests.ts";
import { questCommentResourceSchema } from "../schemas/questCommentResourceSchema.ts";
import { QUEST_NEEDS_ANSWER_TAG } from "../schemas/questPresets.ts";
import { PlanAudits } from "../services/PlanAudits.ts";
import { PlanCommentSubjects } from "../services/PlanCommentSubjects.ts";
import { QuestCommentService } from "../services/QuestCommentService.ts";
import { QuestHistoryEntries } from "../services/QuestHistoryEntries.ts";

/**
 * The Discussion half of a quest: human comments, which the quest page
 * interleaves with the quest's own history events into one feed.
 *
 * **Its own controller, and its own endpoint rather than a field on
 * `getQuestLine`.** Two reasons, and the second is the deciding one:
 * a discussion grows without bound while a questline is two or three rows,
 * so the list needs a `limit` of its own; and `quest_comment_add` /
 * `quest_get` over MCP have to reach the same data, where `getQuestLine`
 * is not exposed at all. One transport, two consumers.
 *
 * Gates: reading and commenting need project membership, editing is the
 * author's alone, deleting is the author's or the project owner's. Same
 * `quest:*` permission strings as `QuestController` — a comment is not a
 * separate resource as far as the realm is concerned.
 *
 * `$ownsProject` covers the membership half and nothing more. The author
 * rules below it are about the COMMENT, not the quest, and no gate expresses
 * them.
 *
 * The rows are core's `comments`, under the `quest` subject (#E185): this
 * controller keeps its routes, its permissions and its resource schema, and
 * `CommentService` writes.
 */
export class QuestCommentController {
  protected readonly comments = $repository(comments);
  protected readonly commentService = $inject(CommentService);
  protected readonly questComments = $inject(QuestCommentService);
  protected readonly entries = $inject(QuestHistoryEntries);
  protected readonly quests = $repository(quests);
  protected readonly dt = $inject(DateTimeProvider);
  protected readonly audits = $inject(PlanAudits);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly ranks = $inject(RankService);
  protected readonly mentions = $inject(MentionNotifier);

  /**
   * How many files one comment may carry: the feedback comment's cap.
   */
  static readonly MAX_ATTACHMENTS = 10;

  /**
   * Member gate on the project the quest named by `params.id` belongs to.
   * Used where the route names the quest.
   */
  protected ownsQuest(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
    });
  }

  /**
   * Member gate reached from a COMMENT id. A row of core's `comments`
   * carries its project, so this is one hop; the handler then checks the
   * row is a QUEST's comment ({@link questComment}), since the table holds
   * every subject's.
   */
  protected ownsComment(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.comments,
      param: "id",
    });
  }

  /**
   * The same two gates plus the Plan capability, for the writes.
   */
  protected ownsQuestForWork(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
      capability: "plan",
    });
  }

  protected ownsCommentForWork(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.comments,
      param: "id",
      capability: "plan",
    });
  }

  /**
   * The comment the gate loaded, when it is a quest's.
   */
  protected questComment(): Comment {
    const comment = this.owned.get<Comment>();
    if (comment.subjectType !== PlanCommentSubjects.QUEST) {
      throw new NotFoundError("Comment not found");
    }
    return comment;
  }

  /**
   * One row of core's table as the quest thread answers it to `reader`.
   */
  protected async answer(comment: Comment, reader: UserAccountToken) {
    const [resolved] = await this.withAttachments(
      await this.questComments.toResources([comment], reader),
    );
    return resolved!;
  }

  /**
   * Comment counts and the newest comment stamp for a page of quests.
   */
  async commentStatsFor(
    questIds: readonly number[],
  ): Promise<Map<number, { count: number; lastAt: string }>> {
    return this.questComments.commentStatsFor(questIds);
  }

  listQuestComments = $action({
    path: "/listQuestComments/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({ id: z.integer() }),
      query: z.object({
        limit: z.integer().min(1).max(200).optional(),
      }),
      response: z.array(questCommentResourceSchema),
    },
    handler: async ({ params, query, user }) =>
      this.questComments.withAttachments(
        await this.questComments.latestCommentsOf(
          params.id,
          query?.limit ?? 200,
          user,
        ),
      ),
  });

  /**
   * Resolves each comment's `attachments` ids to what the thread draws.
   */
  async withAttachments<T extends { attachments?: string[] }>(rows: T[]) {
    return this.questComments.withAttachments(rows);
  }

  protected async assertAttachmentsBelongToUser(
    ids: string[],
    userId: string,
  ): Promise<void> {
    return this.questComments.assertAttachmentsBelongToUser(ids, userId);
  }

  /**
   * The most recent `limit` comments of a quest, oldest first.
   */
  async latestCommentsOf(
    questId: number,
    limit: number,
    reader: UserAccountToken | undefined,
  ) {
    return this.questComments.latestCommentsOf(questId, limit, reader);
  }

  createQuestComment = $action({
    method: "POST",
    path: "/createQuestComment/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        /**
         * May be empty when the comment carries attachments: a screenshot is
         * an answer on its own.
         */
        body: z.string().meta({ size: "rich" }),
        /**
         * File ids from `POST /quests/attachments`, uploaded by the same
         * caller. They belong to the comment, not to the quest.
         */
        attachments: z.array(z.uuid()).optional(),
        /**
         * Set by `QuestTools.quest_comment_add` and by nothing else. The web
         * client never sends it, so a comment with no `source` is one a
         * human typed. See `commentSourceSchema` for why this is not
         * derived from the credential the caller authenticated with.
         */
        source: claimedCommentSourceSchema.optional(),
        /**
         * The comment answers the question the quest waits on: the
         * `needs-answer` tag goes with it, in the same call (#Q4348). The
         * Discussion sends it when its author chooses to remove the tag; on a
         * quest without the tag it changes nothing.
         */
        answer: z.boolean().optional(),
      }),
      response: questCommentResourceSchema,
    },
    handler: async ({ body, user }) => {
      const quest = this.owned.get<Quest>();

      const attachments = [...new Set(body.attachments ?? [])];
      if (!body.body.trim() && attachments.length === 0) {
        throw new BadRequestError("A comment needs a body or an attachment");
      }
      if (attachments.length > QuestCommentController.MAX_ATTACHMENTS) {
        throw new BadRequestError(
          `Too many attachments (max ${QuestCommentController.MAX_ATTACHMENTS})`,
        );
      }
      if (attachments.length > 0) {
        await this.assertAttachmentsBelongToUser(attachments, user.id);
      }

      const comment = await this.commentService.add({
        type: PlanCommentSubjects.QUEST,
        projectId: quest.projectId,
        subjectId: quest.id,
        authorId: user.id,
        body: body.body,
        source: body.source,
        attachments,
      });

      if (body.answer && quest.tags?.includes(QUEST_NEEDS_ANSWER_TAG)) {
        // After the comment, so a refused comment never clears the tag. The
        // history line is the one an edit of the tags writes, so the feed
        // reads "removed the tag" under the answer.
        await this.quests.updateById(quest.id, {
          tags: quest.tags.filter((tag) => tag !== QUEST_NEEDS_ANSWER_TAG),
          history: [
            ...quest.history,
            await this.entries.signed({
              at: this.dt.nowISOString(),
              by: user.id,
              action: "updated",
              changes: [{ field: "tags", from: QUEST_NEEDS_ANSWER_TAG }],
            }),
          ],
        });
      }

      // Filed under `quest`, not a `comment` type of its own: a reader
      // filtering the Activity page by "quest" is asking what happened to
      // the quests, and a comment is one of the things that happens to one.
      // The link target is the quest for the same reason - there is no page
      // that shows a comment on its own.
      await this.audits.quest.logSuccess("comment", {
        ...auditActor(user),
        ...auditScope(quest.projectId),
        resourceType: "quest",
        resourceId: String(quest.shortId),
        description: quest.title,
        // The comment BODY is deliberately absent. It is member-gated behind
        // the quest, and an audit row outlives the comment's own deletion.
        metadata: { commentId: comment.id, source: body.source },
      });

      // ⚠️ Here rather than at the HTTP layer, because
      // `QuestTools.quest_comment_add` calls this method directly: a hook one
      // level out would miss every comment an agent writes, which is most of
      // them. Over MCP the session user IS the key's owner, so `authorId`
      // names the account and not the writer: `source` is what says an agent
      // wrote this, and only then may a self-mention reach the owner. It used
      // to be dropped as a note to self, which left an agent unable to reach
      // the one person it works for (#Q2348).
      await this.mentions.notify({
        subject: this.mentionSubject(quest),
        authorId: user.id,
        commentId: comment.id,
        body: body.body,
        agent:
          body.source?.kind === "mcp"
            ? { client: body.source.client }
            : undefined,
      });

      return await this.answer(comment, user);
    },
  });

  /**
   * Where a mention on this quest points, and what it is called.
   *
   * `projectTitle` becomes the inbox chip's label: without it the bell reads
   * `project:65`. The reference goes through `formatReference`, the one
   * implementation of that grammar.
   */
  protected mentionSubject(quest: Quest) {
    const project = this.owned.authority<Project>();
    // `project-<id>` is the documented fallback when a title derives no
    // slug, and it is what `ProjectSlugService` writes; a link built without
    // it would read `/undefined/quests/402`.
    const slug = project.slug || `project-${project.id}`;
    return {
      projectId: quest.projectId,
      projectTitle: project.title,
      reference: formatReference("quest", quest.shortId),
      title: quest.title,
      href: `/${slug}/quests/${quest.shortId}`,
    };
  }

  updateQuestComment = $action({
    method: "POST",
    path: "/updateQuestComment/:id",
    use: [this.ownsCommentForWork("quest:update")],
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        body: z.string().min(1).meta({ size: "rich" }),
      }),
      response: questCommentResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const comment = this.questComment();

      // Editing is the author's alone — not the owner's. An owner rewriting
      // what someone else said, under their name, is a different feature
      // from moderation, and not one anybody asked for.
      if (comment.authorId !== user.id) {
        throw new ForbiddenError("Only the author can edit this comment");
      }

      const updated = await this.commentService.edit(params.id, {
        body: body.body,
      });

      // Only the handles that were not there before. Fixing a typo elsewhere
      // in the body must not re-ping everyone, which is why the edit path
      // diffs rather than repeating the create path.
      //
      // The quest is read here rather than taken from the gate: `ownsComment`
      // resolves the COMMENT and its authority is the project. One read, and
      // only on a body that changed.
      if (comment.body !== body.body) {
        const quest = await this.quests.findById(comment.subjectId);
        if (quest) {
          // No `agent`, even on a comment an agent wrote: there is no MCP
          // edit tool, so an edit is typed by a person, and a person's own
          // name is a note to self.
          await this.mentions.notify({
            subject: this.mentionSubject(quest),
            authorId: user.id,
            commentId: comment.id,
            body: body.body,
            previousBody: comment.body,
          });
        }
      }

      return await this.answer(updated, user);
    },
  });

  deleteQuestComment = $action({
    method: "POST",
    path: "/deleteQuestComment/:id",
    use: [this.ownsCommentForWork("quest:update")],
    schema: {
      params: z.object({ id: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const comment = this.questComment();
      const project = this.owned.authority<Project>();

      // Deleting IS moderation, so somebody who may moderate the work may do
      // it too - `quest:delete` rather than `project.createdBy === user.id`,
      // which stopped being an authorization input in epic #E39.
      //
      // Asked here rather than on the gate because it is an OR with
      // authorship, which no `use:` entry can express, and because the
      // privileged-identity bypass must NOT apply to deleting somebody's
      // words: `RankService.can` honours `ownership === false`, so the author
      // check comes first and short-circuits for the ordinary case.
      const mayModerate =
        comment.authorId === user.id
          ? false
          : await this.ranks.can(project.organizationId!, "quest:delete", user);

      if (comment.authorId !== user.id && !mayModerate) {
        throw new ForbiddenError(
          "Only the author, or somebody who may delete quests here, can delete this comment",
        );
      }

      await this.commentService.remove(params.id);
      return { ok: true };
    },
  });
}
