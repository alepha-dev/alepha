import {
  BuiltinBotRegistry,
  HostJobs,
  type HostJobSummary,
  type JobSessionHandler,
  type JobSessionRef,
  JobSessions,
  type JobSessionStartInput,
} from "@lore/core/api";
import {
  type AgentAskInput,
  type AgentRunPending,
  DEFAULT_AGENT,
  formatReference,
  HOST_JOB_TERMINAL,
  parseTypedReference,
} from "@lore/core/schemas";
import { $hook, $inject, Alepha, z } from "alepha";
import { CryptoProvider } from "alepha/crypto";
import { DateTimeProvider } from "alepha/datetime";
import {
  $repository,
  DatabaseProvider,
  DbEntityNotFoundError,
  type SQL,
  sql,
} from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatJobRooms } from "./ChatJobRooms.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMentionParser } from "./ChatMentionParser.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatSerializer } from "./ChatSerializer.ts";
import { ChatStreamParser, type TurnStreamState } from "./ChatStreamParser.ts";
import { JobCheckTimesService } from "./JobCheckTimesService.ts";
import { JobRunReader } from "./JobRunReader.ts";

type AgentRunStatus = NonNullable<ChatMessage["agentRun"]>["status"];

interface JobStreamTracker {
  roomId: string;
  answerMessageId: string;
  agentCli: string;
  logOffset: number;
  state: TurnStreamState;
  /**
   * When counts alone were last written (#Q6543).
   */
  progressFlushedAt?: number;
  /**
   * The checks whose time the project's usual ones already count.
   */
  timed?: Set<string>;
}

/**
 * Backs autonomous prompt runs (`PromptRunService.run`) and free-text runs
 * (`AgentRunService.run`) with project-shared `Job` Agent Sessions in
 * `chat_rooms` (`personalOf: null`, `agent` the job-mode bot's handle,
 * `job` unless the run names another (#E240), `hostJobId`), streaming
 * stdout through `ChatStreamParser` and broadcasting updates via `ChatLive`
 * to every project member holding `machine:read` (#E236, #Q5597).
 *
 * Keeps `Job` runs on `lane: "write" | "read"` without setting
 * `input.key.chatSessionId`, preserving all `ak_lorejob_*` security pins
 * without activating `ChatToolPolicy` or interactive confirmation cards.
 */
export class JobSessionService implements JobSessionHandler {
  public static readonly FLUSH_MS = 400;
  /**
   * Counts and output lines of a running command (#Q6543) are written no
   * more often than this: a step that starts, ends or fails goes at once.
   */
  public static readonly PROGRESS_FLUSH_MS = 2_000;
  /**
   * A check that ended longer ago is read again from the log, after a
   * restart: its time is counted already.
   */
  public static readonly TIMED_WITHIN_MS = 5 * 60_000;
  public static readonly NIL_UUID = "00000000-0000-0000-0000-000000000000";
  /**
   * Rooms read per statement by `waitingRooms`, under every driver's limit
   * of bound parameters.
   */
  public static readonly ROOM_CHUNK = 500;

