import { randomUUID } from "node:crypto";

import {
  BuiltinBotRegistry,
  type AgentHostRef,
  AgentJobs,
  HostJobs,
  type HostJobSummary,
  type HostJobVisibilityRef,
  LorePermissions,
  type ProjectRosterEntry,
} from "@lore/core/api";
import {
  AGENT_JOB_TIMEOUT_SECONDS,
  BotSprites,
  modelBelongsTo,
  scratchBranchOf,
  stripMcpLorePrefix,
  type TraceStepCard,
} from "@lore/core/schemas";
import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import {
  $repository,
  DatabaseProvider,
  DbConflictError,
  DbEntityNotFoundError,
} from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError } from "alepha/server";

import { type Bot, bots } from "../entities/bots.ts";
import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { type ChatSession, chatSessions } from "../entities/chatSessions.ts";
import type { ChatSource } from "../schemas/botResourceSchema.ts";
import type { ChatMessageResource } from "../schemas/chatMessageResourceSchema.ts";
import {
  BotEngine,
  type BotEngineRefusal,
  type BotEngineResolved,
} from "./BotEngine.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatCredentials } from "./ChatCredentials.ts";
import { ChatHostPreamble, type ChatPageContext } from "./ChatHostPreamble.ts";
import { ChatKeptWork } from "./ChatKeptWork.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatSerializer } from "./ChatSerializer.ts";
import { ChatSessionResume } from "./ChatSessionResume.ts";
import { ChatSessionTitle } from "./ChatSessionTitle.ts";
import {
  ChatStreamParser,
  type TurnStreamState,
  type TurnToolStep,
} from "./ChatStreamParser.ts";
import { CredentialMask } from "./CredentialMask.ts";

export type { TurnStreamState, TurnToolStep };

/**
 * Target agent addressed by a member in a chat room (#Q4893).
 */
export interface ChatHostTarget {
  handle: string;
  agent?: Bot;
}

/**
 * Result of attempting to handle a room mention via the Agent host engine.
 */
export type ChatHostStartResult =
  | {
      handled: true;
      sessionId?: string;
      jobId?: string;
      answer?: ChatMessage;
      decoratedAnswer?: ChatMessageResource;
    }
  | { handled: false; refusal: BotEngineRefusal }
  /**
   * A turn already runs and the caller asked not to answer over it
   * (`whenBusy: "refuse"`, a session's wake, #Q5803): nothing was posted.
   */
  | { handled: false; busy: true };

/**
 * Runs chat conversations as persistent Claude Code / Copilot CLI sessions on
 * the project's Agent host (#E202, #Q4893).
 *
 * - State lives in `chat_sessions`, keyed uniquely on `(roomId, userId, agentKey)`.
 * - Workspace is `chat-<sessionId>` (41 chars) so concurrent members never
 *   collide on Bay's workspace locks and agent handle renames never break
 *   `--resume`.
 * - Live jobs receive subsequent turns over stdin via `job-message` with
 *   automatic async fallback to `--resume` if Bay reports the job is
 *   finishing or gone.
 * - Turns finalize from `host:job:log` while keeping `jobId` live for the next
 *   turn; `host:job:ended` clears `jobId` and marks any unfinished turn failed
 *   with its `jobId` link.
 * - A session that writes (#E262) has a worktree of its own in its workspace,
 *   on the local branch `scratch/chat-<id>`, resumed at each new job.
 * - Registers a `HostJobs` visibility guard so private/personal chat jobs and
 *   their logs are hidden from unauthorized `machine:read` viewers.
 */
export class ChatHostSessions {
  /**
   * Maximum wall-clock lifetime of a single persistent chat job (1 hour).
   * Bay's 3-minute between-turn idle timer closes idle sessions cleanly long
   * before this ceiling.
   */
  public static readonly SESSION_TIMEOUT_SECONDS = 3600;

  /**
   * The same ceiling for a session that writes (#Q6491): a prompt's. Cut
   * there, its worktree is kept and the next message resumes it.
   */
  public static readonly WRITE_SESSION_TIMEOUT_SECONDS =
    AGENT_JOB_TIMEOUT_SECONDS;

  public static readonly WRITE_IS_FOR_GOOD =
    "Read-write is picked before a session's first message, and stays: start a new session to change it";

  /**
   * What each later job of a session that writes is told first (#Q6491): the
   * conversation remembers a worktree that may not be there any more.
   */
  public static readonly WORKTREE_NOTE =
    "Note: this session paused since your last turn. Its worktree is either as you left it, or a new one if nothing was left to keep: run `git status` and `git branch --show-current` before you go on.";

  /**
   * Minimum interval between live `message.updated` text flushes (#Q4894).
   * Tool state changes flush immediately; text deltas flush on first delta
   * and at most every `FLUSH_MS` thereafter.
   */
  public static readonly FLUSH_MS = 400;

  /**
   * The most blank space kept of a text cut in the middle of a turn: what
   * `agentRun.logged.blank` holds.
   */
  protected static readonly BLANK_CHARS = 255;

  /**
   * What a member without `ai:chat` is told when they name a bot (#Q5906).
   */
  public static readonly NEEDS_AI_CHAT =
    "You need the ai:chat permission to talk to bots.";

  /**
   * Sentinel stored in `pendingCommandId` when a member clicks Approve/Deny
   * while the card's originating turn has not emitted its `result` line yet
   * (#Q4896). Once Turn 1 emits `result`, `consumeLogUnlocked` immediately
   * delivers the queued decision note instead of closing the answer as `done`.
   */
  protected static readonly AWAITING_TURN_END =
    "00000000-0000-0000-0000-000000000000";

  protected readonly alepha = $inject(Alepha);
  protected readonly log = $logger();
  protected readonly sessions = $repository(chatSessions);
  protected readonly messages = $repository(chatMessages);
  protected readonly rooms = $repository(chatRooms);
  protected readonly agents = $repository(bots);
  protected readonly engine = $inject(BotEngine);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly audience = $inject(ChatAudience);
  protected readonly credentials = $inject(ChatCredentials);
  protected readonly preamble = $inject(ChatHostPreamble);
  protected readonly streamParser = $inject(ChatStreamParser);
  protected readonly titles = $inject(ChatSessionTitle);
  protected readonly resumes = $inject(ChatSessionResume);
  protected readonly live = $inject(ChatLive);
  protected readonly security = $inject(SecurityProvider);
  protected readonly dateTime = $inject(DateTimeProvider);
  protected readonly database = $inject(DatabaseProvider);
  protected readonly serializer = $inject(ChatSerializer);
  protected readonly keptWork = $inject(ChatKeptWork);

  protected static readonly MAX_ACTIVE_TURNS = 200;
  protected static readonly MAX_LAUNCHED_SOURCES = 1_000;

  /**
   * Per-turn streaming buffer keyed on `answer.id`: keeps raw un-trimmed text,
   * active tool steps with their inputs/summaries, and last flush timestamp
   * (#Q4894). Bounded so orphaned entries (e.g. turns completed on another
   * replica) cannot accumulate without limit (#Q5688).
   */
  protected readonly turns = new Map<string, TurnStreamState>();

  /**
   * Tracks the last effective source mode launched for each `sessionId` so
   * resumed turns know when `./src` was unmounted or mounted again (#Q5417).
   * Bounded to avoid unbounded growth across long-lived processes (#Q5688).
   */
  protected readonly lastLaunchedSource = new Map<string, ChatSource>();

  protected rememberTurn(answerId: string, state: TurnStreamState): void {
    this.turns.delete(answerId);
    while (this.turns.size >= ChatHostSessions.MAX_ACTIVE_TURNS) {
      const oldest = this.turns.keys().next().value;
      if (oldest === undefined) break;
      this.turns.delete(oldest);
    }
    this.turns.set(answerId, state);
  }

  protected rememberLaunchedSource(
    sessionId: string,
    source: ChatSource,
  ): void {
    this.lastLaunchedSource.delete(sessionId);
    while (
      this.lastLaunchedSource.size >= ChatHostSessions.MAX_LAUNCHED_SOURCES
    ) {
      const oldest = this.lastLaunchedSource.keys().next().value;
      if (oldest === undefined) break;
      this.lastLaunchedSource.delete(oldest);
    }
    this.lastLaunchedSource.set(sessionId, source);
  }

  constructor() {
    this.hostJobs.registerVisibilityGuard({
      canRead: (job, userId) => this.canReadChatJob(job, userId),
      canReadLog: (job, userId) => this.canReadChatLog(job, userId),
      canReadMany: (jobs, userId) => this.canReadChatJobs(jobs, userId),
      canReadForUsers: (job, userIds) =>
        this.canReadChatJobForUsers(job, userIds),
    });
  }

  /**
   * Workspace name for a chat session: `chat-<sessionId>` (41 chars, within
   * Bay's workspace name pattern).
   */
  public static workspaceOf(sessionId: string): string {
    return `chat-${sessionId}`;
  }

  /**
   * Unique session key for an agent: `"lore"` or the project agent's UUID.
   */
  public static agentKeyOf(target: ChatHostTarget): string {
    return target.agent?.id ?? target.handle.toLowerCase();
  }

  /**
   * Per-`(roomId, userId, agentKey)` mutex key so `startTurn`, log streaming,
   * command acks, job endings, card decisions and `stopTurn` all serialize on
   * the same session chain (#Q4893).
   */
  public static lockKeyOf(
    roomId: string,
    userId: string,
    agentKey: string,
  ): string {
    return `${roomId}:${userId}:${agentKey}`;
  }

  /**
   * Privacy guard for `chat`-lane host jobs (#Q4893): only members currently
   * allowed to read the session's room may view the job or its logs. Fails
   * closed if the session or room cannot be found (including members removed
   * from a private room).
   */
  public async canReadChatJob(
    job: HostJobVisibilityRef,
    userId: string,
  ): Promise<boolean> {
    if (job.kind !== "agent" || job.input.lane !== "chat") return true;
    const allowed = await this.canReadChatJobs([job], userId);
    return allowed.has(job.id);
  }

