import {
  BestEffort,
  CommentService,
  MentionNotifier,
  ProjectSecurityService,
  auditActor,
  auditScope,
} from "@lore/core/api";
import {
  claimedCommentSourceSchema,
  comments,
  displayName,
  formatReference,
  projects,
  type Comment,
} from "@lore/core/schemas";
// The helper the UI labels a user with, so a name reads identically in a
// thread and on the rest of the page. Same precedent as `ProjectController`.
import { $inject, z } from "alepha";
import { files } from "alepha/api/files";
import { RankService } from "alepha/api/organizations";
import { users } from "alepha/api/users";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { $secure, type UserAccountToken } from "alepha/security";
import {
  $action,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  okSchema,
} from "alepha/server";

import { feedback } from "../entities/feedback.ts";
import { feedbackCommentResourceSchema } from "../schemas/feedbackCommentResourceSchema.ts";
import { FeedbackRateLimiter } from "../services/FeedbackRateLimiter.ts";
import { PlanAudits } from "../services/PlanAudits.ts";
import { PlanCommentSubjects } from "../services/PlanCommentSubjects.ts";
import { WorkEventSources } from "../services/WorkEventSources.ts";

/**
 * The thread on a feedback item: the owner asking the reporter a question,
 * the reporter answering, and triage findings that would otherwise have
 * nowhere to live but a quest nobody has created yet.
 *
 * **Its own controller, mirroring `QuestCommentController`**, and gated
 * differently from every other feedback endpoint. Reading and writing needs
 * project membership OR being the reporter of THIS item: a reporter is
 * usually not a member, and an answer they cannot post is not a
 * conversation. Editing is the author's alone; deleting is the author's or
 * the project owner's, because deleting is moderation.
 *
 * ## ⚠️ An outsider never reaches anyone
 *
 * `@name` in a comment written by a **project member** puts a message in the
 * mentioned member's inbox. A comment written by anybody else reaches
 * nobody, whatever it contains.
 *
 * That gate is on the **author**, not on the matched handle: a non-member's
 * `@owner` matches a real member and is still dropped. Gating on the handle
 * instead looks identical until somebody tests it, and it would turn a
 * public feedback form into an unsolicited-message channel.
 *
 * The thread still renders no markdown, deliberately - see `FeedbackThread`
 * - so a mention there is React elements built from the shared matcher, not
 * a markdown link.
 *
 * The rows are core's `comments`, under the `feedback` subject (#E185).
 * Every rule above stays here: the subject's `load` only says the item is
 * its project's, never who may read it.
 */
export class FeedbackCommentController {
  protected readonly comments = $repository(comments);
  protected readonly commentService = $inject(CommentService);
  protected readonly feedback = $repository(feedback);
  protected readonly users = $repository(users);
  protected readonly projects = $repository(projects);
  protected readonly fileRepo = $repository(files);
  protected readonly rateLimiter = $inject(FeedbackRateLimiter);
  protected readonly audits = $inject(PlanAudits);
  protected readonly mentions = $inject(MentionNotifier);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly eventSources = $inject(WorkEventSources);
  protected readonly log = $logger();
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly ranks = $inject(RankService);
  protected readonly dt = $inject(DateTimeProvider);

  /**
   * How many comments a thread hands out at once. The tail, not the head:
   * the recent end of a conversation is the part that still matters.
   */
  protected readonly cap = 200;

  /**
   * A row of core's table as the feedback thread has always answered it:
   * `feedbackId` for the subject, and `attachments` always an array.
   */
  protected toResource<T extends { subjectId: number; attachments?: string[] }>(
    comment: T,
  ) {
    return {
      ...comment,
      feedbackId: comment.subjectId,
      attachments: comment.attachments ?? [],
    };
  }