  protected readonly alepha = $inject(Alepha);
  protected readonly rooms = $repository(chatRooms);
  protected readonly messages = $repository(chatMessages);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly jobSessions = $inject(JobSessions);
  protected readonly builtinBots = $inject(BuiltinBotRegistry);
  protected readonly streamParser = $inject(ChatStreamParser);
  protected readonly jobRuns = $inject(JobRunReader);
  protected readonly checkTimes = $inject(JobCheckTimesService);
  protected readonly parser = $inject(ChatMentionParser);
  protected readonly audience = $inject(ChatAudience);
  protected readonly live = $inject(ChatLive);
  protected readonly crypto = $inject(CryptoProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly databaseProvider = $inject(DatabaseProvider);
  protected readonly serializer = $inject(ChatSerializer);

  protected static readonly MAX_TRACKERS = 200;
  protected static readonly SHARED_ROOMS = "lore.jobSessions.rooms";

  protected readonly trackers = new Map<string, JobStreamTracker>();
  protected readonly earlyLogs = new Set<string>();
  protected readonly earlyEnded = new Map<string, HostJobSummary>();

  protected rememberTracker(jobId: string, tracker: JobStreamTracker): void {
    this.trackers.delete(jobId);
    while (this.trackers.size >= JobSessionService.MAX_TRACKERS) {
      const oldest = this.trackers.keys().next().value;
      if (oldest === undefined) break;
      this.trackers.delete(oldest);
    }
    this.trackers.set(jobId, tracker);
  }

  constructor() {
    this.jobSessions.register(this);
  }

  /**
   * Creates a new project-shared `Job` session room (or appends into the
   * existing room when `continueJobId` is provided), posts the opening prompt
   * message, and creates the live running assistant answer message.
   */
  public async ensureSession(
    input: JobSessionStartInput,
  ): Promise<JobSessionRef> {
    const now = this.dateTime.nowISOString();
    const nowMs = this.dateTime.nowMillis();
    const job = input.job;
    // The job-mode bot that owns a new room (#E240); a continuation keeps
    // the room's own.
    let bot = this.builtinBots.jobBotOf(input.bot);

    let room: ChatRoom | undefined;
    let reusedRoom = false;
    if (input.continueJobId) {
      const found = await this.roomOfJob(input.projectId, input.continueJobId);
      if (found && ChatJobRooms.isJobRoom(found)) {
        bot = found.agent ?? bot;
        room = await this.rooms.updateById(found.id, {
          hostJobId: job.id,
          updatedAt: now,
          // Pinned again while it runs (#Q6595); one still pinned keeps its
          // place.
          pinnedAt: found.pinnedAt ?? now,
        });
        reusedRoom = true;
      }
    }

    if (!room) {
      room = await this.rooms.create({
        projectId: input.projectId,
        name: `job-${job.id}`,
        private: true,
        ...(job.startedBy ? { createdBy: job.startedBy } : {}),
        agent: bot,
        hostJobId: job.id,
        // Pinned while its job runs (#Q6595): its end unpins it.
        pinnedAt: now,
      });
    }

    let opening: ChatMessage | undefined;
    let answer: ChatMessage;
    if (!input.replyMessageId) {
      const references = this.referencesForPrompt(
        input.openingPrompt,
        job.args,
      );
      const created = await this.messages.createMany([
        {
          id: this.crypto.randomUUIDv7(nowMs),
          roomId: room.id,
          ...(job.startedBy ? { authorId: job.startedBy } : {}),
          body: input.openingPrompt,
          references,
        },
        {
          id: this.crypto.randomUUIDv7(nowMs + 1),
          roomId: room.id,
          agent: bot,
          hostJobId: job.id,
          body: "",
          references: [],
          agentRun: {
            status: "running",
            mentionerId: job.startedBy ?? JobSessionService.NIL_UUID,
            jobId: job.id,
            startedAt: now,
          },
        },
      ]);
      opening = created[0]!;
      answer = created[1]!;
    } else {
      answer = await this.messages.create({
        roomId: room.id,
        agent: bot,
        hostJobId: job.id,
        body: "",
        references: [],
        agentRun: {
          status: "running",
          mentionerId: job.startedBy ?? JobSessionService.NIL_UUID,
          jobId: job.id,
          startedAt: now,
        },
      });
    }

    const recipients = await this.audience.of(room);
    // The job's own `job.changed` frames may leave before its room exists:
    // this one tells the lists of sessions (#Q6595).
    await this.publishRoom(room, recipients);
    // Only broadcast `message.created` immediately when appending to an
    // existing room that a member's tab may already have open; brand-new rooms
    // have no active subscribers yet.
    if (reusedRoom) {
      const messageService = this.alepha.inject(ChatMessageService);
      if (opening) {
        await this.live.send(recipients, {
          type: "message.created",
          projectId: room.projectId,
          roomId: room.id,
          message: messageService.toResource(opening, {
            mentions: [],
            reactions: [],
            attachments: [],
          }),
        });
      }
      await this.live.send(recipients, {
        type: "message.created",
        projectId: room.projectId,
        roomId: room.id,
        message: messageService.toResource(answer, {
          mentions: [],
          reactions: [],
          attachments: [],
        }),
      });
    }

    // Register the stream tracker and reconcile any early `host:job:log` or
    // `host:job:ended` hook that arrived before `ensureSession` finished.
    await this.serialize(job.id, async () => {
      if (!this.trackers.has(job.id)) {
        this.rememberTracker(job.id, {
          roomId: room.id,
          answerMessageId: answer.id,
          agentCli: job.input.agent ?? DEFAULT_AGENT,
          logOffset: 0,
          state: {
            text: "",
            baseText: "",
            assistantFallback: "",
            sawStreamDelta: false,
            keepNarration: true,
            keepsTasks: true,
            tools: [],
            lastTextFlushedAt: 0,
            startedAt: now,
          },
        });
      }
      const earlyEndedJob = this.earlyEnded.get(job.id);
      this.earlyEnded.delete(job.id);
      const hadEarlyLog = this.earlyLogs.delete(job.id);
      if (earlyEndedJob) {
        await this.handleJobEndedUnlocked(earlyEndedJob, room);
      } else if (HOST_JOB_TERMINAL.includes(job.status)) {
        await this.handleJobEndedUnlocked(job, room);
      } else if (hadEarlyLog) {
        await this.consumeLogUnlocked(job.id, false, room);
      }
    });

    return { roomId: room.id, answerMessageId: answer.id };
  }

  /**
   * The `Job` session room of a job of this project: the room whose latest
   * job it is, in one read, else the one an earlier job of the thread wrote
   * in.
   */
  protected async roomOfJob(
    projectId: number,
    jobId: string,
  ): Promise<ChatRoom | undefined> {
    const direct = await this.rooms.findOne({
      where: {
        hostJobId: { eq: jobId },
        personalOf: { isNull: true },
        projectId: { eq: projectId },
      },
    });
    if (direct) return direct;
    const roomId = await this.roomIdForJob(jobId);
    if (!roomId) return undefined;
    return this.rooms.findOne({
      where: { id: { eq: roomId }, projectId: { eq: projectId } },
    });
  }

  /**
   * Resolves the `Job` Agent Session room id for a single `host_jobs.id`,
   * matching both the latest job on `chat_rooms.hostJobId` and earlier jobs
   * in a continued session thread.
   */
  public async roomIdForJob(jobId: string): Promise<string | undefined> {
    const map = await this.roomIdsForJobs([jobId]);
    return map.get(jobId);
  }

  /**
   * The latest job of a job's session, when it is another one (#Q6825):
   * `chat_rooms.hostJobId` moves to each job that continues the session.
   */
  public async latestJobId(jobId: string): Promise<string | undefined> {
    const roomId = await this.roomIdForJob(jobId);
    const room = roomId
      ? await this.rooms.findOne({ where: { id: { eq: roomId } } })
      : undefined;
    return room && ChatJobRooms.isJobRoom(room) && room.hostJobId !== jobId
      ? (room.hostJobId ?? undefined)
      : undefined;
  }

  /**
   * Batched `host_jobs.id -> chat_rooms.id` lookup for job lists, matching
   * both the latest `chat_rooms.hostJobId` and earlier jobs in a continued
   * or resumed `Job` session thread via indexed `chat_messages.hostJobId`
   * without reading `agent_run` JSONB traces (#Q5598, #Q5722).
   */
  public async roomIdsForJobs(jobIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (jobIds.length === 0) return out;
    const shared = this.sharedRooms();
    const unique = [...new Set(jobIds)].filter((id) => {
      const roomId = shared?.get(id);
      if (roomId) out.set(id, roomId);
      return !roomId;
    });
    if (unique.length === 0) return out;
    const direct = await this.rooms.findMany({
      where: {
        hostJobId: { inArray: unique },
        personalOf: { isNull: true },
      },
      columns: ["id", "hostJobId", "personalOf"],
    });
    for (const row of direct) {
      if (row.hostJobId && !row.personalOf) {
        out.set(row.hostJobId, row.id);
      }
    }
    const missing = unique.filter((id) => !out.has(id));
    if (missing.length === 0) return out;

    const jobMessages = await this.messages.findMany({
      where: {
        hostJobId: { inArray: missing },
        // The `job` bot or another job-mode bot (#E240).
        agent: { isNotNull: true },
      },
      columns: ["roomId", "hostJobId"],
      orderBy: [{ column: "id", direction: "desc" }],
    });
    for (const msg of jobMessages) {
      if (msg.hostJobId && !out.has(msg.hostJobId)) {
        out.set(msg.hostJobId, msg.roomId);
      }
    }
    return out;
  }

  /**
   * Claims a waiting question for one answer (#Q5764), under the job's own
   * lock so a log flush or the run's end cannot write over it, and so two
   * members answering at once get one answer through: the second is
   * refused. Returns the question as it was, for `releaseAsk`.
   */
  public async claimAsk(
    jobId: string,
    messageId: string,
    decision: {
      by: string;
      byName: string;
      answers?: string[];
      status: "running" | "done" | "failed";
    },
  ): Promise<{ message: ChatMessage; pending: AgentRunPending }> {
    return this.serialize(jobId, async () => {
      const message = await this.messages.findOne({
        where: { id: { eq: messageId } },
      });
      const pending = message?.agentRun?.pending;
      if (!message?.agentRun || !pending) {
        throw new NotFoundError("Question not found");
      }
      if (pending.decidedAt) {
        throw new BadRequestError("This question was already answered");
      }
      // The statement decides, not the read above: two replicas may both
      // have read the question open (#Q6424).
      const updated = await this.updateIf(message.id, this.askedAs(message), {
        agentRun: {
          ...message.agentRun,
          status:
            message.agentRun.status === "paused"
              ? decision.status
              : message.agentRun.status,
          pending: {
            ...pending,
            decidedAt: this.dateTime.nowISOString(),
            decidedBy: decision.by,
            decidedByName: decision.byName.slice(0, 200),
            ...(decision.answers
              ? { answers: decision.answers }
              : { skipped: true }),
          },
        },
      });
      if (!updated) {
        throw new BadRequestError("This question was already answered");
      }
      return { message: updated, pending };
    });
  }

  /**
   * Puts a claimed question back as it waited, when its answer could not
   * reach the job (#Q5764).
   */
  public async releaseAsk(
    jobId: string,
    messageId: string,
    pending: AgentRunPending,
  ): Promise<void> {
    await this.serialize(jobId, async () => {
      const message = await this.messages.findOne({
        where: { id: { eq: messageId } },
      });
      if (!message?.agentRun || message.agentRun.pending?.id !== pending.id) {
        return;
      }
      await this.updateIf(message.id, this.askedAs(message), {
        agentRun: { ...message.agentRun, status: "paused", pending },
      });
    });
  }

  /**
   * The job's turn printed its end (`result`) while its process may still
   * be exiting: a live message would reach nobody (#Q5764).
   */
  public turnEnded(jobId: string): boolean {
    const state = this.trackers.get(jobId)?.state;
    // Its input stays open while a background task runs (#Q6540).
    return (
      state?.finishedAt !== undefined && !this.streamParser.waitsOnTasks(state)
    );
  }

  /**
   * The rooms whose latest answer waits on a question its job asked
   * (#Q5764), read in two statements per chunk of rooms whatever their
   * number (#Q5796): each room's latest job-mode bot answer id
   * ({@link latestAnswers}), then those answers. Each room's own latest
   * answer counts, so a busy room's answers never hide another's question.
   * The database says which hold an open question: `agentRun` carries the
   * turn's whole tool trace, tens of KB an answer to learn one field (#Q6390).
   */
  public async waitingRooms(roomIds: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    const unique = [...new Set(roomIds)];
    // Any job-mode bot's answer (#Q5857): `@runner`, `@worker`...
    const handles = this.builtinBots.jobHandles();
    if (handles.length === 0) return out;
    for (let i = 0; i < unique.length; i += JobSessionService.ROOM_CHUNK) {
      const chunk = unique.slice(i, i + JobSessionService.ROOM_CHUNK);
      const ids = await this.latestAnswers(chunk, handles);
      if (ids.length === 0) continue;
      const answers = await this.messages.findMany({
        where: { and: [{ id: { inArray: ids } }, this.openQuestion()] },
        columns: ["roomId"],
      });
      for (const answer of answers) out.add(answer.roomId);
    }
    return out;
  }

  /**
   * Whether a message of `chat_messages` holds a question nobody decided, as
   * a condition of the statement. `->>` reads a JSON key the same way on
   * SQLite and Postgres.
   */
  public openQuestion(): SQL {
    const run = this.agentRunObject();
    return sql`(${run} ->> 'pending' IS NOT NULL
      AND (${run} -> 'pending') ->> 'decidedAt' IS NULL)`;
  }

  /**
   * Where each of these answers' runs stands, by message id, one without a run
   * left out. Read as one key, for the reason `waitingRooms` gives (#Q6390).
   */
  public async runStatusesOf(
    messageIds: string[],
  ): Promise<Map<string, AgentRunStatus>> {
    const out = new Map<string, AgentRunStatus>();
    const { id } = this.messages.table;
    const unique = [...new Set(messageIds)];
    for (let i = 0; i < unique.length; i += JobSessionService.ROOM_CHUNK) {
      const chunk = unique.slice(i, i + JobSessionService.ROOM_CHUNK);
      const rows = await this.messages.query(
        sql`SELECT ${id} AS id, ${this.agentRunObject()} ->> 'status' AS status
            FROM ${this.messages.table}
            WHERE ${id} IN (${sql.join(
              chunk.map((it) => sql`${it}`),
              sql`, `,
            )})`,
        z.object({ id: z.uuid(), status: z.text().nullish() }),
      );
      for (const row of rows) {
        if (row.status) out.set(row.id, row.status as AgentRunStatus);
      }
    }
    return out;
  }

  /**
   * `agentRun` as an object the JSON operators read. On Postgres a row may
   * hold it as a JSON string of the object, as rows copied from another
   * database did (#Q5127): the ORM reads those, and `->>` answers NULL.
   */
  protected agentRunObject(): SQL {
    const { agentRun } = this.messages.table;
    return this.databaseProvider.dialect === "postgresql"
      ? sql`(CASE WHEN jsonb_typeof(${agentRun}) = 'string'
          THEN (${agentRun} #>> '{}')::jsonb ELSE ${agentRun} END)`
      : sql`${agentRun}`;
  }

  /**
   * The id of each room's latest answer by one of `handles`, a room with none
   * left out.
   *
   * A correlated subquery per room, not `max(id)` grouped by room (#Q5936):
   * the grouped form reads every message of every room, so it grew with the
   * length of the sessions. This one walks `(roomId, id)` backwards from each
   * room's last message and stops at its first match. Message ids are
   * time-ordered uuids: the greatest is the latest.
   */
  protected async latestAnswers(
    roomIds: string[],
    handles: string[],
  ): Promise<string[]> {
    const rooms = this.rooms.table;
    const messages = this.messages.table;
    const listOf = (values: string[]) =>
      sql.join(
        values.map((value) => sql`${value}`),
        sql`, `,
      );
    const rows = await this.messages.query(
      sql`
        SELECT (
          SELECT ${messages.id}
          FROM ${messages}
          WHERE ${messages.roomId} = ${rooms.id}
            AND ${messages.agent} IN (${listOf(handles)})
          ORDER BY ${messages.id} DESC
          LIMIT 1
        ) AS latest
        FROM ${rooms}
        WHERE ${rooms.id} IN (${listOf(roomIds)})
      `,
      z.object({ latest: z.uuid().nullish() }),
    );
    return rows.flatMap((row) => (row.latest ? [row.latest] : []));
  }

  /**
   * The jobs whose session waits on a question the job asked: a room's
   * latest answer is its latest job's (#Q5764).
   */
  public async waitingJobs(jobIds: string[]): Promise<Set<string>> {
    const out = new Set<string>();
    if (jobIds.length === 0) return out;
    const rooms = await this.rooms.findMany({
      where: {
        hostJobId: { inArray: [...new Set(jobIds)] },
        agent: { inArray: this.builtinBots.jobHandles() },
      },
      columns: ["id", "hostJobId"],
    });
    const waiting = await this.waitingRooms(rooms.map((room) => room.id));
    for (const room of rooms) {
      if (room.hostJobId && waiting.has(room.id)) out.add(room.hostJobId);
    }
    return out;
  }

  /**
   * An answer whose job asked a member something nobody answered yet
   * (#Q5764).
   */
  public static waiting(answer: ChatMessage | undefined): boolean {
    const pending = answer?.agentRun?.pending;
    return Boolean(pending && !pending.decidedAt);
  }

  /**
   * Holds a job's question on its session's answer (#E245, #Q5764): the
   * answer pauses on it (`agentRun.status: "paused"`, `agentRun.pending`),
   * and its card shows it to the members. Refused while an earlier question
   * of the same answer waits. Returns the answer, or `undefined` when the
   * job has no session.
   */
  public async holdAsk(
    jobId: string,
    input: AgentAskInput,
    questNumber?: number,
  ): Promise<ChatMessage | undefined> {
    let held: ChatMessage | undefined;
    await this.serialize(jobId, async () => {
      const resolved = await this.resolveTracker(jobId);
      if (!resolved) return;
      const { tracker, room } = resolved;
      const updated = await this.rewrite(tracker.answerMessageId, (answer) => {
        if (!answer.agentRun) return undefined;
        if (JobSessionService.waiting(answer)) {
          throw new BadRequestError(
            "A question of this run already waits for a member: end your turn now",
          );
        }
        const earlier = answer.agentRun.pending;
        return {
          agentRun: {
            ...answer.agentRun,
            status: "paused",
            // A question the run asked before, answered live: its card stays.
            ...(earlier
              ? {
                  asked: [...(answer.agentRun.asked ?? []), earlier].slice(-20),
                }
              : {}),
            pending: {
              kind: "ask",
              id: this.crypto.randomUUID(),
              input,
              createdAt: this.dateTime.nowISOString(),
              ...(questNumber !== undefined ? { questNumber } : {}),
            },
          },
        };
      });
      if (!updated) return;
      await this.publishUpdated(room, updated);
      held = updated;
    });
    return held;
  }

  /**
   * Waits for all in-flight per-job log and end handlers to finish (for specs).
   */
  public async settled(): Promise<void> {
    await this.serializer.settled(this);
  }

  /**
   * Streams `Job` stdout chunks through `ChatStreamParser` into the live
   * assistant message and broadcasts updates to `machine:read` project members.
   */
  protected readonly onJobLog = $hook({
    on: "host:job:log",
    handler: async ({ jobId, stream }) => {
      if (stream !== "stdout") return;
      if (!this.trackers.has(jobId)) {
        const room = await this.rooms.findOne({
          where: { hostJobId: { eq: jobId }, personalOf: { isNull: true } },
        });
        if (!room || room.personalOf) {
          this.recordEarlyLog(jobId);
          return;
        }
      }
      await this.serialize(jobId, () => this.consumeLogUnlocked(jobId, false));
    },
  });

  /**
   * Finalizes the `Job` session's active answer message when the backing host
   * job ends (succeeded, failed, cancelled, or timed_out).
   */
  protected readonly onJobEnded = $hook({
    on: "host:job:ended",
    handler: async ({ job, neverStarted }) => {
      const tracker = this.trackers.get(job.id);
      let room: ChatRoom | undefined;
      if (!tracker) {
        room = await this.rooms.findOne({
          where: { hostJobId: { eq: job.id }, personalOf: { isNull: true } },
        });
        if (!room || room.personalOf) {
          this.recordEarlyEnded(job);
          return;
        }
      }
      this.shareRoom(job.id, tracker?.roomId ?? room?.id);
      await this.serialize(job.id, () =>
        this.handleJobEndedUnlocked(job, room, neverStarted),
      );
    },
  });

  /**
   * The rooms of the jobs that ended in the current unit of work, a request
   * or a machine's message: the job's event and its answer read them again
   * (#Q6703). Outside a context, nothing is shared.
   */
  protected sharedRooms(): Map<string, string> | undefined {
    return this.alepha.context.get<Map<string, string>>(
      JobSessionService.SHARED_ROOMS,
    );
  }

  protected shareRoom(jobId: string, roomId: string | undefined): void {
    if (!roomId) return;
    const shared = this.sharedRooms() ?? new Map<string, string>();
    shared.set(jobId, roomId);
    this.alepha.context.set(JobSessionService.SHARED_ROOMS, shared);
  }

  protected recordEarlyLog(jobId: string): void {
    if (this.earlyLogs.size >= 200) {
      const oldest = this.earlyLogs.values().next().value;
      if (oldest) this.earlyLogs.delete(oldest);
    }
    this.earlyLogs.add(jobId);
  }

  protected recordEarlyEnded(job: HostJobSummary): void {
    if (this.earlyEnded.size >= 200) {
      const oldest = this.earlyEnded.keys().next().value;
      if (oldest) this.earlyEnded.delete(oldest);
    }
    this.earlyEnded.set(job.id, job);
  }

  protected async resolveTracker(
    jobId: string,
    knownRoom?: ChatRoom,
  ): Promise<{ tracker: JobStreamTracker; room: ChatRoom } | undefined> {
    const existing = this.trackers.get(jobId);
    if (existing) {
      const room =
        knownRoom ??
        (await this.rooms.findOne({
          where: { id: { eq: existing.roomId } },
        }));
      if (!room) {
        this.trackers.delete(jobId);
        return undefined;
      }
      return { tracker: existing, room };
    }

    const room =
      knownRoom ??
      (await this.rooms.findOne({
        where: { hostJobId: { eq: jobId }, personalOf: { isNull: true } },
      }));
    if (!room || room.personalOf) return undefined;

    const job = await this.hostJobs.get(jobId);
    const botHandle = room.agent ?? "job";
    const directAnswer = await this.messages.findOne({
      where: {
        roomId: { eq: room.id },
        hostJobId: { eq: jobId },
        agent: { eq: botHandle },
      },
    });
    const answer =
      directAnswer ??
      (
        await this.messages.findMany({
          where: { roomId: { eq: room.id }, agent: { eq: botHandle } },
          orderBy: [{ column: "id", direction: "desc" }],
          limit: 10,
        })
      ).find((m) => m.agentRun?.jobId === jobId);
    if (!answer) return undefined;

    const tracker: JobStreamTracker = {
      roomId: room.id,
      answerMessageId: answer.id,
      agentCli: job?.input.agent ?? DEFAULT_AGENT,
      logOffset: 0,
      state: {
        text: "",
        baseText: "",
        assistantFallback: "",
        sawStreamDelta: false,
        keepNarration: true,
        keepsTasks: true,
        tools: [],
        lastTextFlushedAt: 0,
        startedAt: answer.agentRun?.startedAt,
      },
    };
    this.rememberTracker(jobId, tracker);
    return { tracker, room };
  }

  protected async consumeLogUnlocked(
    jobId: string,
    forceFlush: boolean,
    knownRoom?: ChatRoom,
  ): Promise<void> {
    const resolved = await this.resolveTracker(jobId, knownRoom);
    if (resolved) await this.consumeLog(jobId, resolved, forceFlush);
  }

  protected async consumeLog(
    jobId: string,
    resolved: { tracker: JobStreamTracker; room: ChatRoom },
    forceFlush: boolean,
  ): Promise<void> {
    const { tracker, room } = resolved;

    const { stdout } = await this.hostJobs.readLog(jobId, {
      stdout: tracker.logOffset,
    });
    if (!stdout) return;
    const lastNewline = stdout.lastIndexOf("\n");
    if (lastNewline < 0) return;

    const complete = stdout.slice(0, lastNewline + 1);
    const rawLines = complete.slice(0, -1).split("\n");
    const entries = rawLines.map((line) => ({
      line,
      bytes: Buffer.byteLength(`${line}\n`, "utf8"),
    }));

    let cursor = 0;
    let textChanged = false;
    let toolChanged = false;
    let progressChanged = false;
    while (cursor < entries.length) {
      const slice = entries.slice(cursor);
      const parsed = this.streamParser.parseTurnLines(
        tracker.agentCli,
        slice,
        tracker.state,
      );
      tracker.logOffset += parsed.consumedBytes;
      if (parsed.textChanged || parsed.writingChanged) textChanged = true;
      if (parsed.toolChanged) toolChanged = true;
      if (parsed.progressChanged) progressChanged = true;

      let consumedCount = 0;
      let bytesWalked = 0;
      while (
        consumedCount < slice.length &&
        bytesWalked < parsed.consumedBytes
      ) {
        bytesWalked += slice[consumedCount]!.bytes;
        consumedCount += 1;
      }
      if (consumedCount === 0) break;
      cursor += consumedCount;
      if (parsed.finished && cursor < entries.length) {
        // Multi-turn stdout (e.g., mid-run steering): keep text accumulated.
        tracker.state.baseText = tracker.state.text;
        tracker.state.assistantFallback = "";
        tracker.state.sawStreamDelta = false;
        tracker.state.needsParagraphBreak = Boolean(tracker.state.text.trim());
      }
    }

    if (toolChanged) await this.timeChecks(tracker, room.projectId);
    if (forceFlush) return;

    const nowMs = this.dateTime.nowMillis();
    const shouldFlush =
      toolChanged ||
      (progressChanged &&
        nowMs - (tracker.progressFlushedAt ?? 0) >=
          JobSessionService.PROGRESS_FLUSH_MS) ||
      (textChanged &&
        (tracker.state.lastTextFlushedAt === 0 ||
          nowMs - tracker.state.lastTextFlushedAt >=
            JobSessionService.FLUSH_MS));
    if (!shouldFlush) return;
    if (textChanged) tracker.state.lastTextFlushedAt = nowMs;
    tracker.progressFlushedAt = nowMs;

    const text = tracker.state.text;
    const body = text || tracker.state.assistantFallback;
    // Each step keeps its place in the text while it streams, so the page
    // draws them in the order they came.
    const storedTools = this.streamParser.toStoredTools(
      tracker.state.tools,
      true,
      text ? 0 : undefined,
    );
    const refs = this.parser.parse(body, [], []).references;
    const { logOffset } = tracker;
    const updated = await this.rewrite(
      tracker.answerMessageId,
      (answer) => {
        const run = answer.agentRun;
        if (run?.status !== "running" && run?.status !== "paused") {
          return undefined;
        }
        return {
          body,
          references: refs,
          agentRun: {
            ...run,
            // A question the job asked keeps the answer paused (#Q5764).
            status: JobSessionService.waiting(answer) ? "paused" : "running",
            jobId,
            logged: { jobId, offset: logOffset },
            ...(tracker.state.startedAt
              ? { startedAt: tracker.state.startedAt }
              : {}),
            ...(storedTools.length ? { tools: storedTools } : {}),
            ...(tracker.state.waits?.length
              ? { waits: tracker.state.waits }
              : {}),
          },
        };
      },
      logOffset,
    );
    if (updated) await this.publishUpdated(room, updated);
  }

  /**
   * Gives each check of the job the time it usually takes in this project,
   * and counts the time of one that just passed (#Q6543).
   */
  protected async timeChecks(
    tracker: JobStreamTracker,
    projectId: number,
  ): Promise<void> {
    const usual = (tracker.state.usual ??= new Map());
    const timed = (tracker.timed ??= new Set());
    for (const check of this.jobRuns.checks(tracker.state)) {
      const key = this.jobRuns.usualKey(check);
      if (!usual.has(key)) {
        const times = await this.checkTimes.usual(projectId, check);
        usual.set(key, times ?? { steps: [] });
        this.jobRuns.applyUsual(check, times);
      }
      if (check.state !== "passed" || timed.has(check.run)) continue;
      timed.add(check.run);
      const endedAt = Date.parse(check.startedAt) + (check.ms ?? 0);
      if (
        this.dateTime.nowMillis() - endedAt >
        JobSessionService.TIMED_WITHIN_MS
      ) {
        continue;
      }
      await this.checkTimes.record(projectId, check);
      usual.delete(key);
    }
  }

  protected async handleJobEndedUnlocked(
    job: HostJobSummary,
    knownRoom?: ChatRoom,
    neverStarted?: boolean,
  ): Promise<void> {
    const resolved = await this.resolveTracker(job.id, knownRoom);
    if (resolved && !neverStarted)
      await this.consumeLog(job.id, resolved, true);
    this.trackers.delete(job.id);
    if (!resolved) return;
    const { tracker, room } = resolved;

    const now = this.dateTime.nowISOString();
    const succeeded = job.status === "succeeded";
    this.streamParser.endRunning(
      tracker.state,
      succeeded ? "done" : "failed",
      Date.parse(job.endedAt ?? now),
    );
    const text = tracker.state.text;
    const streamed = (text || tracker.state.assistantFallback).trim();
    const fallbackResult = job.result?.trim() ?? "";
    const failureNote = !succeeded
      ? `_${job.reason?.trim() || `Job ${job.status}`}_`
      : "";
    const body = streamed || fallbackResult || failureNote;
    // A step's place in the text holds only when the body is that text:
    // less the blank space trimmed off its start.
    const storedTools = this.streamParser.toStoredTools(
      tracker.state.tools,
      true,
      text.trim() && body === streamed
        ? text.length - text.trimStart().length
        : undefined,
    );
    const refs = this.parser.parse(body, [], []).references;

    // The job ended, so its whole log is read: whatever the answer says of
    // how far it went, this is further.
    const updated = await this.rewrite(tracker.answerMessageId, (answer) => {
      const run = answer.agentRun;
      if (run?.status !== "running" && run?.status !== "paused") {
        return undefined;
      }
      const startedAt = run.startedAt ?? tracker.state.startedAt;
      return {
        body,
        references: refs,
        agentRun: {
          ...run,
          // The run ends on its question: the session waits on a person
          // (#Q5764), and the answer resumes it.
          status: JobSessionService.waiting(answer)
            ? "paused"
            : succeeded
              ? "done"
              : "failed",
          jobId: job.id,
          logged: undefined,
          ...(startedAt ? { startedAt } : {}),
          finishedAt: job.endedAt ?? now,
          ...(storedTools.length ? { tools: storedTools } : {}),
          ...(tracker.state.waits?.length
            ? { waits: tracker.state.waits }
            : {}),
        },
      };
    });
    const answer =
      updated ??
      (await this.messages.findOne({
        where: { id: { eq: tracker.answerMessageId } },
      }));
    const unpinned =
      !JobSessionService.waiting(answer) &&
      (await this.unpin(room, job.id, updated ? now : undefined));
    if (updated && !unpinned) {
      await this.rooms.updateById(room.id, { updatedAt: now });
    }
    if (!updated && !unpinned) return;
    const recipients = await this.audience.of(room);
    if (updated) await this.publishUpdated(room, updated, recipients);
    if (unpinned) await this.publishRoom(room, recipients);
  }

  /**
   * Takes a session out of Pinned once its job ended (#Q6595), whoever pinned
   * it. The statement compares the job: a session a newer one continued since
   * stays pinned. Answers whether it was unpinned.
   *
   * @param at when its last message changed, when it did too.
   */
  protected async unpin(
    room: ChatRoom,
    jobId: string,
    at?: string,
  ): Promise<boolean> {
    try {
      await this.rooms.updateOne(
        {
          id: { eq: room.id },
          hostJobId: { eq: jobId },
          pinnedAt: { isNotNull: true },
        },
        { pinnedAt: null, ...(at ? { updatedAt: at } : {}) },
        { touch: false },
      );
      return true;
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) return false;
      throw error;
    }
  }