  /**
   * The raw log of a room's turn holds what its tools answered, which the
   * room itself hides (#Q5896): once one of them answered a credential, only
   * a personal room's own member reads it.
   */
  protected async canReadChatLog(
    job: HostJobVisibilityRef,
    userId: string,
  ): Promise<boolean> {
    const session =
      (await this.sessions.findOne({ where: { jobId: { eq: job.id } } })) ??
      (job.subjectType === "chat_session" && job.subjectId
        ? await this.sessions.findOne({
            where: { sessionId: { eq: job.subjectId } },
          })
        : undefined);
    const roomId = session?.roomId ?? job.input.key?.chatRoomId;
    if (!roomId) return false;
    const room = await this.rooms.findOne({ where: { id: { eq: roomId } } });
    if (room?.personalOf === userId) return true;
    return !(await this.credentials.heldIn(roomId));
  }

  /**
   * Batched privacy guard for `chat`-lane host jobs (#Q5493): passes non-chat
   * jobs through, batch-loads `chat_sessions` (by `jobId` then fallback
   * `sessionId`, then the room the job was launched for, since a session that
   * started again names another job and id, #Q6322), batch-loads `chat_rooms` (enforcing `room.projectId ===
   * job.projectId`), and checks room readability once per distinct project.
   */
  public async canReadChatJobs(
    jobs: HostJobVisibilityRef[],
    userId: string,
  ): Promise<Set<string>> {
    const allowed = new Set<string>();
    const chatJobs: HostJobVisibilityRef[] = [];
    for (const job of jobs) {
      if (job.kind !== "agent" || job.input.lane !== "chat") {
        allowed.add(job.id);
      } else {
        chatJobs.push(job);
      }
    }
    if (chatJobs.length === 0) return allowed;

    const jobIds = [...new Set(chatJobs.map((job) => job.id))];
    const byJobRows = await this.sessions.findMany({
      where: { jobId: { inArray: jobIds } },
      columns: ["jobId", "sessionId", "roomId"],
    });
    const sessionByJobId = new Map<string, { roomId: string }>();
    for (const row of byJobRows) {
      if (row.jobId) sessionByJobId.set(row.jobId, row);
    }

    const fallbackSessionIds = [
      ...new Set(
        chatJobs.flatMap((job) =>
          !sessionByJobId.has(job.id) &&
          job.subjectType === "chat_session" &&
          job.subjectId
            ? [job.subjectId]
            : [],
        ),
      ),
    ];
    const sessionBySessionId = new Map<string, { roomId: string }>();
    if (fallbackSessionIds.length > 0) {
      const bySessionRows = await this.sessions.findMany({
        where: { sessionId: { inArray: fallbackSessionIds } },
        columns: ["jobId", "sessionId", "roomId"],
      });
      for (const row of bySessionRows) {
        sessionBySessionId.set(row.sessionId, row);
      }
    }

    const jobRoomId = new Map<string, string>();
    const roomIds = new Set<string>();
    for (const job of chatJobs) {
      const session =
        sessionByJobId.get(job.id) ??
        (job.subjectType === "chat_session" && job.subjectId
          ? sessionBySessionId.get(job.subjectId)
          : undefined);
      const roomId = session?.roomId ?? job.input.key?.chatRoomId;
      if (!roomId) continue;
      jobRoomId.set(job.id, roomId);
      roomIds.add(roomId);
    }
    if (roomIds.size === 0) return allowed;

    const rooms = await this.rooms.findMany({
      where: { id: { inArray: [...roomIds] } },
    });
    const roomById = new Map(rooms.map((room) => [room.id, room]));

    const matchedRooms = new Map<string, ChatRoom>();
    for (const job of chatJobs) {
      const roomId = jobRoomId.get(job.id);
      if (!roomId) continue;
      const room = roomById.get(roomId);
      if (!room || room.projectId !== job.projectId) continue;
      matchedRooms.set(room.id, room);
    }
    if (matchedRooms.size === 0) return allowed;

    const readableRooms = await this.audience.readableRoomIds(
      [...matchedRooms.values()],
      userId,
    );
    for (const job of chatJobs) {
      const roomId = jobRoomId.get(job.id);
      if (!roomId) continue;
      const room = matchedRooms.get(roomId);
      if (
        room &&
        room.projectId === job.projectId &&
        readableRooms.has(roomId)
      ) {
        allowed.add(job.id);
      }
    }
    return allowed;
  }

  /**
   * Batched recipient check for a single `chat`-lane job (#Q5493): resolves
   * the session, room and audience once across all recipients.
   */
  public async canReadChatJobForUsers(
    job: HostJobVisibilityRef,
    userIds: string[],
  ): Promise<Set<string>> {
    if (job.kind !== "agent" || job.input.lane !== "chat") {
      return new Set(userIds);
    }
    if (userIds.length === 0) return new Set();
    let session =
      job.subjectType === "chat_session" && job.subjectId
        ? await this.sessions.findOne({
            where: { sessionId: { eq: job.subjectId } },
          })
        : undefined;
    if (!session) {
      session = await this.sessions.findOne({
        where: { jobId: { eq: job.id } },
      });
    }
    const roomId = session?.roomId ?? job.input.key?.chatRoomId;
    if (!roomId) return new Set();
    const room = await this.rooms.findOne({
      where: { id: { eq: roomId }, projectId: { eq: job.projectId } },
    });
    if (!room) return new Set();
    const audience = new Set(await this.audience.of(room));
    return new Set(userIds.filter((id) => audience.has(id)));
  }