  /**
   * The comment by its id, when it is a feedback item's. A quest or an
   * error comment reached through a feedback route does not exist here: a
   * 404, never the row.
   */
  protected async feedbackComment(id: number): Promise<Comment> {
    const comment = await this.comments.findById(id);
    if (!comment || comment.subjectType !== PlanCommentSubjects.FEEDBACK) {
      throw new NotFoundError("Comment not found");
    }
    return comment;
  }

  /**
   * Rows of one item's thread as `reader` may see them: the bot that wrote
   * one (#E251), its author's name and its files.
   */
  protected async answer(
    projectId: number,
    rows: Comment[],
    reader: UserAccountToken,
  ) {
    const signed = await this.commentService.withBots(projectId, reader, rows);
    return await this.withAuthors(signed.map((row) => this.toResource(row)));
  }

  /**
   * Attach display names to a page of comments, in one lookup for the
   * distinct authors rather than one per row.
   */
  protected async withAuthors<
    T extends { authorId?: string; attachments?: string[] },
  >(
    rows: T[],
  ): Promise<
    Array<
      T & {
        authorName?: string;
        attachmentUrls: Array<{
          id: string;
          name: string;
          url: string;
          mimeType: string;
          size: number;
        }>;
      }
    >
  > {
    const ids = [...new Set(rows.map((row) => row.authorId).filter(Boolean))];
    const people = ids.length
      ? await this.users.findMany({
          where: { id: { inArray: ids as string[] } },
          columns: ["id", "username", "firstName", "lastName", "email"],
        })
      : [];
    const fileIds = [...new Set(rows.flatMap((row) => row.attachments ?? []))];
    const fileRows = fileIds.length
      ? await this.fileRepo.findMany({ where: { id: { inArray: fileIds } } })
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
      authorName: row.authorId
        ? displayName(
            people.find((person) => person.id === row.authorId),
            row.authorId,
          )
        : undefined,
    }));
  }

  /**
   * Load the feedback item, proving the caller may see its thread.
   *
   * Two ways in, and the order is deliberate: membership first because it
   * is the common case, then the reporter check. A stranger gets a 404
   * rather than a 403, the same way `loadMyFeedback` does, so an id probe
   * learns nothing about what exists.
   */
  protected async loadReadable(feedbackId: number, user: UserAccountToken) {
    const row = await this.feedback.findOne({
      where: { id: { eq: feedbackId } },
    });
    if (!row) {
      throw new NotFoundError("Feedback not found");
    }

    if (row.reporterUserId === user.id) {
      return row;
    }
    // The rank must read the inbox: a member on the Viewer rank does not
    // (#Q3648).
    if (await this.security.holds(row.projectId, user.id, "feedback:read")) {
      return row;
    }
    throw new NotFoundError("Feedback not found");
  }

  listFeedbackComments = $action({
    use: [$secure()],
    method: "GET",
    path: "/feedback/:id/comments",
    schema: {
      params: z.object({ id: z.integer() }),
      query: z.object({
        limit: z.integer().min(1).max(200).optional(),
      }),
      response: z.array(feedbackCommentResourceSchema),
    },
    handler: async ({ params, query, user }) => {
      const item = await this.loadReadable(params.id, user);

      const rows = await this.comments.findMany({
        where: {
          subjectType: { eq: PlanCommentSubjects.FEEDBACK },
          subjectId: { eq: params.id },
        },
        // `id` breaks the tie for the same reason as on quest comments:
        // `createdAt` is millisecond-resolution, so a burst lands several
        // rows on one stamp and the tail would otherwise be an arbitrary
        // subset of them.
        orderBy: [
          { column: "createdAt", direction: "desc" },
          { column: "id", direction: "desc" },
        ],
        limit: query?.limit ?? this.cap,
      });

      return await this.answer(item.projectId, rows.toReversed(), user);
    },
  });

  createFeedbackComment = $action({
    use: [$secure()],
    method: "POST",
    path: "/feedback/:id/comments",
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        /**
         * May be empty when the comment carries attachments: a screenshot is
         * an answer on its own.
         */
        body: z.string().meta({ size: "rich" }),
        /**
         * File ids from `POST /projects/:id/feedback/attachments`, uploaded
         * by the same caller. Same cap as on the item itself.
         */
        attachments: z.array(z.uuid()).optional(),
        /**
         * Set by `FeedbackTools.feedback_comment_add` and nothing else. The
         * web client never sends it, so an absent `source` means a human
         * typed it.
         */
        source: claimedCommentSourceSchema.optional(),
      }),
      response: feedbackCommentResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const row = await this.loadReadable(params.id, user);
      // Gated by hand: this controller resolves the project through the
      // feedback row rather than from a param, so it checks membership in its
      // handler. Reading the thread stays open, because disabling Support
      // hides feedback and deletes none of it.
      await this.security.assertCapability(row.projectId, "plan", {
        option: "feedback",
        action: "comment on feedback",
      });

      const attachments = [...new Set(body.attachments ?? [])];
      if (!body.body.trim() && attachments.length === 0) {
        throw new BadRequestError("A comment needs a body or an attachment");
      }
      const limits = this.rateLimiter.options();
      if (attachments.length > limits.maxAttachmentsPerFeedback) {
        throw new BadRequestError(
          `Too many attachments (max ${limits.maxAttachmentsPerFeedback})`,
        );
      }
      if (attachments.length > 0) {
        await this.assertAttachmentsBelongToUser(attachments, user.id);
      }

      const created = await this.commentService.add({
        type: PlanCommentSubjects.FEEDBACK,
        projectId: row.projectId,
        subjectId: row.id,
        authorId: user.id,
        body: body.body,
        attachments,
        source: body.source,
      });
      // Filed under `feedback` rather than a comment type of its own, for the
      // reason a quest comment is filed under `quest`: the reader filtering by
      // resource is asking what happened to the feedback.
      await this.audits.feedback.logSuccess("comment", {
        ...auditActor(user),
        ...auditScope(row.projectId),
        resourceType: "feedback",
        resourceId: String(row.shortId),
        description: row.title,
        // No body: it is member-gated behind the feedback item, and the row
        // outlives the comment's own deletion.
        metadata: { commentId: created.id, source: body.source },
      });
      // A triage trigger hears it (#Q4331). Never thrown: the comment is
      // saved, and a failure here must not answer 500 for it, nor make a
      // retry post it twice.
      await this.bestEffort.finish(() =>
        this.eventSources.commentFeedback(row, user.id).catch((error) =>
          this.log.warn("A feedback comment's event could not be recorded", {
            error,
          }),
        ),
      );

      // ⚠️ Its own `isMember` call, never inferred from which branch of
      // `loadReadable` fired: that helper takes the reporter branch FIRST, so
      // a member who filed feedback on their own project returns through it.
      // Reading membership off that would silence the owner's own mentions on
      // their own item, which is the case most likely to be typed and least
      // likely to be tested.
      //
      // Here rather than at the HTTP layer, because
      // `FeedbackTools.feedback_comment_add` calls this method directly, and
      // the MCP path is the one where the author is usually a member.
      // A reporter outside the project is told nothing here (#Q4802): they
      // read the answer in their account's Feedback section, and a member
      // hears of the thread through a `feedback.commented` subscription.
      // It all runs to the end for a client that left (#Q6942): the comment
      // is saved.
      await this.bestEffort.finish(async () => {
        if (
          await this.security.holds(row.projectId, user.id, "feedback:read")
        ) {
          await this.mentions.notify({
            subject: await this.mentionSubject(row),
            authorId: user.id,
            commentId: created.id,
            body: body.body,
            // `feedback_comment_add` stamps `source`; only an agent's text
            // may ping the key's owner (#Q2348, see `MentionNotifier`).
            agent:
              body.source?.kind === "mcp"
                ? { client: body.source.client }
                : undefined,
          });
        }
      });

      const [resource] = await this.answer(row.projectId, [created], user);
      return resource!;
    },
  });

  /**
   * Every claimed attachment must be the caller's own upload to the feedback
   * bucket, the same check `FeedbackController` makes on submit: without it a
   * comment could surface somebody else's file by id.
   */
  protected async assertAttachmentsBelongToUser(
    ids: string[],
    userId: string,
  ): Promise<void> {
    if (ids.length === 0) return;
    const found = await this.fileRepo.findMany({
      where: {
        id: { inArray: ids },
        creator: { eq: userId },
        bucket: { eq: FeedbackRateLimiter.ATTACHMENT_BUCKET },
      },
    });
    if (found.length !== ids.length) {
      throw new BadRequestError("One or more attachments are invalid");
    }
  }

  /**
   * Where a mention on this feedback item points, and what it is called.
   *
   * ⚠️ The reference letter is **`P`**, not `F`: feedback kept `P` from its
   * Petitions days and `F` is the folio. `formatReference` knows that, so the
   * only way to get it wrong is to build the string by hand.
   */
  protected async mentionSubject(row: {
    id: number;
    shortId: number;
    projectId: number;
    title: string;
  }) {
    const project = await this.projects.findById(row.projectId);
    const slug = project?.slug || `project-${row.projectId}`;
    return {
      projectId: row.projectId,
      projectTitle: project?.title ?? "",
      reference: formatReference("feedback", row.shortId),
      title: row.title,
      href: `/${slug}/feedback?feedback=${row.shortId}`,
    };
  }

  updateFeedbackComment = $action({
    use: [$secure()],
    method: "PATCH",
    path: "/feedback/comments/:id",
    schema: {
      params: z.object({ id: z.integer() }),
      body: z.object({
        body: z.string().min(1).meta({ size: "rich" }),
      }),
      response: feedbackCommentResourceSchema,
    },
    handler: async ({ params, body, user }) => {
      const comment = await this.feedbackComment(params.id);
      const row = await this.loadReadable(comment.subjectId, user);

      // Editing is the author's alone, not the owner's. An owner rewriting
      // what a reporter said, under their name, is a different feature from
      // moderation.
      if (comment.authorId !== user.id) {
        throw new ForbiddenError("Only the author can edit this comment");
      }

      const updated = await this.commentService.edit(params.id, {
        body: body.body,
      });
      const [resource] = await this.answer(row.projectId, [updated], user);
      return resource!;
    },
  });

  deleteFeedbackComment = $action({
    use: [$secure()],
    method: "DELETE",
    path: "/feedback/comments/:id",
    schema: {
      params: z.object({ id: z.integer() }),
      response: okSchema,
    },
    handler: async ({ params, user }) => {
      const comment = await this.feedbackComment(params.id);
      const row = await this.loadReadable(comment.subjectId, user);

      // Deleting IS moderation, so somebody who triages feedback here may do
      // it too, through their rank (#Q2515). It was `project.createdBy`,
      // which an ownership transfer never moves: the ex-creator, demoted to
      // Viewer, could still delete anyone's comments, and the new owner
      // could not. The reporter cannot delete the team's questions on their
      // own item, since a reporter holds no rank here.
      //
      // The author check comes first, so the rank is only asked for somebody
      // else's words, the same order `QuestCommentController` uses.
      if (comment.authorId !== user.id) {
        const project = await this.projects.getOne({
          where: { id: { eq: row.projectId } },
        });
        const mayModerate =
          !!project.organizationId &&
          (await this.ranks.can(
            project.organizationId,
            "feedback:triage",
            user,
          ));
        if (!mayModerate) {
          throw new ForbiddenError(
            "Only the author, or somebody who triages feedback here, can delete this comment",
          );
        }
      }

      await this.commentService.remove(params.id);
      return { ok: true };
    },
  });
}