  /**
   * Tells who reads a session that its row in the lists changed: created,
   * continued or unpinned.
   */
  protected async publishRoom(
    room: ChatRoom,
    recipients: string[],
  ): Promise<void> {
    await this.live.send(recipients, {
      type: "room.changed",
      projectId: room.projectId,
      roomId: room.id,
    });
  }

  protected async publishUpdated(
    room: ChatRoom,
    message: ChatMessage,
    readers?: string[],
  ): Promise<void> {
    const messageService = this.alepha.inject(ChatMessageService);
    const [decorated] = await messageService.decorate([message]);
    if (!decorated) return;
    const recipients = readers ?? (await this.audience.of(room));
    await this.live.send(recipients, {
      type: "message.updated",
      projectId: room.projectId,
      roomId: room.id,
      message: decorated,
    });
  }

  protected referencesForPrompt(
    openingPrompt: string,
    args?: HostJobSummary["args"],
  ): string[] {
    const refs = new Set(this.parser.parse(openingPrompt, [], []).references);
    for (const arg of args ?? []) {
      const ref = arg.reference?.trim();
      if (!ref) continue;
      const typed = parseTypedReference(ref.startsWith("#") ? ref : `#${ref}`);
      if (typed) {
        refs.add(formatReference(typed.kind, typed.id).slice(1));
      }
    }
    return [...refs];
  }