  /**
   * Resolves the host engine and, if available, runs `trigger` on the member's
   * session for `target` in `room`.
   */
  public async startTurn(
    room: ChatRoom,
    trigger: ChatMessage,
    user: UserAccountToken,
    target: ChatHostTarget,
    options?: {
      pageContext?: ChatPageContext;
      modelOverride?: string | null;
      /** `write` opens a session that writes: ignored once there is one. */
      sourceOverride?: ChatSource | null;
      resolved?: BotEngineResolved;
      /**
       * The project's members, when the caller read them already: the
       * prompt names who wrote each message.
       */
      roster?: ProjectRosterEntry[];
      /**
       * What a turn already running does to this one: `note` (the default)
       * posts "I am still answering", `refuse` posts nothing and answers
       * `busy`, for a wake that waits its turn (#Q5803).
       */
      whenBusy?: "note" | "refuse";
    },
  ): Promise<ChatHostStartResult> {
    if (
      !this.security.checkUserPermission(user, LorePermissions.AI_CHAT)
        .isAuthorized
    ) {
      return {
        handled: false,
        refusal: {
          ok: false,
          code: "no_host",
          reason: ChatHostSessions.NEEDS_AI_CHAT,
        },
      };
    }

    const agentKey = ChatHostSessions.agentKeyOf(target);
    const lockKey = ChatHostSessions.lockKeyOf(room.id, user.id, agentKey);
    return this.serialize(lockKey, async () => {
      const resolved =
        options?.resolved ??
        (await this.engine.of(room.projectId, target.agent));
      if (!resolved.ok) {
        return { handled: false, refusal: resolved };
      }

      const agentHandle = target.agent?.handle ?? target.handle;
      const agentId = target.agent?.id;
      const agentName = target.agent?.name ?? "Lore";
      const messageService = this.alepha.inject(ChatMessageService);
      const decorateFreshAnswer = (msg: ChatMessage): ChatMessageResource =>
        messageService.toResource(msg, {
          ...(target.agent ? { agentName: target.agent.name } : {}),
          ...(target.agent
            ? { agentSprite: BotSprites.ofRow(target.agent) }
            : {}),
          mentions: [],
          reactions: [],
          attachments: [],
        });
      const recipients =
        room.personalOf === user.id ? [user.id] : await this.audience.of(room);

      const existing = await this.sessions.findOne({
        where: {
          roomId: { eq: room.id },
          userId: { eq: user.id },
          agentKey: { eq: agentKey },
        },
      });

      const busy = async (sessionId?: string): Promise<ChatHostStartResult> => {
        if (options?.whenBusy === "refuse") {
          return { handled: false, busy: true };
        }
        await this.postNote(
          room,
          { agent: agentHandle, agentId },
          user.id,
          "I am still answering your last message here: ask again once it is done.",
        );
        return { handled: true, ...(sessionId ? { sessionId } : {}) };
      };

      // At most one in-flight turn per `(room, member, agent)` at a time.
      if (existing?.activeAnswerId) {
        const currentAnswer = await this.messages.findOne({
          where: { id: { eq: existing.activeAnswerId } },
        });
        if (
          currentAnswer?.agentRun?.status === "running" ||
          currentAnswer?.agentRun?.status === "paused"
        ) {
          return busy(existing.sessionId);
        }
      }

      const now = this.dateTime.nowISOString();

      const moved =
        !!existing &&
        (existing.hostId !== resolved.host.id ||
          existing.agentCli !== resolved.agent);
      // Its last job was stopped, or failed, before the agent opened the
      // conversation (#Q6322): a first turn again, under an id of its own
      // since the agent may refuse one it has seen. What the member asked and
      // the bot never read is part of this request (#Q6325); the rest comes
      // back quoted, as a fresh session quotes the room.
      const lost =
        !!existing?.started &&
        !moved &&
        !existing.jobId &&
        !(await this.resumes.canResume(existing));
      const needsReset = !existing || moved || lost;
      // The same host still holds the worktree of a session that writes: the
      // conversation starts again, the work does not (#Q6491).
      const keepsWorktree = lost && existing.sourceOverride === "write";
      // An unstarted row's last launch was refused: nothing was read either.
      const firstTurn = needsReset || !existing.started;
      const prevLastMessageId = firstTurn ? undefined : existing.lastMessageId;
      // Read before the row moves on to this turn's message.
      const unread =
        existing && firstTurn
          ? await this.resumes.unread(existing, trigger, agentHandle)
          : [];

      const initialModelOverride =
        typeof options?.modelOverride === "string" &&
        options.modelOverride.trim()
          ? options.modelOverride.trim()
          : undefined;
      const initialSourceOverride =
        options?.sourceOverride === "none" ||
        (options?.sourceOverride === "write" && !existing)
          ? options.sourceOverride
          : undefined;
      // A session that writes does so for good, and none starts writing
      // halfway (#E262).
      const setsSource =
        options?.sourceOverride !== undefined &&
        options.sourceOverride !== "write" &&
        existing?.sourceOverride !== "write";

      // The running answer, then the claim that makes it the session's, then
      // the room sees it: the session never names an answer that is not
      // there, and a turn another replica started first leaves nothing of
      // this one (#Q6424).
      const answer = await this.messages.create({
        roomId: room.id,
        agent: agentHandle,
        ...(agentId ? { agentId } : {}),
        body: "",
        references: [],
        agentRun: { status: "running", mentionerId: user.id, startedAt: now },
      });
      const asRead = { activeAnswerId: existing?.activeAnswerId ?? null };

      let claimed: ChatSession | undefined;
      if (!existing) {
        const sessionId = randomUUID();
        claimed = await this.createSession({
          projectId: room.projectId,
          roomId: room.id,
          userId: user.id,
          agentKey,
          sessionId,
          started: false,
          hostId: resolved.host.id,
          agentCli: resolved.agent,
          workspace: ChatHostSessions.workspaceOf(sessionId),
          activeAnswerId: answer.id,
          lastMessageId: trigger.id,
          logOffset: 0,
          lastSpokeAt: now,
          ...(initialModelOverride
            ? { modelOverride: initialModelOverride }
            : {}),
          ...(initialSourceOverride
            ? { sourceOverride: initialSourceOverride }
            : {}),
        });
      } else if (needsReset) {
        // Sessions live on the original host's disk and belong to one CLI. A
        // lost one keeps the model the member chose: its host and CLI are the same.
        const sessionId = randomUUID();
        claimed = await this.claim(existing.id, asRead, {
          sessionId,
          started: false,
          hostId: resolved.host.id,
          agentCli: resolved.agent,
          workspace: keepsWorktree
            ? existing.workspace
            : ChatHostSessions.workspaceOf(sessionId),
          jobId: null as never,
          activeAnswerId: answer.id,
          lastMessageId: trigger.id,
          logOffset: 0,
          pendingCommandId: null as never,
          pendingMessage: null as never,
          lastSpokeAt: now,
          model: null as never,
          ...(moved || options?.modelOverride !== undefined
            ? { modelOverride: (initialModelOverride ?? null) as never }
            : {}),
          ...(setsSource
            ? { sourceOverride: (initialSourceOverride ?? null) as never }
            : {}),
          contextTokens: null as never,
          contextWindow: null as never,
          turns: null as never,
          lastTurnMs: null as never,
          commit: null as never,
          ref: null as never,
        });
      } else {
        claimed = await this.claim(existing.id, asRead, {
          activeAnswerId: answer.id,
          lastMessageId: trigger.id,
          lastSpokeAt: now,
          ...(!existing.started && options?.modelOverride !== undefined
            ? { modelOverride: (initialModelOverride ?? null) as never }
            : {}),
          ...(!existing.started && setsSource
            ? { sourceOverride: (initialSourceOverride ?? null) as never }
            : {}),
        });
      }

      if (!claimed) {
        await this.messages.deleteById(answer.id);
        return busy(existing?.sessionId);
      }
      const session = claimed;
      await this.publish(room, answer, "message.created", {
        resource: decorateFreshAnswer(answer),
        recipients,
      });

      const effective = this.resolveEffectiveLaunch(session, resolved);
      const prevSource = session.started
        ? (this.lastLaunchedSource.get(session.sessionId) ??
          (session.sourceOverride === "write"
            ? "write"
            : session.commit
              ? "read"
              : undefined))
        : undefined;
      const sourceChanged =
        session.started &&
        prevSource !== undefined &&
        prevSource !== effective.source
          ? effective.source
          : undefined;

      const turnPrompt = await this.preamble.buildTurn({
        room,
        trigger,
        user,
        agent: target.agent,
        // `@lore`'s project override: its playbook and its tools, each
        // when set (#E240).
        ...(!target.agent && resolved.playbook
          ? { playbook: resolved.playbook }
          : {}),
        ...(!target.agent && resolved.tools?.length
          ? { tools: resolved.tools }
          : {}),
        source: effective.source,
        workspace: session.workspace,
        firstTurn: !session.started,
        prevLastMessageId,
        ...(unread.length ? { unread } : {}),
        pageContext: options?.pageContext,
        ...(options?.roster ? { roster: options.roster } : {}),
        ...(resolved.project ? { project: resolved.project } : {}),
        ...(sourceChanged ? { sourceChanged } : {}),
      });

      // Case 1: live running job -> enqueue `job-message` with async fallback.
      if (session.jobId) {
        const liveJob = await this.hostJobs.get(session.jobId);
        if (liveJob && liveJob.status === "running") {
          try {
            const cmdId = await this.hostJobs.sendMessage(
              liveJob.id,
              turnPrompt,
              user.id,
            );
            await this.sessions.updateById(session.id, {
              pendingCommandId: cmdId,
              pendingMessage: turnPrompt,
              lastSpokeAt: now,
            });
            const linked = await this.messages.updateById(answer.id, {
              agentRun: {
                status: "running",
                mentionerId: user.id,
                jobId: liveJob.id,
                startedAt: now,
              },
            });
            const decoratedLinked = await this.publish(
              room,
              linked,
              "message.updated",
              {
                resource: decorateFreshAnswer(linked),
                recipients,
              },
            );
            return {
              handled: true,
              sessionId: session.sessionId,
              jobId: liveJob.id,
              answer: linked,
              decoratedAnswer: decoratedLinked,
            };
          } catch (error) {
            this.log.info(
              "Live chat job rejected synchronous sendMessage; falling back to --resume",
              { sessionId: session.sessionId, jobId: liveJob.id, error },
            );
          }
        }
      }

      // Cases 2 & 3: start a new chat-lane job (--resume if started, else --session-id).
      try {
        const job = await this.launchJob(
          session,
          { ...resolved, model: effective.model, source: effective.source },
          turnPrompt,
          user.id,
          session.started,
          target.agent,
        );
        this.rememberLaunchedSource(session.sessionId, effective.source);
        await this.sessions.updateById(session.id, {
          started: true,
          jobId: job.id,
          activeAnswerId: answer.id,
          logOffset: 0,
          pendingCommandId: null as never,
          pendingMessage: null as never,
          lastSpokeAt: now,
        });
        const linked = await this.messages.updateById(answer.id, {
          agentRun: {
            status: "running",
            mentionerId: user.id,
            jobId: job.id,
            startedAt: now,
          },
        });
        const decoratedLinked = await this.publish(
          room,
          linked,
          "message.updated",
          {
            resource: decorateFreshAnswer(linked),
            recipients,
          },
        );
        return {
          handled: true,
          sessionId: session.sessionId,
          jobId: job.id,
          answer: linked,
          decoratedAnswer: decoratedLinked,
        };
      } catch (error) {
        const reason =
          error instanceof Error
            ? error.message
            : "the session could not start";
        const failed = await this.failAnswer(
          room,
          answer,
          agentName,
          user.id,
          reason,
          undefined,
          undefined,
          {
            resource: decorateFreshAnswer,
            recipients,
          },
        );
        await this.sessions.updateById(session.id, {
          activeAnswerId: null as never,
          pendingCommandId: null as never,
          pendingMessage: null as never,
        });
        return {
          handled: true,
          sessionId: session.sessionId,
          answer: failed,
          decoratedAnswer: decorateFreshAnswer(failed),
        };
      }
    });
  }

  /**
   * Reports why no host engine can answer a mention in `room`, once per
   * refusal reason so repeated mentions do not flood the room (#Q4893).
   */
  public async reportNoEngine(
    room: ChatRoom,
    target: ChatHostTarget,
    mentionerId: string,
    reason: string,
  ): Promise<void> {
    const agentHandle = target.agent?.handle ?? target.handle;
    const agentId = target.agent?.id;
    const line = `_${reason}_`;
    const recent = await this.messages.findMany({
      where: { roomId: { eq: room.id }, agent: { eq: agentHandle } },
      orderBy: [{ column: "id", direction: "desc" }],
      limit: 5,
    });
    const last = recent[0];
    if (last && last.agentRun?.status === "failed" && last.body === line) {
      return;
    }
    await this.postNote(
      room,
      { agent: agentHandle, agentId },
      mentionerId,
      reason,
    );
  }

  /**
   * Sends a member's confirmation-card decision (`Approved by ...` / `Denied by ...`)
   * back to the chat session's live job, or restarts the session with `--resume`
   * if the live job already ended (#Q4896).
   */
  public async sendDecisionNote(
    sessionRow: ChatSession,
    answer: ChatMessage,
    room: ChatRoom,
    user: UserAccountToken,
    note: string,
  ): Promise<void> {
    const lockKey = ChatHostSessions.lockKeyOf(
      sessionRow.roomId,
      sessionRow.userId,
      sessionRow.agentKey,
    );
    await this.serialize(lockKey, async () => {
      const session = await this.sessions.findOne({
        where: { id: { eq: sessionRow.id } },
      });
      if (!session) return;

      if (session.activeAnswerId && session.activeAnswerId !== answer.id) {
        throw this.busyWithAnother();
      }

      const now = this.dateTime.nowISOString();

      // Fast-approve race (#Q4896): Turn 1 paused the card during MCP but has
      // not emitted its own `result` line yet. Queue the decision note until
      // Turn 1's `result` lands so Turn 1's `result` never closes the approved
      // turn early.
      const queued =
        session.activeAnswerId === answer.id &&
        (await this.claim(
          session.id,
          { activeAnswerId: answer.id },
          {
            pendingCommandId: ChatHostSessions.AWAITING_TURN_END,
            pendingMessage: note,
            lastSpokeAt: now,
          },
        ));
      if (queued) {
        // As stored now, with how far its text goes in the log (#Q5996).
        const stored = await this.messages.findOne({
          where: { id: { eq: answer.id } },
        });
        const logged = stored?.agentRun?.logged;
        const runningRun: NonNullable<ChatMessage["agentRun"]> = {
          status: "running",
          mentionerId: user.id,
          ...(answer.agentRun?.jobId ? { jobId: answer.agentRun.jobId } : {}),
          ...(answer.agentRun?.tools?.length
            ? { tools: answer.agentRun.tools }
            : {}),
          ...(logged ? { logged } : {}),
        };
        const resumedAnswer = await this.messages.updateById(answer.id, {
          agentRun: runningRun,
        });
        await this.publish(room, resumedAnswer, "message.updated");
        return;
      }

      if (session.activeAnswerId !== answer.id) {
        await this.deliverDecisionUnlocked(
          session,
          answer,
          room,
          user.id,
          note,
        );
        return;
      }
      // Its turn ended on another replica between the read and the queueing.
      const [free, ended] = await Promise.all([
        this.sessions.getById(session.id),
        this.messages.getById(answer.id),
      ]);
      if (free.activeAnswerId) throw this.busyWithAnother();
      await this.deliverDecisionUnlocked(free, ended, room, user.id, note);
    });
  }

