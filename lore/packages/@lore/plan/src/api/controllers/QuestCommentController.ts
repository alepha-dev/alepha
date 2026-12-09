import {
  BoundParameters,
  CommentService,
  LoreAudits,
  MentionNotifier,
  $ownsProject,
} from "@lore/core/api";
import {
  type Comment,
  comments,
  commentSourceSchema,
  type Project,
} from "@lore/core/schemas";
import { formatReference } from "@lore/core/web";
import { $inject, z } from "alepha";
import { files } from "alepha/api/files";
import { RankService } from "alepha/api/organizations";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { OwnedResourceProvider } from "alepha/security";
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
import { PlanCommentSubjects } from "../services/PlanCommentSubjects.ts";
import { WorkFileAccess } from "../services/WorkFileAccess.ts";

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
  comments = $repository(comments);
  commentService = $inject(CommentService);
  quests = $repository(quests);
  dt = $inject(DateTimeProvider);
  audits = $inject(LoreAudits);
  owned = $inject(OwnedResourceProvider);
  ranks = $inject(RankService);
  mentions = $inject(MentionNotifier);
  fileRepo = $repository(files);
  bound = $inject(BoundParameters);

  /**
   * How many files one comment may carry: the feedback comment's cap.
   */
  static readonly MAX_ATTACHMENTS = 10;

  /**
   * Member gate on the project the quest named by `params.id` belongs to.
   * Used where the route names the quest.
   */
  protected ownsQuest = (requires: string | string[]) =>
    $ownsProject({ requires, repository: () => this.quests, param: "id" });

  /**
   * Member gate reached from a COMMENT id. A row of core's `comments`
   * carries its project, so this is one hop; the handler then checks the
   * row is a QUEST's comment ({@link questComment}), since the table holds
   * every subject's.
   */
  protected ownsComment = (requires: string | string[]) =>
    $ownsProject({
      requires,
      repository: () => this.comments,
      param: "id",
    });

  /**
   * The same two gates plus the Plan capability, for the writes.
   *
   * A comment is part of a quest, so it belongs to Work: a project that has
   * turned Work off has no quest page to comment on. Reading the thread stays
   * open, because disabling hides and never deletes.
   */
  protected ownsQuestForWork = (requires: string | string[]) =>
    $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
      capability: "plan",
    });

  protected ownsCommentForWork = (requires: string | string[]) =>
    $ownsProject({
      requires,
      repository: () => this.comments,
      param: "id",
      capability: "plan",
    });

  /**
   * The comment the gate loaded, when it is a quest's. A feedback or an
   * error comment reached by its id through a quest route does not exist
   * here: a 404, never the row.
   */
  protected questComment(): Comment {
    const comment = this.owned.get<Comment>();
    if (comment.subjectType !== PlanCommentSubjects.QUEST) {
      throw new NotFoundError("Comment not found");
    }
    return comment;
  }

  /**
   * A row of core's table as the quest thread has always answered it:
   * `questId` for the subject.
   */
  protected toResource<T extends Comment>(comment: T) {
    return { ...comment, questId: comment.subjectId };
  }

  /**
   * Comment counts and the newest comment stamp for a page of quests, in
   * one query rather than one per quest.
   *
   * Lives here, next to the repository that owns the table, because two
   * surfaces want the same two numbers: MCP's `quest_list` (an agent
   * needs to know a row moved before it writes back over someone) and,
   * later, the quest table in the UI. A plain method rather than an
   * `$action`: it carries no gate of its own, so every caller must have
   * already proven membership on the project the quests belong to, which
   * is exactly what listing them required.
   *
   * Returns nothing for a quest with no comments; callers read a missing
   * entry as zero rather than storing a row of zeroes per quest.
   */
  async commentStatsFor(
    questIds: readonly number[],
  ): Promise<Map<number, { count: number; lastAt: string }>> {
    const stats = new Map<number, { count: number; lastAt: string }>();
    if (questIds.length === 0) {
      return stats;
    }

    // Chunked (#Q4634): `quest_list` pages up to 100 quests, and 100 ids
    // plus the subject filter is 101 bound parameters, one more than D1
    // accepts.
    const rows = await this.bound.collect(questIds, (batch) =>
      this.comments.findMany({
        where: {
          subjectType: { eq: PlanCommentSubjects.QUEST },
          subjectId: { inArray: batch },
        },
        columns: ["subjectId", "createdAt"],
      }),
    );

    for (const row of rows) {
      const current = stats.get(row.subjectId);
      if (!current) {
        stats.set(row.subjectId, { count: 1, lastAt: row.createdAt });
        continue;
      }
      current.count += 1;
      // Parsed rather than compared as strings: the column is an ISO
      // datetime, and nothing in the schema pins the offset to `Z`.
      if (Date.parse(row.createdAt) > Date.parse(current.lastAt)) {
        current.lastAt = row.createdAt;
      }
    }

    return stats;
  }

  listQuestComments = $action({
    path: "/listQuestComments/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({ id: z.integer() }),
      query: z.object({
        /**
         * Oldest-first is the reading order of a conversation, so this caps
         * the TAIL: the most recent `limit` comments. A quest that ever
         * carries hundreds is the day this grows a cursor.
         */
        limit: z.integer().min(1).max(200).optional(),
      }),
      response: z.array(questCommentResourceSchema),
    },
    handler: async ({ params, query }) =>
      this.withAttachments(
        await this.latestCommentsOf(params.id, query?.limit ?? 200),
      ),
  });

  /**
   * Resolves each comment's `attachments` ids to what the thread draws, in
   * one read for the whole page. A file gone from storage is left out.
   */
  async withAttachments<T extends { attachments?: string[] }>(rows: T[]) {
    const fileIds = [...new Set(rows.flatMap((row) => row.attachments ?? []))];
    const fileRows = fileIds.length
      ? await this.bound.collect(fileIds, (batch) =>
          this.fileRepo.findMany({ where: { id: { inArray: batch } } }),
        )
      : [];
    const fileById = new Map(fileRows.map((f) => [f.id, f]));
    return rows.map((row) => ({
      ...row,
      attachmentUrls: (row.attachments ?? []).flatMap((id) => {
        const f = fileById.get(id);
        return f
          ? [
              {
                id: f.id,
                name: f.name,
                url: `/api/files/${f.id}`,
                mimeType: f.mimeType,
                size: f.size,
              },
            ]
          : [];
      }),
    }));
  }

  /**
   * Every id names a file the caller uploaded into the quest attachments
   * bucket: nobody attaches someone else's file by guessing its id.
   */
  protected async assertAttachmentsBelongToUser(
    ids: string[],
    userId: string,
  ): Promise<void> {
    const found = await this.bound.collect(ids, (batch) =>
      this.fileRepo.findMany({
        where: {
          id: { inArray: batch },
          creator: { eq: userId },
          bucket: { eq: WorkFileAccess.QUEST_ATTACHMENT_BUCKET },
        },
      }),
    );
    if (found.length !== ids.length) {
      throw new BadRequestError("One or more attachments are invalid");
    }
  }

  /**
   * The most recent `limit` comments of a quest, oldest first: the body of
   * {@link listQuestComments}, without its gate. A plain method, like
   * {@link commentStatsFor}, so `quest_get` reads the thread in the same
   * parallel step as the rest of its enrichment instead of re-reading the
   * quest through a second gate first (#Q2636). Every caller must already
   * have read the quest through one.
   */
  async latestCommentsOf(questId: number, limit: number) {
    const rows = await this.comments.findMany({
      where: {
        subjectType: { eq: PlanCommentSubjects.QUEST },
        subjectId: { eq: questId },
      },
      // `id` breaks the tie, and it is not decoration: `createdAt` has
      // millisecond resolution, so a burst of comments (an agent posting
      // several in a loop, most obviously) lands several rows on the same
      // stamp and the tail this takes would be an arbitrary subset of them.
      orderBy: [
        { column: "createdAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      limit,
    });

    return rows.toReversed().map((row) => this.toResource(row));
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
        source: commentSourceSchema.optional(),
        /**
         * The comment answers the question the quest waits on: the
         * `needs-answer` tag goes with it, in the same call (#Q4348). The
         * Discussion's Answer button sends it; on a quest without the tag it
         * changes nothing.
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

      const comment = this.toResource(
        await this.commentService.add({
          type: PlanCommentSubjects.QUEST,
          projectId: quest.projectId,
          subjectId: quest.id,
          authorId: user.id,
          body: body.body,
          source: body.source,
          attachments,
        }),
      );

      if (body.answer && quest.tags?.includes(QUEST_NEEDS_ANSWER_TAG)) {
        // After the comment, so a refused comment never clears the tag. The
        // history line is the one an edit of the tags writes, so the feed
        // reads "removed the tag" under the answer.
        await this.quests.updateById(quest.id, {
          tags: quest.tags.filter((tag) => tag !== QUEST_NEEDS_ANSWER_TAG),
          history: [
            ...quest.history,
            {
              at: this.dt.nowISOString(),
              by: user.id,
              action: "updated",
              changes: [{ field: "tags", from: QUEST_NEEDS_ANSWER_TAG }],
            },
          ],
        });
      }

      // Filed under `quest`, not a `comment` type of its own: a reader
      // filtering the Activity page by "quest" is asking what happened to
      // the quests, and a comment is one of the things that happens to one.
      // The link target is the quest for the same reason - there is no page
      // that shows a comment on its own.
      await this.audits.quest.logSuccess("comment", {
        ...this.audits.actor(user),
        ...this.audits.scope(quest.projectId),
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
        body: body.body,
        agent:
          body.source?.kind === "mcp"
            ? { client: body.source.client }
            : undefined,
      });

      const [resolved] = await this.withAttachments([comment]);
      return resolved;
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

      const updated = this.toResource(
        await this.commentService.edit(params.id, { body: body.body }),
      );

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
            body: body.body,
            previousBody: comment.body,
          });
        }
      }

      const [resolved] = await this.withAttachments([updated]);
      return resolved;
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
