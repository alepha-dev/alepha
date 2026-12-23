import { $inject, AlephaError } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError } from "alepha/server";

import { chunkList } from "../chunkList.ts";
import { type Comment, comments } from "../entities/comments.ts";
import type { BotSignature } from "../schemas/botSignatureSchema.ts";
import type { CommentSource } from "../schemas/commentSourceSchema.ts";
import type { SignedBot } from "../schemas/signedBotSchema.ts";
import type { StoredCommentSource } from "../schemas/storedCommentSourceSchema.ts";
import { BotSignatures } from "./BotSignatures.ts";
import { ContentFilter } from "./ContentFilter.ts";
import { MentionEvents } from "./MentionEvents.ts";

/**
 * The threads of core's `comments` table (#E185): one service for every
 * subject a package registers.
 *
 * - **A subject is registered by the package that owns it**, at start, the
 *   way a prompt arg is (`PromptRegistry.registerArg`). Its `load` answers
 *   the subject in a project or throws the 404: it is the cross-project
 *   guard, so a `subjectId` is never trusted on its own.
 * - **No permission is checked here.** Each package's controller gates its
 *   own routes (a feedback thread is open to a reporter who is no member),
 *   and core has no comment route.
 * - **Nothing cascades from a subject**: its delete calls
 *   `deleteForSubjects` in the same code path.
 * - **A bot's comment is signed here** (#E251), for every subject at once,
 *   from the request's key and never from the caller's `source`. A row is
 *   answered through {@link withBots}, never with its `source` as stored.
 * - **A blocked word is refused here** (#Q6165), in every thread: not in
 *   what Lore writes itself.
 * - **A removed comment takes its extract with it** (#Q6194): the mentions
 *   it caused keep none, in the inboxes or in their events.
 */
export class CommentService {
  protected readonly comments = $repository(comments);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly signatures = $inject(BotSignatures);
  protected readonly filter = $inject(ContentFilter);
  protected readonly mentions = $inject(MentionEvents);
  protected readonly subjects = new Map<string, CommentSubject>();

  public registerSubject(subject: CommentSubject): void {
    if (this.subjects.has(subject.type)) {
      throw new AlephaError(
        `Comment subject '${subject.type}' is registered twice`,
      );
    }
    this.subjects.set(subject.type, subject);
  }

  public types(): string[] {
    return [...this.subjects.keys()];
  }

  /**
   * The subject in this project, as its package loads it, or its 404.
   */
  public async load(
    type: string,
    projectId: number,
    subjectId: number,
  ): Promise<unknown> {
    return await this.subject(type).load(projectId, subjectId);
  }

  /**
   * One comment by its id alone, whatever its subject. The caller decides who
   * may read it, with {@link readable}.
   */
  public async byId(id: number): Promise<Comment | undefined> {
    return await this.comments.findOne({ where: { id: { eq: id } } });
  }

  /**
   * Whether `reader` may read this comment's thread, as the package that owns
   * the subject says. Nobody may while it says nothing.
   */
  public async readable(
    comment: Pick<Comment, "projectId" | "subjectType" | "subjectId">,
    reader: UserAccountToken,
  ): Promise<boolean> {
    const subject = this.subjects.get(comment.subjectType);
    return (
      (await subject?.readable?.(
        comment.projectId,
        comment.subjectId,
        reader,
      )) ?? false
    );
  }

  /**
   * Refuse a body holding a word the instance blocks. {@link add} and
   * {@link edit} do it: call it first where a write comes before the comment.
   */
  public async assertAllowed(body: string): Promise<void> {
    await this.filter.assertAllowed(body);
  }

  /**
   * One thread, oldest first. The caller has loaded the subject: this reads
   * by `(subjectType, subjectId)` alone.
   */
  public async list(type: string, subjectId: number): Promise<Comment[]> {
    this.subject(type);
    return await this.comments.findMany({
      where: { subjectType: { eq: type }, subjectId: { eq: subjectId } },
      orderBy: [
        { column: "createdAt", direction: "asc" },
        { column: "id", direction: "asc" },
      ],
    });
  }

  /**
   * One comment of a subject, or a 404: an id of another thread is not
   * found, never confirmed.
   */
  public async get(
    type: string,
    subjectId: number,
    id: number,
  ): Promise<Comment> {
    const comment = await this.comments.findOne({
      where: {
        id: { eq: id },
        subjectType: { eq: type },
        subjectId: { eq: subjectId },
      },
    });
    if (!comment) {
      throw new NotFoundError("Comment not found");
    }
    return comment;
  }

  /**
   * Write a comment on a subject of this project. The subject is loaded
   * first, so one of another project is refused with its package's 404.
   */
  public async add(options: {
    type: string;
    projectId: number;
    subjectId: number;
    authorId?: string;
    body: string;
    attachments?: string[];
    source?: CommentSource;
    /**
     * Lore writes this line itself, whoever's request it runs in: it carries
     * no bot's signature.
     */
    unsigned?: boolean;
  }): Promise<Comment> {
    await this.load(options.type, options.projectId, options.subjectId);
    if (!options.unsigned && options.source?.kind !== "system") {
      await this.assertAllowed(options.body);
    }
    const source = this.sourceOf(
      options.source,
      options.unsigned ? undefined : await this.signatures.current(),
    );
    return await this.comments.create({
      projectId: options.projectId,
      subjectType: options.type,
      subjectId: options.subjectId,
      ...(options.authorId ? { authorId: options.authorId } : {}),
      body: options.body,
      ...(options.attachments?.length
        ? { attachments: options.attachments }
        : {}),
      ...(source ? { source } : {}),
    });
  }

