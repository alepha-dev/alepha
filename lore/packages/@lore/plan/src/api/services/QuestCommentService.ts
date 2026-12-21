import { CommentService } from "@lore/core/api";
import { type Comment, comments } from "@lore/core/schemas";
import { $inject } from "alepha";
import { files } from "alepha/api/files";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError } from "alepha/server";

import { PlanCommentSubjects } from "./PlanCommentSubjects.ts";
import { WorkFileAccess } from "./WorkFileAccess.ts";

/**
 * Ungated quest-comment read and attachment helpers extracted from
 * `QuestCommentController` (#E230, #Q5468) so `QuestTools` can read thread
 * stats and tails without injecting the controller as a field.
 */
export class QuestCommentService {
  protected readonly comments = $repository(comments);
  protected readonly fileRepo = $repository(files);
  protected readonly threads = $inject(CommentService);

  /**
   * Rows of core's table, one project's, as the quest thread answers them to
   * `reader`: `questId` for the subject, and the bot that wrote one (#E251).
   */
  public async toResources(
    rows: Comment[],
    reader: UserAccountToken | undefined,
  ) {
    const projectId = rows[0]?.projectId;
    if (projectId === undefined) return [];
    const signed = await this.threads.withBots(projectId, reader, rows);
    return signed.map((row) => ({ ...row, questId: row.subjectId }));
  }

  /**
   * Comment counts and the newest comment stamp for a page of quests, in
   * one query rather than one per quest.
   */
  public async commentStatsFor(
    questIds: readonly number[],
  ): Promise<Map<number, { count: number; lastAt: string }>> {
    const stats = new Map<number, { count: number; lastAt: string }>();
    if (questIds.length === 0) {
      return stats;
    }

    const rows = await this.comments.findMany({
      where: {
        subjectType: { eq: PlanCommentSubjects.QUEST },
        subjectId: { inArray: [...questIds] },
      },
      columns: ["subjectId", "createdAt"],
    });

    for (const row of rows) {
      const current = stats.get(row.subjectId);
      if (!current) {
        stats.set(row.subjectId, { count: 1, lastAt: row.createdAt });
        continue;
      }
      current.count += 1;
      if (Date.parse(row.createdAt) > Date.parse(current.lastAt)) {
        current.lastAt = row.createdAt;
      }
    }

    return stats;
  }

  /**
   * The most recent `limit` comments of a quest, oldest first, for `reader`.
   */
  public async latestCommentsOf(
    questId: number,
    limit: number,
    reader: UserAccountToken | undefined,
  ) {
    const rows = await this.comments.findMany({
      where: {
        subjectType: { eq: PlanCommentSubjects.QUEST },
        subjectId: { eq: questId },
      },
      orderBy: [
        { column: "createdAt", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      limit,
    });

    return await this.toResources(rows.toReversed(), reader);
  }

  /**
   * Resolves each comment's `attachments` ids to what the thread draws, in
   * one read for the whole page. A file gone from storage is left out.
   */
  public async withAttachments<T extends { attachments?: string[] }>(
    rows: T[],
  ) {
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
    }));
  }

  /**
   * Every id names a file the caller uploaded into the quest attachments
   * bucket: nobody attaches someone else's file by guessing its id.
   */
  public async assertAttachmentsBelongToUser(
    ids: string[],
    userId: string,
  ): Promise<void> {
    if (ids.length === 0) return;
    const found = await this.fileRepo.findMany({
      where: {
        id: { inArray: ids },
        creator: { eq: userId },
        bucket: { eq: WorkFileAccess.QUEST_ATTACHMENT_BUCKET },
      },
    });
    if (found.length !== ids.length) {
      throw new BadRequestError("One or more attachments are invalid");
    }
  }
}
