import {
  BestEffort,
  BotSignatures,
  chunkList,
  CommentService,
  HostJobs,
  ProjectSecurityService,
  ResourceRegistry,
  type SignedBotLookup,
  type WithSignedBot,
} from "@lore/core/api";
import type { Comment } from "@lore/core/schemas";
import { displayName } from "@lore/core/schemas";
import { $inject } from "alepha";
import { files } from "alepha/api/files";
import { users } from "alepha/api/users";
import { $repository, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError } from "alepha/server";

import {
  type ProjectErrorEvent,
  projectErrorEvents,
} from "../entities/projectErrorEvents.ts";
import type { ProjectError } from "../entities/projectErrors.ts";
import type { ProjectErrorEventKind } from "../schemas/projectErrorEventKindSchema.ts";
import type { ProjectErrorThreadEntry } from "../schemas/projectErrorThreadEntrySchema.ts";
import type { ProjectErrorThreadJob } from "../schemas/projectErrorThreadJobSchema.ts";
import { DeployBuckets } from "./DeployBuckets.ts";
import { ProjectErrorAccess } from "./ProjectErrorAccess.ts";

/**
 * An error's thread (#E185): the comments members and agents write on it,
 * and one event each time its triage state changes. Two stores read as one:
 * the comments are rows of core's `comments` under the `error` subject, the
 * events are Ship's `project_error_events`.
 *
 * Permissions and the agent gate are the controller's
 * (`ProjectErrorThreadController`); this holds the reads and the writes.
 */
export class ProjectErrorThread {
  /**
   * The value of `comments.subjectType` for an error's comments.
   */
  public static readonly SUBJECT = "error";

  protected readonly database = $inject(DatabaseProvider);
  protected readonly comments = $inject(CommentService);
  protected readonly signatures = $inject(BotSignatures);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly access = $inject(ProjectErrorAccess);
  protected readonly security = $inject(ProjectSecurityService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly buckets = $inject(DeployBuckets);
  protected readonly events = $repository(projectErrorEvents);
  protected readonly users = $repository(users);
  protected readonly fileRepo = $repository(files);

  constructor() {
    // `load` is the cross-project guard of every comment written here: the
    // error of that project, or its 404.
    this.comments.registerSubject({
      type: ProjectErrorThread.SUBJECT,
      load: (projectId, errorId) => this.access.load(projectId, errorId),
      readable: (projectId, _errorId, reader) =>
        this.security.holds(projectId, reader.id, "error:read"),
    });
  }

  /**
   * Record a change of triage state, after the change itself.
   *
   * ⚠️ Deferred through `DatabaseProvider.afterCommit` so callers running
   * inside a transaction (such as `QuestDeletionService.delete` via
   * `ProjectErrorQuestHandBack`, #Q5473) never invoke `BestEffort` inside an
   * open transaction and discard the event on rollback. Outside a transaction,
   * `afterCommit` runs immediately. The failure is logged at error level, so
   * it still reaches the errors inbox.
   *
   * An event with an actor is signed by the bot whose request this is
   * (#E251), read before the write is deferred: what runs after a commit may
   * run in no request.
   */
  public async record(
    errorId: number,
    kind: ProjectErrorEventKind,
    details: { actorId?: string; questId?: number } = {},
  ): Promise<void> {
    const bot = details.actorId ? await this.signatures.current() : undefined;
    await this.database.afterCommit(async () => {
      await this.bestEffort.run(
        `Recording the '${kind}' event of an error`,
        () =>
          this.events.create({
            projectErrorId: errorId,
            kind,
            ...(details.actorId ? { actorId: details.actorId } : {}),
            ...(bot ? { bot } : {}),
            ...(details.questId !== undefined
              ? { questId: details.questId }
              : {}),
          }),
      );
    });
  }

  /**
   * Record a batch of triage state changes in chunked `createMany` writes
   * (#Q5543), deferred through `DatabaseProvider.afterCommit`.
   */
  public async recordMany(
    entries: ReadonlyArray<{
      errorId: number;
      kind: ProjectErrorEventKind;
      actorId?: string;
      questId?: number;
    }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    const bot = entries.some((entry) => entry.actorId)
      ? await this.signatures.current()
      : undefined;
    await this.database.afterCommit(async () => {
      await this.bestEffort.run(
        `Recording ${entries.length} error lifecycle event(s)`,
        async () => {
          for (const batch of chunkList(entries, 500)) {
            await this.events.createMany(
              batch.map((entry) => ({
                projectErrorId: entry.errorId,
                kind: entry.kind,
                ...(entry.actorId ? { actorId: entry.actorId } : {}),
                ...(entry.actorId && bot ? { bot } : {}),
                ...(entry.questId !== undefined
                  ? { questId: entry.questId }
                  : {}),
              })),
            );
          }
        },
      );
    });
  }

  /**
   * Record a system comment on an error thread (written by Lore itself with no
   * author, #Q5388). Best effort, strictly after the state transition (#E185).
   */
  public async recordSystemComment(
    projectId: number,
    errorId: number,
    body: string,
  ): Promise<void> {
    await this.bestEffort.run("Recording a system comment on an error", () =>
      this.comments.add({
        type: ProjectErrorThread.SUBJECT,
        projectId,
        subjectId: errorId,
        body,
        source: { kind: "system" },
      }),
    );
  }

  /**
   * Record system comments for several already-verified errors in chunked
   * `createMany` writes (#Q5543).
   */
  public async recordSystemComments(
    entries: ReadonlyArray<{
      projectId: number;
      errorId: number;
      body: string;
    }>,
  ): Promise<void> {
    if (entries.length === 0) return;
    await this.bestEffort.run(
      `Recording ${entries.length} system comment(s) on errors`,
      () =>
        this.comments.addMany(
          ProjectErrorThread.SUBJECT,
          entries.map((entry) => ({
            projectId: entry.projectId,
            subjectId: entry.errorId,
            body: entry.body,
            source: { kind: "system" as const },
          })),
        ),
    );
  }

  /**
   * Upload a file into Ship's error-comment attachment bucket (#Q5719).
   */
  public async uploadAttachment(
    file: File,
    user: UserAccountToken,
  ): Promise<{
    id: string;
    url: string;
    name: string;
    size: number;
    mimeType: string;
  }> {
    const stored = await this.buckets.errorAttachments.upload(file, { user });
    return {
      id: stored.id,
      url: `/api/files/${stored.id}`,
      name: stored.name,
      size: stored.size,
      mimeType: stored.mimeType,
    };
  }

  /**
   * Every id names a file the caller uploaded into the error-attachments
   * bucket: nobody attaches someone else's file by guessing its id (#Q5719).
   */
  public async assertAttachmentsBelongToUser(
    ids: string[],
    userId: string,
  ): Promise<void> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return;
    const found = await this.fileRepo.findMany({
      where: {
        id: { inArray: unique },
        creator: { eq: userId },
        bucket: { eq: DeployBuckets.ERROR_ATTACHMENT_BUCKET },
      },
      columns: ["id"],
    });
    if (found.length !== unique.length) {
      throw new BadRequestError("One or more attachments are invalid");
    }
  }