  protected busyWithAnother(): ConflictError {
    return new ConflictError(
      "Wait for the agent's current reply to finish before deciding this card",
    );
  }

  protected async deliverDecisionUnlocked(
    read: ChatSession,
    answer: ChatMessage,
    room: ChatRoom,
    userId: string,
    note: string,
  ): Promise<void> {
    const agentRow = await this.agentRowOf(read);
    const agentName = agentRow?.name ?? "Lore";
    const now = this.dateTime.nowISOString();

    // The session is this answer's again, unless a turn took it since.
    const session = await this.claim(
      read.id,
      { activeAnswerId: read.activeAnswerId ?? null },
      { activeAnswerId: answer.id, lastSpokeAt: now },
    );
    if (!session) throw this.busyWithAnother();

    // Prepare streaming buffer so post-decision text continues cleanly after any pre-card text.
    this.rememberTurn(answer.id, {
      text: answer.body ?? "",
      baseText: answer.body ?? "",
      assistantFallback: "",
      sawStreamDelta: false,
      needsParagraphBreak: Boolean(answer.body?.trim()),
      ...(room.personalOf ? { keepNarration: true } : {}),
      tools: (answer.agentRun?.tools ?? []).map((tool, index) => ({
        // Its own, when it was kept: the cards tell the steps of a whole
        // conversation apart by it.
        id: tool.id ?? `restored-${index}`,
        name: stripMcpLorePrefix(tool.name),
        state: tool.state,
        ...(tool.card ? { card: tool.card as TraceStepCard } : {}),
        ...(tool.at !== undefined ? { at: tool.at } : {}),
        ...(tool.cardIndex !== undefined ? { cardIndex: tool.cardIndex } : {}),
        ...(tool.summary ? { summary: tool.summary } : {}),
        ...(tool.card ? { card: tool.card as TraceStepCard } : {}),
      })),
      lastTextFlushedAt: 0,
    });

    const runningRun: NonNullable<ChatMessage["agentRun"]> = {
      status: "running",
      mentionerId: userId,
      ...(answer.agentRun?.jobId ? { jobId: answer.agentRun.jobId } : {}),
      ...(answer.agentRun?.tools?.length
        ? { tools: answer.agentRun.tools }
        : {}),
      ...(room.personalOf && answer.body?.trim()
        ? { resumedAt: answer.body.trimEnd().length }
        : {}),
    };
    const resumedAnswer = await this.messages.updateById(answer.id, {
      agentRun: runningRun,
    });
    await this.publish(room, resumedAnswer, "message.updated");

    // Case 1: live running job -> deliver over stdin via `job-message` with async fallback.
    if (session.jobId) {
      const liveJob = await this.hostJobs.get(session.jobId);
      if (liveJob && liveJob.status === "running") {
        try {
          const cmdId = await this.hostJobs.sendMessage(
            liveJob.id,
            note,
            userId,
          );
          await this.sessions.updateById(session.id, {
            pendingCommandId: cmdId,
            pendingMessage: note,
            lastSpokeAt: now,
          });
          return;
        } catch (error) {
          this.log.info(
            "Live chat job rejected decision sendMessage; falling back to --resume",
            {
              sessionId: session.sessionId,
              jobId: liveJob.id,
              error,
            },
          );
        }
      }
    }

    // Case 2: live job ended -> resume the same sessionId with `--resume` so
    // the one-shot grant keyed on `(sessionId, userId, tool, argumentsHash)` still matches.
    const resolved = await this.engine.of(session.projectId, agentRow);
    if (!resolved.ok) {
      await this.failAnswer(
        room,
        resumedAnswer,
        agentName,
        userId,
        resolved.reason,
        session.jobId,
      );
      await this.sessions.updateById(session.id, {
        jobId: null as never,
        activeAnswerId: null as never,
        logOffset: 0,
        pendingCommandId: null as never,
        pendingMessage: null as never,
      });
      return;
    }

    try {
      const effective = this.resolveEffectiveLaunch(session, resolved);
      const job = await this.launchJob(
        session,
        { ...resolved, model: effective.model, source: effective.source },
        note,
        userId,
        session.started,
        agentRow,
      );
      this.rememberLaunchedSource(session.sessionId, effective.source);
      await this.sessions.updateById(session.id, {
        started: true,
        jobId: job.id,
        activeAnswerId: answer.id,
        logOffset: 0,
        pendingCommandId: null as never,
        pendingMessage: null as never,
        lastSpokeAt: now,
      });
      const linked = await this.messages.updateById(answer.id, {
        agentRun: {
          ...runningRun,
          jobId: job.id,
        },
      });
      await this.publish(room, linked, "message.updated");
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.message
          : "could not resume the chat session";
      await this.failAnswer(
        room,
        resumedAnswer,
        agentName,
        userId,
        reason,
        session.jobId,
      );
      await this.sessions.updateById(session.id, {
        jobId: null as never,
        activeAnswerId: null as never,
        logOffset: 0,
        pendingCommandId: null as never,
        pendingMessage: null as never,
      });
    }
  }

  /**
   * Seeds or updates `(roomId, userId, agentKey)` so replying to a posted
   * prompt reply resumes the prompt job's exact agent session inside its
   * original Bay workspace (#Q4900).
   */
  public async seedPromptSession(input: {
    projectId: number;
    roomId: string;
    userId: string;
    agentKey: string;
    sessionId: string;
    hostId: string;
    agentCli: string;
    workspace: string;
    lastMessageId: string;
  }): Promise<void> {
    const lockKey = ChatHostSessions.lockKeyOf(
      input.roomId,
      input.userId,
      input.agentKey,
    );
    await this.serialize(lockKey, async () => {
      const existing = await this.sessions.findOne({
        where: {
          roomId: { eq: input.roomId },
          userId: { eq: input.userId },
          agentKey: { eq: input.agentKey },
        },
      });
      if (existing?.activeAnswerId) {
        const active = await this.messages.findOne({
          where: { id: { eq: existing.activeAnswerId } },
        });
        if (
          active?.agentRun?.status === "running" ||
          active?.agentRun?.status === "paused"
        ) {
          return;
        }
      }
      const now = this.dateTime.nowISOString();
      const asRead = { activeAnswerId: existing?.activeAnswerId ?? null };
      if (existing) {
        // Left alone when a turn claimed the session since.
        await this.claim(existing.id, asRead, {
          sessionId: input.sessionId,
          started: true,
          hostId: input.hostId,
          agentCli: input.agentCli,
          workspace: input.workspace,
          jobId: null as never,
          activeAnswerId: null as never,
          lastMessageId: input.lastMessageId,
          logOffset: 0,
          pendingCommandId: null as never,
          pendingMessage: null as never,
          lastSpokeAt: now,
        });
      } else {
        await this.createSession({
          projectId: input.projectId,
          roomId: input.roomId,
          userId: input.userId,
          agentKey: input.agentKey,
          sessionId: input.sessionId,
          started: true,
          hostId: input.hostId,
          agentCli: input.agentCli,
          workspace: input.workspace,
          lastMessageId: input.lastMessageId,
          logOffset: 0,
          lastSpokeAt: now,
        });
      }
    });
  }

  /**
   * Waits for all in-flight per-session log/event handlers to settle (for specs).
   */
  public async settled(): Promise<void> {
    await this.serializer.settled(this);
  }

  /**
   * Streams and finalizes active turns when Bay delivers stdout log frames.
   */
  protected readonly onJobLog = $hook({
    on: "host:job:log",
    handler: async ({ jobId, stream }) => {
      if (stream !== "stdout") return;
      let session = await this.sessions.findOne({
        where: { jobId: { eq: jobId } },
      });
      if (!session) {
        const job = await this.hostJobs.get(jobId);
        if (job?.subjectType === "chat_session" && job.subjectId) {
          session = await this.sessions.findOne({
            where: { sessionId: { eq: job.subjectId } },
          });
        }
      }
      if (!session) return;
      const lockKey = ChatHostSessions.lockKeyOf(
        session.roomId,
        session.userId,
        session.agentKey,
      );
      await this.serialize(lockKey, () =>
        this.consumeLogUnlocked(session.id, jobId),
      );
    },
  });

  /**
   * Async fallback: if Bay refuses a `job-message` (e.g. "the job is finishing"
   * or "no such job runs"), restart the session with `--resume` using the
   * saved `pendingMessage`.
   */
  protected readonly onCommandProgressed = $hook({
    on: "machine:command:progressed",
    handler: async ({ command, commit, ref }) => {
      if (
        command.kind === "job-run" &&
        command.status === "running" &&
        (commit || ref)
      ) {
        const jobId =
          typeof command.payload?.jobId === "string"
            ? command.payload.jobId
            : undefined;
        if (!jobId) return;
        const session = await this.sessions.findOne({
          where: { jobId: { eq: jobId } },
        });
        if (!session) return;
        const lockKey = ChatHostSessions.lockKeyOf(
          session.roomId,
          session.userId,
          session.agentKey,
        );
        await this.serialize(lockKey, async () => {
          const fresh = await this.sessions.findOne({
            where: { id: { eq: session.id } },
          });
          if (!fresh) return;
          await this.sessions.updateById(fresh.id, {
            ...(commit ? { commit } : {}),
            ...(ref ? { ref } : {}),
          });
        });
        return;
      }
      if (command.kind !== "job-message" || command.status !== "failed") return;
      const direct = await this.sessions.findOne({
        where: { pendingCommandId: { eq: command.id } },
      });
      if (direct) {
        const lockKey = ChatHostSessions.lockKeyOf(
          direct.roomId,
          direct.userId,
          direct.agentKey,
        );
        await this.serialize(lockKey, () =>
          this.retryPendingUnlocked(direct.id, command.id),
        );
        return;
      }
      // If `startTurn`/`sendDecisionNote` was still holding its lock while the
      // command failed, serialize on active sessions for this host so the
      // retry sees `pendingCommandId` once committed.
      const candidates = await this.sessions.findMany({
        where: {
          hostId: { eq: command.machineId },
          activeAnswerId: { isNotNull: true },
        },
      });
      for (const candidate of candidates) {
        const lockKey = ChatHostSessions.lockKeyOf(
          candidate.roomId,
          candidate.userId,
          candidate.agentKey,
        );
        await this.serialize(lockKey, () =>
          this.retryPendingUnlocked(candidate.id, command.id),
        );
      }
    },
  });

