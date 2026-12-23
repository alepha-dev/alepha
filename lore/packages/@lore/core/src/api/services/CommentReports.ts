import { $inject } from "alepha";
import { FileService } from "alepha/api/files";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError } from "alepha/server";

import type { Comment } from "../entities/comments.ts";
import { BotSignatures } from "./BotSignatures.ts";
import { CommentService } from "./CommentService.ts";
import { type ReportedContent, ReportSubjects } from "./ReportSubjects.ts";

/**
 * Comments as something to report, whatever their subject. Who may read one
 * is what the package that owns the thread says (`CommentSubject.readable`).
 */
export class CommentReports {
  protected readonly comments = $inject(CommentService);
  protected readonly signatures = $inject(BotSignatures);
  protected readonly files = $inject(FileService);

  constructor() {
    $inject(ReportSubjects).register({
      kind: "comment",
      load: (id, reader) => this.load(id, reader),
      remove: (id) => this.remove(id),
    });
  }

  protected async load(
    id: string,
    reader: UserAccountToken,
  ): Promise<ReportedContent> {
    const comment = await this.find(id);
    if (
      !comment ||
      // Lore's own line: nobody wrote it.
      comment.source?.kind === "system" ||
      !(await this.comments.readable(comment, reader))
    ) {
      throw new NotFoundError("Comment not found");
    }
    const bot = await this.botOf(comment, reader);
    return {
      projectId: comment.projectId,
      place: `Comment (${comment.subjectType})`,
      ...(comment.authorId ? { authorId: comment.authorId } : {}),
      ...(bot ? { bot } : {}),
      body: comment.body,
      fileIds: comment.attachments ?? [],
    };
  }

  protected async remove(id: string): Promise<void> {
    const comment = await this.find(id);
    if (!comment) return;
    await this.comments.remove(comment.id);
    await this.files.deleteFiles(comment.attachments ?? []);
  }

  /**
   * The machine that wrote it: the bot its signature names, or the client an
   * agent gave.
   */
  protected async botOf(
    comment: Comment,
    reader: UserAccountToken,
  ): Promise<string | undefined> {
    if (!comment.source) return undefined;
    const botOf = await this.signatures.resolve(comment.projectId, reader, [
      comment.source.bot,
    ]);
    return (
      botOf(comment.source.bot)?.name ??
      comment.source.client ??
      "An agent"
    ).slice(0, 100);
  }

  protected async find(id: string): Promise<Comment | undefined> {
    // Text on the wire, since a message's id is one too.
    return /^\d{1,15}$/.test(id)
      ? await this.comments.byId(Number(id))
      : undefined;
  }
}