  /**
   * The thread, oldest first: the error's comments and its events, two
   * statements issued together and merged by time, never one per entry.
   * The names, attachment metadata, and quests they point at are one statement
   * each.
   */
  public async list(
    error: ProjectError,
    options: {
      /**
       * Whether the caller is shown the quests the events point at
       * (`ProjectErrorAccess.questsReadable`).
       */
      quests: boolean;
      /**
       * Who reads it: what decides whether a bot's entry links to its job.
       */
      reader: UserAccountToken;
    },
  ): Promise<ProjectErrorThreadEntry[]> {
    const [comments, events] = await Promise.all([
      this.comments.list(ProjectErrorThread.SUBJECT, error.id),
      this.events.findMany({
        where: { projectErrorId: { eq: error.id } },
        orderBy: [
          { column: "createdAt", direction: "asc" },
          { column: "id", direction: "asc" },
        ],
      }),
    ]);
    const [names, quests, attachmentMap, signed, botOf] = await Promise.all([
      this.names([
        ...comments.map((comment) => comment.authorId),
        ...events.map((event) => event.actorId),
      ]),
      options.quests
        ? this.quests(
            error.projectId,
            events.map((event) => event.questId),
          )
        : new Map<number, { shortId: number; title: string }>(),
      this.attachmentsOf(comments),
      this.comments.withBots(error.projectId, options.reader, comments),
      this.signatures.resolve(
        error.projectId,
        options.reader,
        events.map((event) => event.bot),
      ),
    ]);
    return [
      ...events.map((event) => this.eventEntry(event, names, quests, botOf)),
      ...signed.map((comment) =>
        this.commentEntry(comment, names, attachmentMap),
      ),
    ].sort(
      (a, b) =>
        Date.parse(a.at) - Date.parse(b.at) ||
        // At the same instant the change comes before what was said of it.
        Number(a.type === "comment") - Number(b.type === "comment") ||
        a.id - b.id,
    );
  }

  /**
   * The agent runs on an error that have not answered (#Q4471): queued,
   * running, or ended without an answer (failed, timed out), oldest first.
   * A run that succeeded left its comment, a cancelled one was stopped by a
   * member: neither shows.
   */
  public async jobs(error: ProjectError): Promise<ProjectErrorThreadJob[]> {
    const jobs = await this.hostJobs.ofSubject(
      error.projectId,
      ProjectErrorThread.SUBJECT,
      String(error.id),
    );
    const shown: ProjectErrorThreadJob[] = [];
    for (const job of jobs) {
      if (
        job.status !== "queued" &&
        job.status !== "running" &&
        job.status !== "failed" &&
        job.status !== "timed_out"
      ) {
        continue;
      }
      shown.push({
        id: job.id,
        status: job.status,
        ...(job.prompt ? { prompt: job.prompt } : {}),
        queuedAt: job.queuedAt,
        ...(job.startedAt ? { startedAt: job.startedAt } : {}),
        ...(job.endedAt ? { endedAt: job.endedAt } : {}),
      });
    }
    return shown.toReversed();
  }