  /**
   * Clears `jobId` when a chat job ends and fails any still-running turn with
   * a link to the ended job (unless a finishing-job `job-message` race can be
   * retried automatically on `--resume`).
   */
  protected readonly onJobEnded = $hook({
    on: "host:job:ended",
    handler: async ({ job }) => {
      let session = await this.sessions.findOne({
        where: { jobId: { eq: job.id } },
      });
      if (!session && job.subjectType === "chat_session" && job.subjectId) {
        session = await this.sessions.findOne({
          where: { sessionId: { eq: job.subjectId } },
        });
      }
      // Moved to another host or agent while the job was still open: its own
      // id is gone from the session, what it left on that host is not.
      if (!session && ChatKeptWork.speaks(job)) {
        const { chatRoomId, chatAgentId } = job.input.key ?? {};
        session =
          chatRoomId && job.startedBy
            ? await this.sessions.findOne({
                where: {
                  roomId: { eq: chatRoomId },
                  userId: { eq: job.startedBy },
                  agentKey: { eq: chatAgentId ?? "lore" },
                },
              })
            : undefined;
      }
      if (!session) return;
      const { id } = session;
      const lockKey = ChatHostSessions.lockKeyOf(
        session.roomId,
        session.userId,
        session.agentKey,
      );
      const ended = this.serialize(lockKey, async () => {
        await this.keptWork.record(id, job);
        await this.handleJobEndedUnlocked(id, job);
      });
      // Refused as it was dispatched, a job ends inside its own launch, which
      // holds the lock: waited for, neither would ever finish (#Q6491). The
      // turn is failed right after the launch instead.
      // So does one its session's lock cancels before a machine has it (#Q6536).
      if (
        (job.subjectId && this.launching.has(job.subjectId)) ||
        this.cancelling.has(job.id)
      ) {
        ended.catch((error) =>
          this.log.error("Could not end the turn of an ended chat job", {
            jobId: job.id,
            error,
          }),
        );
        return;
      }
      await ended;
    },
  });

  /**
   * The sessions whose job is being started, by `sessionId`: see the end
   * handler above.
   */
  protected readonly launching = new Set<string>();

  /**
   * The jobs being cancelled by a caller that holds their session's lock: see
   * the end handler above.
   */
  protected readonly cancelling = new Set<string>();

  /**
   * Cancels a session's job while holding that session's lock. A job no
   * machine has picked up ends inside this call, so its end handler must not
   * wait for the lock (#Q6536).
   */
  protected async cancelUnderLock(
    jobId: string,
    userId: string,
  ): Promise<void> {
    this.cancelling.add(jobId);
    try {
      await this.hostJobs.cancel(jobId, userId).catch(() => undefined);
    } finally {
      this.cancelling.delete(jobId);
    }
  }

  protected async launchJob(
    session: ChatSession,
    resolved: {
      host: AgentHostRef;
      account?: { id: string; name: string };
      hostLogin?: boolean;
      agent: string;
      model?: string;
      source: ChatSource;
      repository?: string | null;
      tools?: string[];
    },
    prompt: string,
    startedBy: string,
    resume: boolean,
    agent?: Bot,
  ): Promise<HostJobSummary> {
    const writes = resolved.source === "write";
    // A conversation that started again keeps the workspace of the one before
    // it, so its first job resumes too.
    const again =
      writes &&
      (resume ||
        session.workspace !== ChatHostSessions.workspaceOf(session.sessionId));
    this.launching.add(session.sessionId);
    try {
      return await this.agentJobs.start({
        projectId: session.projectId,
        host: resolved.host.id,
        ...(resolved.hostLogin || !resolved.account
          ? { agent: resolved.agent }
          : { agentAccount: resolved.account.id }),
        resolved: {
          host: resolved.host,
          agent: resolved.agent,
          ...(resolved.hostLogin || !resolved.account
            ? { hostLogin: true }
            : {
                account: {
                  id: resolved.account.id,
                  name: resolved.account.name,
                },
              }),
        },
        ...(resolved.repository !== undefined
          ? { repository: resolved.repository }
          : {}),
        ...(resolved.model ? { model: resolved.model } : {}),
        prompt: again
          ? `${ChatHostSessions.WORKTREE_NOTE}\n\n${prompt}`
          : prompt,
        workspace: session.workspace,
        source: {
          mode: resolved.source,
          ...(writes
            ? {
                branch: scratchBranchOf(session.workspace),
                ...(again ? { resume: true } : {}),
              }
            : {}),
        },
        lane: "chat",
        session: resume
          ? { id: session.sessionId, resume: true }
          : { id: session.sessionId },
        chatRoomId: session.roomId,
        chatSessionId: session.sessionId,
        ...(agent?.id ? { chatAgentId: agent.id } : {}),
        // A project bot's tools, or `@lore`'s as the project overrode them
        // (#E240).
        ...(agent?.tools?.length
          ? { allowedTools: agent.tools }
          : !agent && resolved.tools?.length
            ? { allowedTools: resolved.tools }
            : {}),
        // `bot` names a built-in only: a project bot is `chatAgentId`, and its
        // handle may be one a built-in reserved since (`reviewer`), which must
        // never earn that built-in's rights (#E240).
        ...(agent ? {} : { bot: BuiltinBotRegistry.LORE }),
        startedBy,
        // A member's turn, or their answer to a pending call (#Q4917).
        byHand: true,
        subjectType: "chat_session",
        subjectId: session.sessionId,
        timeoutSeconds: writes
          ? ChatHostSessions.WRITE_SESSION_TIMEOUT_SECONDS
          : ChatHostSessions.SESSION_TIMEOUT_SECONDS,
      });
    } finally {
      this.launching.delete(session.sessionId);
    }
  }