  /**
   * Runs `fn` alone on a job's session, whichever replica asks (#Q6424).
   */
  protected serialize<T>(jobId: string, fn: () => Promise<T>): Promise<T> {
    return this.serializer.run(this, `job:${jobId}`, fn);
  }

  /**
   * Rewrites a job's answer from what it holds now: `agentRun` is one value,
   * so writing it whole over a question asked, or answered, on another
   * replica since it was read would undo that. The statement says what was
   * read, and one that finds it changed reads again (#Q6424).
   *
   * `offset` is how far in the log the writer read: an answer that says more
   * is left as it is.
   */
  protected async rewrite(
    messageId: string,
    build: (
      answer: ChatMessage,
    ) => Parameters<typeof this.messages.updateById>[1] | undefined,
    offset?: number,
  ): Promise<ChatMessage | undefined> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const answer = await this.messages.findOne({
        where: { id: { eq: messageId } },
      });
      if (!answer) return undefined;
      if (offset !== undefined && offset < this.loggedOf(answer)) {
        return undefined;
      }
      const patch = build(answer);
      if (!patch) return undefined;
      const updated = await this.updateIf(
        messageId,
        sql`(${this.askedAs(answer)}
          AND ${this.loggedOffset()} <= ${offset ?? this.loggedOf(answer)})`,
        patch,
      );
      if (updated) return updated;
    }
    return undefined;
  }

  /**
   * Updates a message while `condition` holds, or answers nothing.
   */
  protected async updateIf(
    messageId: string,
    condition: SQL,
    patch: Parameters<typeof this.messages.updateById>[1],
  ): Promise<ChatMessage | undefined> {
    try {
      return await this.messages.updateOne(
        { and: [{ id: { eq: messageId } }, condition] },
        patch,
      );
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) return undefined;
      throw error;
    }
  }

  /**
   * The message still holds the question it was read with, waiting or
   * decided as it was then, or still none.
   */
  protected askedAs(answer: ChatMessage): SQL {
    const id = sql`(${this.agentRunObject()} -> 'pending') ->> 'id'`;
    const pending = answer.agentRun?.pending;
    if (!pending) return sql`${id} IS NULL`;
    const open = this.openQuestion();
    return JobSessionService.waiting(answer)
      ? sql`(${id} = ${pending.id} AND ${open})`
      : sql`(${id} = ${pending.id} AND NOT ${open})`;
  }

  protected loggedOf(answer: ChatMessage): number {
    return answer.agentRun?.logged?.offset ?? 0;
  }

  protected loggedOffset(): SQL {
    return sql`COALESCE(CAST((${this.agentRunObject()} -> 'logged') ->> 'offset' AS INTEGER), 0)`;
  }
}