  /**
   * One comment as the thread shows it to `reader`.
   */
  public async entryOf(
    comment: Comment,
    reader: UserAccountToken,
  ): Promise<ProjectErrorThreadEntry> {
    const [names, attachmentMap, [signed]] = await Promise.all([
      this.names([comment.authorId]),
      this.attachmentsOf([comment]),
      this.comments.withBots(comment.projectId, reader, [comment]),
    ]);
    return this.commentEntry(signed!, names, attachmentMap);
  }

  /**
   * Remove the comments of deleted errors, by hand: core's table has no
   * cascade from an error. The events go with the row, by their foreign key.
   * After the delete, and best effort: an error that is gone must not come
   * back as a failed request because its thread could not be swept.
   */
  public async deleteFor(errorIds: readonly number[]): Promise<void> {
    if (errorIds.length === 0) return;
    await this.database.afterCommit(() =>
      this.bestEffort.run("Deleting the comments of deleted errors", () =>
        this.comments.deleteForSubjects(ProjectErrorThread.SUBJECT, errorIds),
      ),
    );
  }

  protected commentEntry(
    comment: WithSignedBot<Comment>,
    names: Map<string, string>,
    attachmentMap: Map<
      string,
      { id: string; name: string; url: string; mimeType: string; size: number }
    >,
  ): ProjectErrorThreadEntry {
    const attachments = comment.attachments ?? [];
    const attachmentUrls = attachments.flatMap((id) => {
      const file = attachmentMap.get(id);
      return file ? [file] : [];
    });
    return {
      type: "comment",
      id: comment.id,
      at: comment.createdAt,
      ...this.who(comment.authorId, names),
      ...(comment.bot ? { bot: comment.bot } : {}),
      body: comment.body,
      ...(attachments.length > 0 ? { attachments, attachmentUrls } : {}),
      ...(comment.editedAt ? { editedAt: comment.editedAt } : {}),
      ...(comment.source ? { source: comment.source } : {}),
    };
  }

  protected async attachmentsOf(comments: readonly Comment[]) {
    const fileIds = [
      ...new Set(comments.flatMap((comment) => comment.attachments ?? [])),
    ];
    if (fileIds.length === 0) {
      return new Map<
        string,
        {
          id: string;
          name: string;
          url: string;
          mimeType: string;
          size: number;
        }
      >();
    }
    const found = await this.fileRepo.findMany({
      where: { id: { inArray: fileIds } },
    });
    return new Map(
      found.map((file) => [
        file.id,
        {
          id: file.id,
          name: file.name,
          url: `/api/files/${file.id}`,
          mimeType: file.mimeType,
          size: file.size,
        },
      ]),
    );
  }

  protected eventEntry(
    event: ProjectErrorEvent,
    names: Map<string, string>,
    quests: Map<number, { shortId: number; title: string }>,
    botOf: SignedBotLookup,
  ): ProjectErrorThreadEntry {
    const bot = botOf(event.bot);
    return {
      type: "event",
      id: event.id,
      at: event.createdAt,
      ...this.who(event.actorId, names),
      ...(bot ? { bot } : {}),
      kind: event.kind,
      ...(event.questId != null
        ? { quest: { id: event.questId, ...quests.get(event.questId) } }
        : {}),
    };
  }

  protected who(
    userId: string | null | undefined,
    names: Map<string, string>,
  ): { userId?: string; userName?: string } {
    if (!userId) return {};
    const name = names.get(userId);
    return { userId, ...(name ? { userName: name } : {}) };
  }

  /**
   * The display names of these accounts, by id, as the quest and feedback
   * threads show them (first and last name, else the handle, else the
   * e-mail). An account with none of them has no entry.
   */
  protected async names(
    ids: ReadonlyArray<string | null | undefined>,
  ): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    const found = await this.users.findMany({
      where: { id: { inArray: unique } },
    });
    return new Map(found.map((it) => [it.id, displayName(it, "")]));
  }

  /**
   * The quests these events point at, through the `quest` kind of the
   * resources registry (#E75). Nothing while no module registers it; a
   * deleted quest is simply absent.
   */
  protected async quests(
    projectId: number,
    ids: ReadonlyArray<number | null | undefined>,
  ): Promise<Map<number, { shortId: number; title: string }>> {
    const unique = [
      ...new Set(ids.filter((id): id is number => id != null)),
    ].map(String);
    const refs = await this.resources.describe("quest", projectId, unique);
    return new Map(
      refs.map((ref) => [
        Number(ref.id),
        { shortId: ref.shortId, title: ref.title },
      ]),
    );
  }
}