  protected async consumeLogUnlocked(
    sessionRowId: string,
    jobId: string,
  ): Promise<void> {
    const session = await this.sessions.findOne({
      where: { id: { eq: sessionRowId } },
    });
    if (!session || session.jobId !== jobId || !session.activeAnswerId) return;
    const activeAnswerId = session.activeAnswerId;
    const asRead = { jobId, activeAnswerId, logOffset: session.logOffset };

    const from = await this.readFrom(session, jobId, activeAnswerId);
    const { stdout } = await this.hostJobs.readLog(jobId, { stdout: from });
    if (!stdout) return;
    const lastNewline = stdout.lastIndexOf("\n");
    if (lastNewline < 0) return;

    const complete = stdout.slice(0, lastNewline + 1);
    const rawLines = complete.slice(0, -1).split("\n");
    const lineEntries = rawLines.map((line) => ({
      line,
      bytes: Buffer.byteLength(`${line}\n`, "utf8"),
    }));
    const fullNextOffset = from + Buffer.byteLength(complete, "utf8");

    const answer = await this.messages.findOne({
      where: { id: { eq: activeAnswerId } },
    });
    if (!answer) {
      await this.claim(session.id, asRead, {
        logOffset: fullNextOffset,
        activeAnswerId: null as never,
      });
      return;
    }

    const room = await this.rooms.findOne({
      where: { id: { eq: session.roomId } },
    });
    if (!room) return;

    const agentName = await this.agentNameOf(session);
    const state = this.turnStateOf(answer, room);
    // Read after the log: a credential in it was kept before the tool
    // answered the bot (#Q5896).
    const mask = await this.credentials.maskOf(room.id);
    state.mask = mask;
    state.takesTitle = !!room.personalOf;
    const parsed = this.streamParser.parseTurnLines(
      session.agentCli,
      lineEntries.map((it) => ({ ...it, line: mask.text(it.line) })),
      state,
    );
    this.hideCredentials(state, mask);
    // Only forward (#Q6424): a turn read again from its answer's stored text
    // starts behind the session.
    const nextOffset = Math.max(from + parsed.consumedBytes, session.logOffset);
    state.logged = { jobId, offset: nextOffset };
    this.streamParser.takeTitle(state);
    await this.keepTitle(room, state, parsed.finished && !parsed.failed);
    const { body, tools: storedTools } = this.storedTurnOf(
      room,
      state,
      state.text,
    );

    if (parsed.finished) {
      this.turns.delete(answer.id);
      // Whoever moves the session past these lines ends the turn (#Q6424).
      const claimed = await this.claimEnd(
        session,
        asRead,
        answer,
        from,
        nextOffset,
      );
      if (!claimed) return;
      const asClaimed = { jobId, activeAnswerId };
      const now = this.dateTime.nowISOString();
      // Re-read the answer fresh so a confirmation card paused by MCP during
      // this turn is preserved instead of overwritten with `done` (#Q4896).
      const latestAnswer =
        (await this.messages.findOne({ where: { id: { eq: answer.id } } })) ??
        answer;
      const finishedAt = state.finishedAt ?? now;
      const startedAt = answer.agentRun?.startedAt ?? state.startedAt;
      const lastTurnMs =
        startedAt !== undefined
          ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt))
          : undefined;
      if (parsed.failed) {
        await this.failAnswer(
          room,
          latestAnswer,
          agentName,
          session.userId,
          parsed.error ?? "the turn failed",
          jobId,
          storedTools,
        );
      } else if (
        claimed.pendingCommandId === ChatHostSessions.AWAITING_TURN_END &&
        claimed.pendingMessage
      ) {
        // Turn 1 finished while an Approve/Deny decision was queued (#Q4896):
        // persist Turn 1's output, advance logOffset, and immediately dispatch
        // the queued decision note as Turn 2 on the same answer.
        //
        // Whoever takes the note off the session sends it (#Q6424): the end's
        // own claim can be had twice, by a replica that read the session
        // between the two.
        const taken = await this.database.transactional(async () => {
          const advanced = await this.claim(
            session.id,
            {
              ...asClaimed,
              pendingCommandId: ChatHostSessions.AWAITING_TURN_END,
            },
            {
              logOffset: nextOffset,
              pendingCommandId: null as never,
              pendingMessage: null as never,
              lastSpokeAt: now,
              ...(parsed.telemetry?.model
                ? { model: parsed.telemetry.model }
                : {}),
            },
          );
          if (!advanced) return undefined;
          const stored = await this.messages.updateById(answer.id, {
            body,
            agentRun: {
              status: "running",
              mentionerId: session.userId,
              jobId,
              ...(startedAt ? { startedAt } : {}),
              ...(storedTools.length ? { tools: storedTools } : {}),
            },
          });
          return { advanced, stored };
        });
        if (!taken) return;
        await this.deliverDecisionUnlocked(
          taken.advanced,
          taken.stored,
          room,
          session.userId,
          claimed.pendingMessage,
        );
        return;
      } else if (latestAnswer.agentRun?.status === "paused") {
        const stored = await this.messages.updateById(answer.id, {
          body,
          agentRun: {
            ...latestAnswer.agentRun,
            logged: undefined,
            jobId,
            ...(startedAt ? { startedAt } : {}),
            ...(storedTools.length ? { tools: storedTools } : {}),
          },
        });
        await this.publish(room, stored, "message.updated");
      } else if (!state.text.trim() && storedTools.length === 0) {
        // A turn that ended with neither a word nor a tool (#Q5199): Claude
        // Code's `result` is "" when the turn produced no text, and stored
        // as is the answer, created empty to show "thinking", read as an
        // empty message from the agent. It says why instead, as every
        // failure of a run does.
        await this.failAnswer(
          room,
          latestAnswer,
          agentName,
          session.userId,
          "the turn ended without a reply",
          jobId,
          storedTools,
        );
      } else {
        const stored = await this.messages.updateById(answer.id, {
          body,
          agentRun: {
            ...(latestAnswer.agentRun ?? {
              status: "done",
              mentionerId: session.userId,
            }),
            status: "done",
            logged: undefined,
            jobId,
            ...(startedAt ? { startedAt } : {}),
            finishedAt,
            ...(storedTools.length ? { tools: storedTools } : {}),
          },
        });
        await this.publish(room, stored, "message.updated");
      }
      // Keep `jobId` live for subsequent turns; clear active turn state. Not
      // of a session that moved on: stopped meanwhile, it may hold a turn.
      await this.claim(session.id, asClaimed, {
        activeAnswerId: null as never,
        pendingCommandId: null as never,
        pendingMessage: null as never,
        lastSpokeAt: now,
        turns: (session.turns ?? 0) + 1,
        ...(lastTurnMs !== undefined && Number.isFinite(lastTurnMs)
          ? { lastTurnMs }
          : {}),
        ...(parsed.telemetry?.model ? { model: parsed.telemetry.model } : {}),
        ...(parsed.telemetry?.contextTokens !== undefined
          ? { contextTokens: parsed.telemetry.contextTokens }
          : {}),
        ...(parsed.telemetry?.contextWindow !== undefined
          ? { contextWindow: parsed.telemetry.contextWindow }
          : {}),
      });
      return;
    }

    // Turn still in flight: persist and broadcast throttled live updates over
    // `ChatLive` (#Q4894). The session moves past these lines and the answer
    // says how far it goes in the log in one transaction, so no word is
    // behind the session's logOffset without it (#Q5996), and a replica that
    // read the same lines writes nothing (#Q6424).
    const nowMs = this.dateTime.nowMillis();
    // A room shows no card: a call being written changes nothing there.
    const textChanged =
      parsed.textChanged || (parsed.writingChanged && !!room.personalOf);
    const shouldFlush =
      parsed.toolChanged ||
      (textChanged &&
        (state.lastTextFlushedAt === 0 ||
          nowMs - state.lastTextFlushedAt >= ChatHostSessions.FLUSH_MS));
    const advance = () =>
      this.claim(session.id, asRead, {
        logOffset: nextOffset,
        ...(parsed.telemetry?.model && parsed.telemetry.model !== session.model
          ? { model: parsed.telemetry.model }
          : {}),
      });
    if (!shouldFlush) {
      if (!(await advance())) this.turns.delete(answer.id);
      return;
    }
    if (textChanged) state.lastTextFlushedAt = nowMs;
    const text = this.cutTextOf(state);
    const live = this.storedTurnOf(room, state, text);
    const end = text.trimEnd().length;
    const blank = text.slice(end, end + ChatHostSessions.BLANK_CHARS);
    const stored = await this.database.transactional(async () => {
      if (!(await advance())) return undefined;
      const latestAnswer =
        (await this.messages.findOne({ where: { id: { eq: answer.id } } })) ??
        answer;
      const isPaused = latestAnswer.agentRun?.status === "paused";
      const startedAt = latestAnswer.agentRun?.startedAt ?? state.startedAt;
      return this.messages.updateById(answer.id, {
        body: live.body,
        agentRun: {
          ...(latestAnswer.agentRun ?? {
            status: "running",
            mentionerId: session.userId,
          }),
          status: isPaused ? "paused" : "running",
          mentionerId: session.userId,
          jobId,
          logged: { jobId, offset: nextOffset, ...(blank ? { blank } : {}) },
          ...(startedAt ? { startedAt } : {}),
          ...(live.tools.length ? { tools: live.tools } : {}),
        },
      });
    });
    if (!stored) {
      // What this replica holds of the turn is another's to tell.
      this.turns.delete(answer.id);
      return;
    }
    await this.publish(room, stored, "message.updated");
  }

  /**
   * Claims the lines that end a turn, for the one replica that will end it.
   *
   * The answer keeps where they start: a replica that stops before it ended
   * the turn leaves a session past them, and the next one to look reads them
   * again from the answer.
   */
  protected claimEnd(
    session: ChatSession,
    asRead: { jobId: string; activeAnswerId: string; logOffset: number },
    answer: ChatMessage,
    from: number,
    nextOffset: number,
  ): Promise<ChatSession | undefined> {
    const { jobId } = asRead;
    return this.database.transactional(async () => {
      const claimed = await this.claim(session.id, asRead, {
        logOffset: nextOffset,
      });
      if (
        claimed &&
        answer.agentRun &&
        answer.agentRun.logged?.jobId !== jobId
      ) {
        const latest = await this.messages.getById(answer.id);
        await this.messages.updateById(answer.id, {
          agentRun: {
            ...(latest.agentRun ?? answer.agentRun),
            logged: { jobId, offset: from },
          },
        });
      }
      return claimed;
    });
  }

  /**
   * Where in its job's log a turn is read from (#Q5996): what follows the
   * session's `logOffset` while this replica holds what it read before, else
   * what follows the answer's stored text, which may be behind it. A turn
   * another replica read since is no longer the one held here.
   */
  protected async readFrom(
    session: ChatSession,
    jobId: string,
    answerId: string,
  ): Promise<number> {
    const held = this.turns.get(answerId)?.logged;
    if (held?.jobId === jobId && held.offset === session.logOffset) {
      return session.logOffset;
    }
    const answer = await this.messages.findOne({
      where: { id: { eq: answerId } },
    });
    const logged = answer?.agentRun?.logged;
    const stored = logged?.jobId === jobId;
    // A turn a decision has just prepared read nothing of this job: it stays
    // until some replica stores what the job says next.
    if (stored || held?.jobId === jobId) this.turns.delete(answerId);
    return stored ? logged.offset : session.logOffset;
  }

  /**
   * A turn as its answer stores it: `text` (the turn's, or what
   * {@link cutTextOf} shows of it) with no blank space around it, as the
   * column trims it, and the steps with no credential in them, since a
   * step's input may have been parsed before a tool answered the same value.
   * A personal conversation reads in the order it was written (#Q5914), so
   * its steps keep their place in that body, and the cards of the quests and
   * folios they wrote (#Q6590); a room draws its answer as the final reply,
   * its steps folded.
   */
  protected storedTurnOf(
    room: ChatRoom,
    state: TurnStreamState,
    text: string,
  ): {
    body: string;
    tools: NonNullable<NonNullable<ChatMessage["agentRun"]>["tools"]>;
  } {
    const parsed = this.streamParser.toStoredTools(
      state.tools,
      room.personalOf ? "lore" : false,
      room.personalOf ? 0 : undefined,
    );
    const tools = state.mask?.value(parsed) ?? parsed;
    const body = text.trim();
    const shift = text.length - text.trimStart().length;
    // Where a credential begun at the end of a cut text was hidden: a step
    // past it comes after the marker, never inside.
    const hiddenFrom =
      text !== state.text && text.endsWith(CredentialMask.HIDDEN)
        ? text.length - CredentialMask.HIDDEN.length
        : text.length;
    return {
      body,
      tools: tools.map((tool) => {
        if (tool.at === undefined) return tool;
        const at = tool.at > hiddenFrom ? body.length : tool.at - shift;
        return { ...tool, at: Math.min(Math.max(0, at), body.length) };
      }),
    };
  }

  /**
   * Hides the credentials the streamed deltas cut across lines in the turn's
   * text, and moves each step's place by what that took before it.
   */
  protected hideCredentials(
    state: TurnStreamState,
    mask: CredentialMask,
  ): void {
    const text = mask.text(state.text);
    if (text === state.text) return;
    for (const tool of state.tools) {
      if (tool.at !== undefined) {
        tool.at = mask.text(state.text.slice(0, tool.at)).length;
      }
    }
    state.text = text;
  }

  /**
   * The text of a turn cut before its end, which may stop in the middle of
   * a credential or of the session's title.
   */
  protected cutTextOf(state: TurnStreamState): string {
    const text = state.takesTitle ? this.titles.cut(state.text) : state.text;
    return state.mask?.partial(text) ?? text;
  }

  /**
   * Stores the title the bot gave a personal session (#Q5987), before the
   * answer is published: a page that reads the session again on that frame
   * finds it. A session opened with no text (an image alone) and given no
   * title takes the first line of its answer. Never touches the member's
   * own `title`.
   */
  protected async keepTitle(
    room: ChatRoom,
    state: TurnStreamState,
    answered: boolean,
  ): Promise<void> {
    if (!room.personalOf || room.generatedTitle) return;
    let title = state.title && state.mask?.text(state.title);
    if (!title && answered) {
      const [written] = await this.messages.findMany({
        where: {
          roomId: { eq: room.id },
          authorId: { eq: room.personalOf },
          body: { ne: "" },
          deletedAt: { isNull: true },
        },
        limit: 1,
      });
      if (!written) title = this.titles.firstLine(state.text);
    }
    if (!title) return;
    await this.rooms.updateById(
      room.id,
      { generatedTitle: title },
      { touch: false },
    );
  }

  protected turnStateOf(answer: ChatMessage, room: ChatRoom): TurnStreamState {
    let state = this.turns.get(answer.id);
    if (!state) {
      const body = answer.body ?? "";
      const text = body + (body ? (answer.agentRun?.logged?.blank ?? "") : "");
      const stored = answer.agentRun?.tools ?? [];
      // Read back in the middle of a turn whose narration is kept (another
      // replica, a restart): its text came as deltas, so the whole message
      // that repeats them is not appended after them.
      const restored =
        !!room.personalOf && (text.trim().length > 0 || stored.length > 0);
      // Text written before the member's decision ends a paragraph.
      const resumedAt = answer.agentRun?.resumedAt;
      const written = text.trimEnd().length;
      state = {
        text,
        baseText: restored && resumedAt ? text.slice(0, resumedAt) : "",
        assistantFallback: "",
        sawStreamDelta: restored,
        ...(room.personalOf ? { keepNarration: true } : {}),
        ...(restored
          ? {
              restored: true,
              needsParagraphBreak:
                written > 0 &&
                (stored.at(-1)?.at === written || resumedAt === written),
            }
          : {}),
        startedAt: answer.agentRun?.startedAt,
        finishedAt: answer.agentRun?.finishedAt,
        tools: stored.map((tool, index) => ({
          id: tool.id ?? `restored-${index}`,
          name: stripMcpLorePrefix(tool.name),
          state: tool.state,
          ...(tool.summary ? { summary: tool.summary } : {}),
          ...(tool.kind ? { kind: tool.kind } : {}),
          ...(tool.target ? { target: tool.target } : {}),
          ...(tool.startedAt
            ? {
                startedAt: tool.startedAt,
                startedAtMs: Date.parse(tool.startedAt),
              }
            : {}),
          ...(tool.durationMs !== undefined
            ? { durationMs: tool.durationMs }
            : {}),
          ...(tool.preview !== undefined ? { preview: tool.preview } : {}),
          ...(tool.previewTruncated ? { previewTruncated: true } : {}),
          ...(tool.card ? { card: tool.card as TraceStepCard } : {}),
          ...(tool.at !== undefined ? { at: tool.at } : {}),
          ...(tool.cardIndex !== undefined
            ? { cardIndex: tool.cardIndex }
            : {}),
        })),
        lastTextFlushedAt: 0,
      };
      this.rememberTurn(answer.id, state);
    }
    return state;
  }

  protected async retryPendingUnlocked(
    sessionRowId: string,
    failedCommandId: string,
  ): Promise<void> {
    const session = await this.sessions.findOne({
      where: { id: { eq: sessionRowId } },
    });
    if (
      !session ||
      session.pendingCommandId !== failedCommandId ||
      !session.activeAnswerId ||
      !session.pendingMessage
    ) {
      return;
    }

    // The refusal and the job's end each retry it, maybe on two replicas: the
    // one that takes it launches the job (#Q6424).
    const prompt = session.pendingMessage;
    const taken = await this.claim(
      session.id,
      { pendingCommandId: failedCommandId },
      { pendingCommandId: null as never, pendingMessage: null as never },
    );
    if (!taken) return;
    const room = await this.rooms.findOne({
      where: { id: { eq: session.roomId } },
    });
    const answer = await this.messages.findOne({
      where: { id: { eq: session.activeAnswerId } },
    });
    if (!room || !answer) {
      await this.sessions.updateById(session.id, {
        pendingCommandId: null as never,
        pendingMessage: null as never,
        activeAnswerId: null as never,
      });
      return;
    }

    const agentRow = await this.agentRowOf(session);
    const agentName = agentRow?.name ?? "Lore";
    const resolved = await this.engine.of(session.projectId, agentRow);
    if (!resolved.ok) {
      await this.failAnswer(
        room,
        answer,
        agentName,
        session.userId,
        resolved.reason,
        session.jobId,
      );
      await this.sessions.updateById(session.id, {
        jobId: null as never,
        activeAnswerId: null as never,
        logOffset: 0,
        pendingCommandId: null as never,
        pendingMessage: null as never,
      });
      return;
    }

    let nextSession: ChatSession = session;
    let resume = session.started;
    if (
      session.hostId !== resolved.host.id ||
      session.agentCli !== resolved.agent
    ) {
      const sessionId = randomUUID();
      nextSession = await this.sessions.updateById(session.id, {
        sessionId,
        started: false,
        hostId: resolved.host.id,
        agentCli: resolved.agent,
        workspace: ChatHostSessions.workspaceOf(sessionId),
        model: null as never,
        modelOverride: null as never,
        contextTokens: null as never,
        contextWindow: null as never,
        turns: null as never,
        lastTurnMs: null as never,
        commit: null as never,
        ref: null as never,
      });
      resume = false;
    }

    try {
      const effective = this.resolveEffectiveLaunch(nextSession, resolved);
      const job = await this.launchJob(
        nextSession,
        { ...resolved, model: effective.model, source: effective.source },
        prompt,
        session.userId,
        resume,
        agentRow,
      );
      this.rememberLaunchedSource(nextSession.sessionId, effective.source);
      await this.sessions.updateById(nextSession.id, {
        started: true,
        jobId: job.id,
        logOffset: 0,
        pendingCommandId: null as never,
        pendingMessage: null as never,
        lastSpokeAt: this.dateTime.nowISOString(),
      });
      const linked = await this.messages.updateById(answer.id, {
        agentRun: {
          status: "running",
          mentionerId: session.userId,
          jobId: job.id,
          ...(answer.agentRun?.tools?.length
            ? { tools: answer.agentRun.tools }
            : {}),
        },
      });
      await this.publish(room, linked, "message.updated");
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.message
          : "could not resume the chat session";
      await this.failAnswer(
        room,
        answer,
        agentName,
        session.userId,
        reason,
        session.jobId,
      );
      await this.sessions.updateById(nextSession.id, {
        jobId: null as never,
        activeAnswerId: null as never,
        logOffset: 0,
        pendingCommandId: null as never,
        pendingMessage: null as never,
      });
    }
  }

  protected async handleJobEndedUnlocked(
    sessionRowId: string,
    job: HostJobSummary,
  ): Promise<void> {
    // Drain any unread stdout lines that landed right before job end.
    await this.consumeLogUnlocked(sessionRowId, job.id);

    const session = await this.sessions.findOne({
      where: { id: { eq: sessionRowId } },
    });
    if (!session || session.jobId !== job.id) return;

    // Race: the previous idle job exited cleanly right as we sent `job-message`.
    if (
      session.activeAnswerId &&
      session.pendingCommandId &&
      session.pendingMessage &&
      job.status === "succeeded"
    ) {
      await this.retryPendingUnlocked(session.id, session.pendingCommandId);
      return;
    }

    if (session.activeAnswerId) {
      const [room, answer] = await Promise.all([
        this.rooms.findOne({ where: { id: { eq: session.roomId } } }),
        this.messages.findOne({
          where: { id: { eq: session.activeAnswerId } },
        }),
      ]);
      if (
        room &&
        answer &&
        (answer.agentRun?.status === "running" ||
          (answer.agentRun?.status === "paused" && job.status !== "succeeded"))
      ) {
        const agentName = await this.agentNameOf(session);
        const reason =
          job.reason?.trim() || `the session ended (${job.status})`;
        await this.failAnswer(
          room,
          answer,
          agentName,
          session.userId,
          reason,
          job.id,
        );
      }
    }

    await this.claim(
      session.id,
      { jobId: job.id },
      {
        jobId: null as never,
        activeAnswerId: null as never,
        logOffset: 0,
        pendingCommandId: null as never,
        pendingMessage: null as never,
        ...(job.commit && session.commit !== job.commit
          ? { commit: job.commit }
          : {}),
      },
    );
  }

  /**
   * Resolves effective model and source for a job launch, falling
   * back cleanly if a saved model override became stale after a host change
   * (#Q5417).
   */
  protected resolveEffectiveLaunch(
    session: Pick<ChatSession, "modelOverride" | "sourceOverride">,
    resolved: {
      agent: string;
      model?: string;
      source: "read" | "none";
      host: { hostAgentModels?: Record<string, Array<{ id: string }>> };
    },
  ): { model?: string; source: ChatSource } {
    const hostModels = resolved.host.hostAgentModels?.[resolved.agent];
    const override = session.modelOverride?.trim();
    const model =
      override && modelBelongsTo(resolved.agent, override, hostModels)
        ? override
        : resolved.model;
    const source: ChatSource =
      resolved.source === "none" ? "none" : (session.sourceOverride ?? "read");
    return { ...(model ? { model } : {}), source };
  }

  /**
   * Cancels the session's live warm job and clears `jobId`, keeping `sessionId`
   * so the next turn resumes history (`--resume` / `session/load`). Refused
   * with 409 while a turn is running or paused on a confirmation (#Q5417).
   */
  public async restartWarmSession(
    room: ChatRoom,
    userId: string,
    agentKey: string,
  ): Promise<void> {
    const lockKey = ChatHostSessions.lockKeyOf(room.id, userId, agentKey);
    await this.serialize(lockKey, async () => {
      const session = await this.sessions.findOne({
        where: {
          roomId: { eq: room.id },
          userId: { eq: userId },
          agentKey: { eq: agentKey },
        },
      });
      if (!session) return;
      if (session.activeAnswerId) {
        const active = await this.messages.findOne({
          where: { id: { eq: session.activeAnswerId } },
        });
        if (
          active?.agentRun?.status === "running" ||
          active?.agentRun?.status === "paused"
        ) {
          throw new ConflictError(
            "Cannot restart the warm session while a turn is running or waiting on a confirmation.",
          );
        }
      }
      const jobId = session.jobId;
      await this.sessions.updateById(session.id, {
        jobId: null as never,
        pendingCommandId: null as never,
        pendingMessage: null as never,
      });
      if (jobId) {
        await this.cancelUnderLock(jobId, userId);
      }
    });
  }

  /**
   * Saves per-conversation narrow-only overrides on `chat_sessions` (creating
   * an unstarted row if none exists yet) and recycles any warm live job so the
   * next turn launches under the new model/source (#Q5417).
   */
  public async updateSessionOverrides(
    room: ChatRoom,
    user: UserAccountToken,
    target: ChatHostTarget,
    patch: {
      modelOverride?: string | null;
      sourceOverride?: ChatSource | null;
    },
  ): Promise<ChatSession> {
    const agentKey = ChatHostSessions.agentKeyOf(target);
    const lockKey = ChatHostSessions.lockKeyOf(room.id, user.id, agentKey);
    return this.serialize(lockKey, async () => {
      const resolved = await this.engine.of(room.projectId, target.agent);
      if (!resolved.ok) {
        throw new BadRequestError(resolved.reason);
      }

      if (patch.sourceOverride === "read") {
        throw new BadRequestError(
          "Source override can only narrow read to none; it cannot widen source mode.",
        );
      }

      const trimmedModel =
        typeof patch.modelOverride === "string"
          ? patch.modelOverride.trim()
          : patch.modelOverride;
      if (typeof trimmedModel === "string" && trimmedModel.length > 0) {
        const hostModels = resolved.host.hostAgentModels?.[resolved.agent];
        if (!modelBelongsTo(resolved.agent, trimmedModel, hostModels)) {
          throw new BadRequestError(
            `The model "${trimmedModel}" does not belong to ${resolved.agent}.`,
          );
        }
      }

      const existing = await this.sessions.findOne({
        where: {
          roomId: { eq: room.id },
          userId: { eq: user.id },
          agentKey: { eq: agentKey },
        },
      });
      if (
        patch.sourceOverride === "write" ||
        (patch.sourceOverride !== undefined &&
          existing?.sourceOverride === "write")
      ) {
        throw new BadRequestError(ChatHostSessions.WRITE_IS_FOR_GOOD);
      }

      if (existing?.activeAnswerId) {
        const active = await this.messages.findOne({
          where: { id: { eq: existing.activeAnswerId } },
        });
        if (
          active?.agentRun?.status === "running" ||
          active?.agentRun?.status === "paused"
        ) {
          throw new ConflictError(
            "Cannot change session overrides while a turn is running or waiting on a confirmation.",
          );
        }
      }

      const nextModelOverride =
        patch.modelOverride === undefined
          ? undefined
          : trimmedModel && trimmedModel.length > 0
            ? trimmedModel
            : null;
      const nextSourceOverride =
        patch.sourceOverride === undefined
          ? undefined
          : resolved.source === "none"
            ? null
            : patch.sourceOverride;

      let updated: ChatSession;
      if (!existing) {
        const sessionId = randomUUID();
        updated = await this.sessions.create({
          projectId: room.projectId,
          roomId: room.id,
          userId: user.id,
          agentKey,
          sessionId,
          started: false,
          hostId: resolved.host.id,
          agentCli: resolved.agent,
          workspace: ChatHostSessions.workspaceOf(sessionId),
          logOffset: 0,
          ...(nextModelOverride ? { modelOverride: nextModelOverride } : {}),
          ...(nextSourceOverride ? { sourceOverride: nextSourceOverride } : {}),
        });
      } else {
        const prevJobId = existing.jobId;
        updated = await this.sessions.updateById(existing.id, {
          ...(nextModelOverride !== undefined
            ? {
                modelOverride: nextModelOverride as never,
                model: null as never,
              }
            : {}),
          ...(nextSourceOverride !== undefined
            ? {
                sourceOverride: nextSourceOverride as never,
                ...(nextSourceOverride === "none"
                  ? { commit: null as never, ref: null as never }
                  : {}),
              }
            : {}),
          ...(prevJobId
            ? {
                jobId: null as never,
                pendingCommandId: null as never,
                pendingMessage: null as never,
              }
            : {}),
        });
        if (prevJobId) {
          await this.cancelUnderLock(prevJobId, user.id);
        }
      }
      return updated;
    });
  }

  /**
   * Cancels any running host job for `(room, userId)` and finishes the active
   * answer in place, preserving whatever text already streamed (#Q4898).
   */
  public async stopTurn(room: ChatRoom, userId: string): Promise<void> {
    const sessions = await this.sessions.findMany({
      where: { roomId: { eq: room.id }, userId: { eq: userId } },
    });
    for (const session of sessions) {
      const lockKey = ChatHostSessions.lockKeyOf(
        session.roomId,
        session.userId,
        session.agentKey,
      );
      await this.serialize(lockKey, async () => {
        const fresh = await this.sessions.findOne({
          where: { id: { eq: session.id } },
        });
        if (!fresh) return;
        const jobId = fresh.jobId;
        const activeAnswerId = fresh.activeAnswerId;
        await this.sessions.updateById(fresh.id, {
          jobId: null as never,
          activeAnswerId: null as never,
          pendingCommandId: null as never,
          pendingMessage: null as never,
        });
        if (jobId) {
          await this.cancelUnderLock(jobId, userId);
        }
        if (!activeAnswerId) return;
        const answer = await this.messages.findOne({
          where: { id: { eq: activeAnswerId } },
        });
        const state = this.turns.get(activeAnswerId);
        this.turns.delete(activeAnswerId);
        if (!answer) return;
        if (
          answer.agentRun?.status !== "running" &&
          answer.agentRun?.status !== "paused"
        ) {
          return;
        }
        const { body, tools } = state
          ? this.storedTurnOf(room, state, this.cutTextOf(state))
          : {
              body: (answer.body ?? "").trim(),
              tools: answer.agentRun?.tools,
            };
        const stored = await this.messages.updateById(answer.id, {
          body,
          agentRun: {
            status: "done",
            mentionerId: answer.agentRun.mentionerId,
            ...(answer.agentRun.jobId ? { jobId: answer.agentRun.jobId } : {}),
            ...(answer.agentRun.startedAt
              ? { startedAt: answer.agentRun.startedAt }
              : {}),
            finishedAt: this.dateTime.nowISOString(),
            ...(tools?.length ? { tools } : {}),
          },
        });
        await this.publish(room, stored, "message.updated");
      });
    }
  }

  protected async failAnswer(
    room: ChatRoom,
    answer: ChatMessage,
    agentName: string,
    mentionerId: string,
    reason: string,
    jobId: string | undefined,
    tools?: NonNullable<NonNullable<ChatMessage["agentRun"]>["tools"]>,
    publishOptions?: {
      resource?: (message: ChatMessage) => ChatMessageResource;
      recipients?: string[];
    },
  ): Promise<ChatMessage> {
    const state = this.turns.get(answer.id);
    this.turns.delete(answer.id);
    const cut = state && this.storedTurnOf(room, state, this.cutTextOf(state));
    const line = `${agentName} could not finish: ${reason}`;
    const existing = cut?.body ?? answer.body ?? "";
    // The body may be the last one flushed, behind the steps: none falls
    // inside the note.
    const written = existing.trim() ? existing.trimEnd().length : 0;
    const resolvedTools = (tools ?? cut?.tools ?? answer.agentRun?.tools)?.map(
      (tool) =>
        tool.at === undefined
          ? tool
          : { ...tool, at: Math.min(tool.at, written) },
    );
    const body = existing.trim()
      ? `${existing.trimEnd()}\n\n_${line}_`
      : `_${line}_`;
    const stored = await this.messages.updateById(answer.id, {
      body,
      agentRun: {
        ...(answer.agentRun ?? { status: "failed", mentionerId }),
        status: "failed",
        logged: undefined,
        mentionerId,
        ...(jobId ? { jobId } : {}),
        ...((answer.agentRun?.startedAt ?? state?.startedAt)
          ? { startedAt: answer.agentRun?.startedAt ?? state?.startedAt }
          : {}),
        finishedAt: this.dateTime.nowISOString(),
        ...(resolvedTools?.length ? { tools: resolvedTools } : {}),
      },
    });
    await this.publish(room, stored, "message.updated", {
      ...(publishOptions?.resource
        ? { resource: publishOptions.resource(stored) }
        : {}),
      ...(publishOptions?.recipients
        ? { recipients: publishOptions.recipients }
        : {}),
    });
    return stored;
  }

  protected async postNote(
    room: ChatRoom,
    by: { agent: string; agentId?: string },
    mentionerId: string,
    line: string,
  ): Promise<void> {
    const message = await this.messages.create({
      roomId: room.id,
      agent: by.agent,
      ...(by.agentId ? { agentId: by.agentId } : {}),
      body: `_${line}_`,
      references: [],
      agentRun: { status: "failed", mentionerId },
    });
    await this.publish(room, message, "message.created");
  }

  protected async agentRowOf(session: ChatSession): Promise<Bot | undefined> {
    if (session.agentKey === "lore") return undefined;
    return this.agents.findOne(
      {
        where: { id: { eq: session.agentKey } },
      },
      { force: true },
    );
  }

  protected async agentNameOf(session: ChatSession): Promise<string> {
    const agent = await this.agentRowOf(session);
    return agent?.name ?? "Lore";
  }

  /**
   * Runs `fn` alone on a session, whichever replica asks (#Q6424). The writes
   * that must happen once are guarded besides: see {@link claim}.
   */
  protected serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return this.serializer.run(this, `session:${key}`, fn);
  }

  /**
   * Creates a member's session with a bot in a room, or answers nothing when
   * another replica created it first: the unique index says so.
   */
  protected async createSession(
    data: Parameters<typeof this.sessions.create>[0],
  ): Promise<ChatSession | undefined> {
    try {
      return await this.sessions.create(data);
    } catch (error) {
      if (error instanceof DbConflictError) return undefined;
      throw error;
    }
  }

  /**
   * Updates a session only while it still is as this replica read it, and
   * answers the row, or nothing when another replica moved it first (#Q6424).
   */
  protected async claim(
    id: string,
    asRead: {
      jobId?: string;
      activeAnswerId?: string | null;
      logOffset?: number;
      pendingCommandId?: string;
    },
    patch: Parameters<typeof this.sessions.updateById>[1],
  ): Promise<ChatSession | undefined> {
    const { activeAnswerId } = asRead;
    try {
      return await this.sessions.updateOne(
        {
          id: { eq: id },
          ...(asRead.jobId ? { jobId: { eq: asRead.jobId } } : {}),
          ...(activeAnswerId === undefined
            ? {}
            : {
                activeAnswerId: activeAnswerId
                  ? { eq: activeAnswerId }
                  : { isNull: true as const },
              }),
          ...(asRead.logOffset === undefined
            ? {}
            : { logOffset: { eq: asRead.logOffset } }),
          ...(asRead.pendingCommandId
            ? { pendingCommandId: { eq: asRead.pendingCommandId } }
            : {}),
        },
        patch,
      );
    } catch (error) {
      if (error instanceof DbEntityNotFoundError) return undefined;
      throw error;
    }
  }

  protected async publish(
    room: ChatRoom,
    message: ChatMessage,
    type: "message.created" | "message.updated",
    options?: {
      resource?: ChatMessageResource;
      recipients?: string[];
    },
  ): Promise<ChatMessageResource> {
    const resource =
      options?.resource ??
      (await this.alepha.inject(ChatMessageService).decorate([message]))[0]!;
    const recipients = options?.recipients ?? (await this.audience.of(room));
    await this.live.send(recipients, {
      type,
      projectId: room.projectId,
      roomId: room.id,
      message: resource,
    });
    return resource;
  }
}