  /**
   * Write several comments on subjects already verified by the caller (e.g.
   * system comments emitted after a batched job transition, #Q5543). Signed
   * as {@link add} signs.
   */
  public async addMany(
    type: string,
    entries: ReadonlyArray<{
      projectId: number;
      subjectId: number;
      authorId?: string;
      body: string;
      attachments?: string[];
      source?: CommentSource;
    }>,
  ): Promise<void> {
    this.subject(type);
    if (entries.length === 0) return;
    const bot = await this.signatures.current();
    for (const batch of chunkList(entries, 500)) {
      await this.comments.createMany(
        batch.map((entry) => {
          const source = this.sourceOf(entry.source, bot);
          return {
            projectId: entry.projectId,
            subjectType: type,
            subjectId: entry.subjectId,
            ...(entry.authorId ? { authorId: entry.authorId } : {}),
            body: entry.body,
            ...(entry.attachments?.length
              ? { attachments: entry.attachments }
              : {}),
            ...(source ? { source } : {}),
          };
        }),
      );
    }
  }

  /**
   * Rewrite a comment, and say it was edited. A bot's signature goes unless
   * that same bot is editing: nobody puts words in a bot's mouth.
   */
  public async edit(
    id: number,
    changes: { body: string; attachments?: string[] },
  ): Promise<Comment> {
    await this.assertAllowed(changes.body);
    const { source } = await this.comments.getById(id);
    const dropped =
      source?.bot &&
      !BotSignatures.same(source.bot, await this.signatures.current());
    return await this.comments.updateById(id, {
      body: changes.body,
      ...(changes.attachments ? { attachments: changes.attachments } : {}),
      ...(dropped ? { source: this.sourceOf(source) } : {}),
      editedAt: this.dateTime.nowISOString(),
    });
  }

  /**
   * The comments of one project as `reader` may see them: the stored
   * signature out of `source`, and the bot it names beside it. Every route
   * that answers a comment answers it through this.
   */
  public async withBots<T extends { source?: StoredCommentSource }>(
    projectId: number,
    reader: UserAccountToken | undefined,
    rows: readonly T[],
  ): Promise<WithSignedBot<T>[]> {
    const botOf = await this.signatures.resolve(
      projectId,
      reader,
      rows.map((row) => row.source?.bot),
    );
    return rows.map(({ source, ...row }) => {
      const stated = this.sourceOf(source);
      const bot = botOf(source?.bot);
      return {
        ...row,
        ...(stated ? { source: stated } : {}),
        ...(bot ? { bot } : {}),
      };
    });
  }

  public async remove(id: number): Promise<void> {
    // First, so a failure leaves a comment that can be removed again.
    const sources = [MentionEvents.commentSource(id)];
    await this.mentions.forget(sources);
    await this.comments.deleteById(id);
    // Again, for a mention recorded between the two: `MentionNotifier` looks
    // for the comment once it is done, and could still find it then.
    await this.mentions.forget(sources);
  }

  /**
   * Remove the threads of deleted subjects, by hand: nothing cascades from
   * a subject.
   */
  public async deleteForSubjects(
    type: string,
    subjectIds: readonly number[],
  ): Promise<void> {
    this.subject(type);
    const unique = [...new Set(subjectIds)];
    if (unique.length === 0) return;
    const removed = await this.comments.deleteMany({
      subjectType: { eq: type },
      subjectId: { inArray: unique },
    });
    await this.mentions.forget(
      removed.map((id) => MentionEvents.commentSource(Number(id))),
    );
  }

  /**
   * What is stored for a caller's `source`: rebuilt key by key, so a
   * signature it carries is never kept, with the request's own beside it. A
   * signed comment is a machine's, whether or not its caller said so, and a
   * `system` one is Lore's, so never a bot's.
   */
  protected sourceOf(
    source: CommentSource | null | undefined,
    bot?: BotSignature,
  ): StoredCommentSource | undefined {
    const signature = source?.kind === "system" ? undefined : bot;
    if (!source && !signature) return undefined;
    return {
      kind: source?.kind ?? "mcp",
      ...(source?.client ? { client: source.client } : {}),
      ...(signature ? { bot: signature } : {}),
    };
  }

  protected subject(type: string): CommentSubject {
    const subject = this.subjects.get(type);
    if (!subject) {
      throw new AlephaError(`Comment subject '${type}' is not registered`);
    }
    return subject;
  }
}

/**
 * A row as {@link CommentService.withBots} answers it.
 */
export type WithSignedBot<T> = Omit<T, "source"> & {
  source?: CommentSource;
  bot?: SignedBot;
};

/**
 * What a package registers to give its rows a thread.
 */
export interface CommentSubject {
  /**
   * The value of `comments.subjectType`: `quest`, `error`, ...
   */
  type: string;
  /**
   * The subject of this project by its global id, or a thrown 404. The
   * cross-project guard: never answer a row of another project.
   */
  load(projectId: number, subjectId: number): Promise<unknown>;
  /**
   * Whether this person reads the thread: what the package's own routes
   * check before they answer it. Without it, no comment of the subject can
   * be reported.
   */
  readable?(
    projectId: number,
    subjectId: number,
    reader: UserAccountToken,
  ): Promise<boolean>;
}
