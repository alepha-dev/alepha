import { randomUUID } from "node:crypto";

import {
  AgentJobs,
  BoundParameters,
  HostJobs,
  type HostJobSummary,
  type HostJobVisibilityRef,
  LorePermissions,
} from "@lore/core/api";
import {
  AgentTranscript,
  applyTracePreviewBudget,
  modelBelongsTo,
  normalizeTraceStep,
  stripMcpLorePrefix,
  summarizeChatToolCall,
  type TraceStepKind,
  traceContentText,
} from "@lore/core/schemas";
import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import { BadRequestError, ConflictError } from "alepha/server";

import { type ChatAgent, chatAgents } from "../entities/chatAgents.ts";
import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { type ChatSession, chatSessions } from "../entities/chatSessions.ts";
import {
  ChatAgentEngine,
  type ChatAgentEngineRefusal,
} from "./ChatAgentEngine.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatHostPreamble, type ChatPageContext } from "./ChatHostPreamble.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMessageService } from "./ChatMessageService.ts";

/**
 * Target agent addressed by a member in a chat room (#Q4893).
 */
export interface ChatHostTarget {
  handle: string;
  agent?: ChatAgent;
}

/**
 * Result of attempting to handle a room mention via the Agent host engine.
 */
export type ChatHostStartResult =
  | { handled: true; sessionId?: string; jobId?: string; answer?: ChatMessage }
  | { handled: false; refusal: ChatAgentEngineRefusal };

export interface TurnToolStep {
  id: string;
  name: string;
  rawName?: string;
  acpKind?: string;
  title?: string;
  state: "running" | "done" | "failed";
  kind?: TraceStepKind;
  target?: string;
  startedAt?: string;
  startedAtMs?: number;
  durationMs?: number;
  preview?: string;
  previewTruncated?: boolean;
  input?: Record<string, unknown>;
  summary?: string;
}

export interface TurnStreamState {
  text: string;
  baseText: string;
  assistantFallback: string;
  sawStreamDelta: boolean;
  needsParagraphBreak?: boolean;
  tools: TurnToolStep[];
  lastTextFlushedAt: number;
  startedAt?: string;
  finishedAt?: string;
  model?: string;
  contextTokens?: number;
  contextWindow?: number;
}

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
   * Minimum interval between live `message.updated` text flushes (#Q4894).
   * Tool state changes flush immediately; text deltas flush on first delta
   * and at most every `FLUSH_MS` thereafter.
   */
  public static readonly FLUSH_MS = 400;

  /**
   * Sentinel stored in `pendingCommandId` when a member clicks Approve/Deny
   * while the card's originating turn has not emitted its `result` line yet
   * (#Q4896). Once Turn 1 emits `result`, `consumeLogUnlocked` immediately
   * delivers the queued decision note instead of closing the answer as `done`.
   */
  protected static readonly AWAITING_TURN_END =
    "00000000-0000-0000-0000-000000000000";

  protected readonly alepha = $inject(Alepha);
  protected readonly bound = $inject(BoundParameters);
  protected readonly log = $logger();
  protected readonly sessions = $repository(chatSessions);
  protected readonly messages = $repository(chatMessages);
  protected readonly rooms = $repository(chatRooms);
  protected readonly agents = $repository(chatAgents);
  protected readonly engine = $inject(ChatAgentEngine);
  protected readonly hostJobs = $inject(HostJobs);
  protected readonly agentJobs = $inject(AgentJobs);
  protected readonly audience = $inject(ChatAudience);
  protected readonly preamble = $inject(ChatHostPreamble);
  protected readonly live = $inject(ChatLive);
  protected readonly security = $inject(SecurityProvider);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Per-session serialization chains so concurrent log frames, job-end events
   * and command-progress acks never race on `logOffset` or `activeAnswerId`.
   */
  protected readonly locks = new Map<string, Promise<void>>();

  /**
   * Per-turn streaming buffer keyed on `answer.id`: keeps raw un-trimmed text,
   * active tool steps with their inputs/summaries, and last flush timestamp
   * (#Q4894).
   */
  protected readonly turns = new Map<string, TurnStreamState>();

  /**
   * Tracks the last effective source mode launched for each `sessionId` so
   * resumed turns know when `./src` was unmounted or mounted again (#Q5417).
   */
  protected readonly lastLaunchedSource = new Map<string, "read" | "none">();

  constructor() {
    this.hostJobs.registerVisibilityGuard({
      canRead: (job, userId) => this.canReadChatJob(job, userId),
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
   * Batched privacy guard for `chat`-lane host jobs (#Q5493): passes non-chat
   * jobs through, batch-loads `chat_sessions` (by `jobId` then fallback
   * `sessionId`), batch-loads `chat_rooms` (enforcing `room.projectId ===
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
    const byJobRows = await this.bound.collect(jobIds, (batch) =>
      this.sessions.findMany({
        where: { jobId: { inArray: batch } },
        columns: ["jobId", "sessionId", "roomId"],
      }),
    );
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
      const bySessionRows = await this.bound.collect(
        fallbackSessionIds,
        (batch) =>
          this.sessions.findMany({
            where: { sessionId: { inArray: batch } },
            columns: ["jobId", "sessionId", "roomId"],
          }),
      );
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
      if (!session) continue;
      jobRoomId.set(job.id, session.roomId);
      roomIds.add(session.roomId);
    }
    if (roomIds.size === 0) return allowed;

    const rooms = await this.bound.collect([...roomIds], (batch) =>
      this.rooms.findMany({
        where: { id: { inArray: batch } },
      }),
    );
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
    let session = await this.sessions.findOne({
      where: { jobId: { eq: job.id } },
    });
    if (!session && job.subjectType === "chat_session" && job.subjectId) {
      session = await this.sessions.findOne({
        where: { sessionId: { eq: job.subjectId } },
      });
    }
    if (!session) return new Set();
    const room = await this.rooms.findOne({
      where: { id: { eq: session.roomId }, projectId: { eq: job.projectId } },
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
      sourceOverride?: "read" | "none" | null;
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
          reason: "You need the ai:chat permission to talk to chat agents.",
        },
      };
    }

    const agentKey = ChatHostSessions.agentKeyOf(target);
    const lockKey = ChatHostSessions.lockKeyOf(room.id, user.id, agentKey);
    return this.serialize(lockKey, async () => {
      const resolved = await this.engine.of(room.projectId, target.agent);
      if (!resolved.ok) {
        return { handled: false, refusal: resolved };
      }

      const agentHandle = target.agent?.handle ?? target.handle;
      const agentId = target.agent?.id;
      const agentName = target.agent?.name ?? "Lore";

      const existing = await this.sessions.findOne({
        where: {
          roomId: { eq: room.id },
          userId: { eq: user.id },
          agentKey: { eq: agentKey },
        },
      });

      // At most one in-flight turn per `(room, member, agent)` at a time.
      if (existing?.activeAnswerId) {
        const currentAnswer = await this.messages.findOne({
          where: { id: { eq: existing.activeAnswerId } },
        });
        if (
          currentAnswer?.agentRun?.status === "running" ||
          currentAnswer?.agentRun?.status === "paused"
        ) {
          await this.postNote(
            room,
            { agent: agentHandle, agentId },
            user.id,
            "I am still answering your last message here: ask again once it is done.",
          );
          return { handled: true, sessionId: existing.sessionId };
        }
      }

      const now = this.dateTime.nowISOString();

      // Create the running answer message immediately so the room sees it.
      const answer = await this.messages.create({
        roomId: room.id,
        agent: agentHandle,
        ...(agentId ? { agentId } : {}),
        body: "",
        references: [],
        agentRun: { status: "running", mentionerId: user.id, startedAt: now },
      });
      await this.publish(room, answer, "message.created");

      let session: ChatSession;
      const needsReset =
        !existing ||
        existing.hostId !== resolved.host.id ||
        existing.agentCli !== resolved.agent;
      const prevLastMessageId = needsReset
        ? undefined
        : existing?.lastMessageId;

      const initialModelOverride =
        typeof options?.modelOverride === "string" &&
        options.modelOverride.trim()
          ? options.modelOverride.trim()
          : undefined;
      const initialSourceOverride =
        options?.sourceOverride === "none" ? ("none" as const) : undefined;

      if (!existing) {
        const sessionId = randomUUID();
        session = await this.sessions.create({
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
        // Sessions live on the original host's disk and belong to one CLI.
        const sessionId = randomUUID();
        session = await this.sessions.updateById(existing.id, {
          sessionId,
          started: false,
          hostId: resolved.host.id,
          agentCli: resolved.agent,
          workspace: ChatHostSessions.workspaceOf(sessionId),
          jobId: null as never,
          activeAnswerId: answer.id,
          lastMessageId: trigger.id,
          logOffset: 0,
          pendingCommandId: null as never,
          pendingMessage: null as never,
          lastSpokeAt: now,
          model: null as never,
          modelOverride: (initialModelOverride ?? null) as never,
          ...(options?.sourceOverride !== undefined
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
        session = await this.sessions.updateById(existing.id, {
          activeAnswerId: answer.id,
          lastMessageId: trigger.id,
          lastSpokeAt: now,
          ...(!existing.started && options?.modelOverride !== undefined
            ? { modelOverride: (initialModelOverride ?? null) as never }
            : {}),
          ...(!existing.started && options?.sourceOverride !== undefined
            ? { sourceOverride: (initialSourceOverride ?? null) as never }
            : {}),
        });
      }

      const effective = this.resolveEffectiveLaunch(session, resolved);
      const prevSource = session.started
        ? (this.lastLaunchedSource.get(session.sessionId) ??
          (session.commit ? "read" : undefined))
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
        source: effective.source,
        firstTurn: !session.started,
        prevLastMessageId,
        pageContext: options?.pageContext,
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
            await this.publish(room, linked, "message.updated");
            return {
              handled: true,
              sessionId: session.sessionId,
              jobId: liveJob.id,
              answer: linked,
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
        this.lastLaunchedSource.set(session.sessionId, effective.source);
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
        await this.publish(room, linked, "message.updated");
        return {
          handled: true,
          sessionId: session.sessionId,
          jobId: job.id,
          answer: linked,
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
        );
        await this.sessions.updateById(session.id, {
          activeAnswerId: null as never,
          pendingCommandId: null as never,
          pendingMessage: null as never,
        });
        return { handled: true, sessionId: session.sessionId, answer: failed };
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
        throw new ConflictError(
          "Wait for the agent's current reply to finish before deciding this card",
        );
      }

      const now = this.dateTime.nowISOString();

      // Fast-approve race (#Q4896): Turn 1 paused the card during MCP but has
      // not emitted its own `result` line yet. Queue the decision note until
      // Turn 1's `result` lands so Turn 1's `result` never closes the approved
      // turn early.
      if (session.activeAnswerId === answer.id) {
        const runningRun: NonNullable<ChatMessage["agentRun"]> = {
          status: "running",
          mentionerId: user.id,
          ...(answer.agentRun?.jobId ? { jobId: answer.agentRun.jobId } : {}),
          ...(answer.agentRun?.tools?.length
            ? { tools: answer.agentRun.tools }
            : {}),
        };
        const resumedAnswer = await this.messages.updateById(answer.id, {
          agentRun: runningRun,
        });
        await this.publish(room, resumedAnswer, "message.updated");
        await this.sessions.updateById(session.id, {
          pendingCommandId: ChatHostSessions.AWAITING_TURN_END,
          pendingMessage: note,
          lastSpokeAt: now,
        });
        return;
      }

      await this.deliverDecisionUnlocked(session, answer, room, user.id, note);
    });
  }

  protected async deliverDecisionUnlocked(
    session: ChatSession,
    answer: ChatMessage,
    room: ChatRoom,
    userId: string,
    note: string,
  ): Promise<void> {
    const agentRow = await this.agentRowOf(session);
    const agentName = agentRow?.name ?? "Lore";
    const now = this.dateTime.nowISOString();

    // Prepare streaming buffer so post-decision text continues cleanly after any pre-card text.
    this.turns.set(answer.id, {
      text: answer.body ?? "",
      baseText: answer.body ?? "",
      assistantFallback: "",
      sawStreamDelta: false,
      needsParagraphBreak: Boolean(answer.body?.trim()),
      tools: (answer.agentRun?.tools ?? []).map((tool, index) => ({
        id: `restored-${index}`,
        name: stripMcpLorePrefix(tool.name),
        state: tool.state,
        ...(tool.summary ? { summary: tool.summary } : {}),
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
    };
    const resumedAnswer = await this.messages.updateById(answer.id, {
      agentRun: runningRun,
    });
    await this.publish(room, resumedAnswer, "message.updated");

    await this.sessions.updateById(session.id, {
      activeAnswerId: answer.id,
      lastSpokeAt: now,
    });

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
            { sessionId: session.sessionId, jobId: liveJob.id, error },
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
      this.lastLaunchedSource.set(session.sessionId, effective.source);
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
    if (existing) {
      await this.sessions.updateById(existing.id, {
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
      await this.sessions.create({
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
  }

  /**
   * Waits for all in-flight per-session log/event handlers to settle (for specs).
   */
  public async settled(): Promise<void> {
    await Promise.all(this.locks.values());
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
      if (!session) return;
      const lockKey = ChatHostSessions.lockKeyOf(
        session.roomId,
        session.userId,
        session.agentKey,
      );
      await this.serialize(lockKey, () =>
        this.handleJobEndedUnlocked(session.id, job),
      );
    },
  });

  protected async launchJob(
    session: ChatSession,
    resolved: {
      host: { id: string };
      account?: { id: string };
      hostLogin?: boolean;
      agent: string;
      model?: string;
      source: "read" | "none";
    },
    prompt: string,
    startedBy: string,
    resume: boolean,
    agent?: ChatAgent,
  ): Promise<HostJobSummary> {
    return this.agentJobs.start({
      projectId: session.projectId,
      host: resolved.host.id,
      ...(resolved.hostLogin || !resolved.account
        ? { agent: resolved.agent }
        : { agentAccount: resolved.account.id }),
      ...(resolved.model ? { model: resolved.model } : {}),
      prompt,
      workspace: session.workspace,
      source: { mode: resolved.source },
      lane: "chat",
      session: resume
        ? { id: session.sessionId, resume: true }
        : { id: session.sessionId },
      chatRoomId: session.roomId,
      chatSessionId: session.sessionId,
      ...(agent?.id ? { chatAgentId: agent.id } : {}),
      ...(agent?.tools?.length ? { allowedTools: agent.tools } : {}),
      startedBy,
      // A member's turn, or their answer to a pending call (#Q4917).
      byHand: true,
      subjectType: "chat_session",
      subjectId: session.sessionId,
      timeoutSeconds: ChatHostSessions.SESSION_TIMEOUT_SECONDS,
    });
  }

  protected async consumeLogUnlocked(
    sessionRowId: string,
    jobId: string,
  ): Promise<void> {
    const session = await this.sessions.findOne({
      where: { id: { eq: sessionRowId } },
    });
    if (!session || session.jobId !== jobId || !session.activeAnswerId) return;

    const { stdout } = await this.hostJobs.readLog(jobId, {
      stdout: session.logOffset,
    });
    if (!stdout) return;
    const lastNewline = stdout.lastIndexOf("\n");
    if (lastNewline < 0) return;

    const complete = stdout.slice(0, lastNewline + 1);
    const rawLines = complete.slice(0, -1).split("\n");
    const lineEntries = rawLines.map((line) => ({
      line,
      bytes: Buffer.byteLength(`${line}\n`, "utf8"),
    }));
    const fullNextOffset =
      session.logOffset + Buffer.byteLength(complete, "utf8");

    const answer = await this.messages.findOne({
      where: { id: { eq: session.activeAnswerId } },
    });
    if (!answer) {
      await this.sessions.updateById(session.id, {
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
    const state = this.turnStateOf(answer);
    const parsed = this.parseTurnLines(session.agentCli, lineEntries, state);
    const nextOffset = session.logOffset + parsed.consumedBytes;
    const storedTools = this.toStoredTools(state.tools);

    if (parsed.finished) {
      this.turns.delete(answer.id);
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
        session.pendingCommandId === ChatHostSessions.AWAITING_TURN_END &&
        session.pendingMessage
      ) {
        // Turn 1 finished while an Approve/Deny decision was queued (#Q4896):
        // persist Turn 1's output, advance logOffset, and immediately dispatch
        // the queued decision note as Turn 2 on the same answer.
        const stored = await this.messages.updateById(answer.id, {
          body: state.text,
          agentRun: {
            status: "running",
            mentionerId: session.userId,
            jobId,
            ...(startedAt ? { startedAt } : {}),
            ...(storedTools.length ? { tools: storedTools } : {}),
          },
        });
        const advanced = await this.sessions.updateById(session.id, {
          logOffset: nextOffset,
          pendingCommandId: null as never,
          pendingMessage: null as never,
          lastSpokeAt: now,
          ...(parsed.telemetry?.model ? { model: parsed.telemetry.model } : {}),
        });
        await this.deliverDecisionUnlocked(
          advanced,
          stored,
          room,
          session.userId,
          session.pendingMessage,
        );
        return;
      } else if (latestAnswer.agentRun?.status === "paused") {
        const stored = await this.messages.updateById(answer.id, {
          body: state.text,
          agentRun: {
            ...latestAnswer.agentRun,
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
          body: state.text,
          agentRun: {
            ...(latestAnswer.agentRun ?? {
              status: "done",
              mentionerId: session.userId,
            }),
            status: "done",
            jobId,
            ...(startedAt ? { startedAt } : {}),
            finishedAt,
            ...(storedTools.length ? { tools: storedTools } : {}),
          },
        });
        await this.publish(room, stored, "message.updated");
      }
      // Keep `jobId` live for subsequent turns; clear active turn state.
      await this.sessions.updateById(session.id, {
        activeAnswerId: null as never,
        logOffset: nextOffset,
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

    // Turn still in flight: advance logOffset, then persist and broadcast
    // throttled live updates over `ChatLive` (#Q4894).
    await this.sessions.updateById(session.id, {
      logOffset: nextOffset,
      ...(parsed.telemetry?.model && parsed.telemetry.model !== session.model
        ? { model: parsed.telemetry.model }
        : {}),
    });
    const nowMs = this.dateTime.nowMillis();
    const shouldFlush =
      parsed.toolChanged ||
      (parsed.textChanged &&
        (state.lastTextFlushedAt === 0 ||
          nowMs - state.lastTextFlushedAt >= ChatHostSessions.FLUSH_MS));
    if (shouldFlush) {
      if (parsed.textChanged) state.lastTextFlushedAt = nowMs;
      const latestAnswer =
        (await this.messages.findOne({ where: { id: { eq: answer.id } } })) ??
        answer;
      const isPaused = latestAnswer.agentRun?.status === "paused";
      const startedAt = latestAnswer.agentRun?.startedAt ?? state.startedAt;
      const stored = await this.messages.updateById(answer.id, {
        body: state.text,
        agentRun: {
          ...(latestAnswer.agentRun ?? {
            status: "running",
            mentionerId: session.userId,
          }),
          status: isPaused ? "paused" : "running",
          mentionerId: session.userId,
          jobId,
          ...(startedAt ? { startedAt } : {}),
          ...(storedTools.length ? { tools: storedTools } : {}),
        },
      });
      await this.publish(room, stored, "message.updated");
    }
  }

  protected turnStateOf(answer: ChatMessage): TurnStreamState {
    let state = this.turns.get(answer.id);
    if (!state) {
      state = {
        text: answer.body ?? "",
        baseText: "",
        assistantFallback: "",
        sawStreamDelta: false,
        startedAt: answer.agentRun?.startedAt,
        finishedAt: answer.agentRun?.finishedAt,
        tools: (answer.agentRun?.tools ?? []).map((tool, index) => ({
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
        })),
        lastTextFlushedAt: 0,
      };
      this.turns.set(answer.id, state);
    }
    return state;
  }

  protected toStoredTools(
    tools: TurnToolStep[],
  ): NonNullable<NonNullable<ChatMessage["agentRun"]>["tools"]> {
    const mapped = tools.map((tool) => ({
      ...(tool.id ? { id: tool.id.slice(0, 64) } : {}),
      name: tool.name,
      state: tool.state,
      ...(tool.summary ? { summary: tool.summary.slice(0, 500) } : {}),
      ...(tool.kind ? { kind: tool.kind } : {}),
      ...(tool.target ? { target: tool.target.slice(0, 200) } : {}),
      ...(tool.startedAt ? { startedAt: tool.startedAt } : {}),
      ...(tool.durationMs !== undefined ? { durationMs: tool.durationMs } : {}),
      ...(tool.preview !== undefined
        ? { preview: tool.preview.slice(0, 1000) }
        : {}),
      ...(tool.previewTruncated ? { previewTruncated: true } : {}),
    }));
    return applyTracePreviewBudget(mapped);
  }

  /**
   * Incrementally parses newly arrived stdout JSONL lines for Claude Code
   * (`stream-json` with `--include-partial-messages`) or Copilot CLI (`acp`),
   * updating `state` in place with text deltas and tool trace steps while
   * ignoring replayed/meta/synthetic user lines (#Q4894).
   */
  protected parseTurnLines(
    agentCli: string,
    lines: Array<{ line: string; bytes: number }>,
    state: TurnStreamState,
  ): {
    consumedBytes: number;
    textChanged: boolean;
    toolChanged: boolean;
    finished: boolean;
    failed?: boolean;
    error?: string;
    telemetry?: {
      model?: string;
      contextTokens?: number;
      contextWindow?: number;
    };
  } {
    let consumedBytes = 0;
    let textChanged = false;
    let toolChanged = false;
    let finished = false;
    let failed = false;
    let error: string | undefined;

    state.startedAt ??= this.dateTime.nowISOString();
    const format: "claude" | "acp" = agentCli === "claude" ? "claude" : "acp";

    const appendText = (chunk: string) => {
      if (!chunk) return;
      if (state.needsParagraphBreak) {
        state.text = `${state.text.trimEnd()}\n\n${chunk}`;
        state.needsParagraphBreak = false;
      } else {
        state.text += chunk;
      }
      textChanged = true;
    };

    const finishStepTiming = (step: TurnToolStep) => {
      if (step.durationMs === undefined && step.startedAtMs !== undefined) {
        step.durationMs = Math.max(
          0,
          this.dateTime.nowMillis() - step.startedAtMs,
        );
      }
    };

    const upsertTool = (
      id: string,
      rawName: string,
      nextState: "running" | "done" | "failed",
      input?: Record<string, unknown>,
      resultContent?: unknown,
      extra?: { acpKind?: string; title?: string },
    ) => {
      const cleanName = stripMcpLorePrefix(rawName);
      const contentText =
        resultContent !== undefined
          ? traceContentText(resultContent)
          : undefined;
      const existing = id ? state.tools.find((it) => it.id === id) : undefined;
      if (existing) {
        if (cleanName) existing.name = cleanName;
        if (rawName && !existing.rawName) existing.rawName = rawName;
        if (extra?.acpKind) existing.acpKind = extra.acpKind;
        if (extra?.title) existing.title = extra.title;
        existing.state = nextState;
        if (input) existing.input = input;
        if (nextState !== "running") finishStepTiming(existing);
        const normalized = normalizeTraceStep({
          format,
          name: existing.rawName ?? existing.name,
          acpKind: existing.acpKind,
          title: existing.title,
          input: existing.input,
          result: resultContent,
        });
        existing.kind = normalized.kind;
        if (normalized.target) existing.target = normalized.target;
        if (normalized.preview !== undefined) {
          existing.preview = normalized.preview;
          if (normalized.previewTruncated) {
            existing.previewTruncated = true;
          } else {
            delete existing.previewTruncated;
          }
        }
        const summary = summarizeChatToolCall({
          name: existing.name,
          input: existing.input,
          content: contentText,
        });
        if (summary) existing.summary = summary;
      } else {
        if (state.text.trim().length > 0) {
          state.needsParagraphBreak = true;
        }
        const startedAtMs = this.dateTime.nowMillis();
        const startedAt = this.dateTime.nowISOString();
        const normalized = normalizeTraceStep({
          format,
          name: rawName || cleanName,
          acpKind: extra?.acpKind,
          title: extra?.title,
          input,
          result: resultContent,
        });
        const summary = summarizeChatToolCall({
          name: cleanName,
          input,
          content: contentText,
        });
        const step: TurnToolStep = {
          id: id || `tool-${state.tools.length}`,
          name: cleanName,
          rawName: rawName || cleanName,
          ...(extra?.acpKind ? { acpKind: extra.acpKind } : {}),
          ...(extra?.title ? { title: extra.title } : {}),
          state: nextState,
          kind: normalized.kind,
          ...(normalized.target ? { target: normalized.target } : {}),
          startedAt,
          startedAtMs,
          ...(nextState !== "running" ? { durationMs: 0 } : {}),
          ...(normalized.preview !== undefined
            ? { preview: normalized.preview }
            : {}),
          ...(normalized.previewTruncated ? { previewTruncated: true } : {}),
          ...(input ? { input } : {}),
          ...(summary ? { summary } : {}),
        };
        state.tools.push(step);
      }
      toolChanged = true;
    };

    for (const entry of lines) {
      consumedBytes += entry.bytes;
      const raw = entry.line;
      if (raw.trim().length === 0) continue;
      let event: unknown;
      try {
        event = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!event || typeof event !== "object" || Array.isArray(event)) continue;
      const rec = event as Record<string, unknown>;

      if (agentCli === "claude") {
        // Never draw meta/synthetic bookkeeping events as agent output (#Q4894).
        if (rec.isMeta === true || rec.isSynthetic === true) continue;

        if (rec.type === "system" && rec.subtype === "init") {
          if (typeof rec.model === "string" && rec.model) {
            state.model = rec.model;
          }
          continue;
        }

        if (rec.type === "stream_event") {
          const inner = rec.event as Record<string, unknown> | undefined;
          if (inner?.type === "content_block_delta") {
            const delta = inner.delta as Record<string, unknown> | undefined;
            if (
              delta?.type === "text_delta" &&
              typeof delta.text === "string" &&
              delta.text.length > 0
            ) {
              state.sawStreamDelta = true;
              appendText(delta.text);
            }
          } else if (inner?.type === "content_block_start") {
            const block = inner.content_block as
              | Record<string, unknown>
              | undefined;
            if (
              block?.type === "tool_use" &&
              typeof block.name === "string" &&
              block.name
            ) {
              upsertTool(
                typeof block.id === "string" ? block.id : "",
                block.name,
                "running",
              );
            }
          }
          continue;
        }

        if (rec.type === "assistant") {
          const message = rec.message as Record<string, unknown> | undefined;
          const content = message?.content;
          if (Array.isArray(content)) {
            for (const item of content) {
              if (!item || typeof item !== "object") continue;
              const block = item as Record<string, unknown>;
              if (block.type === "text" && typeof block.text === "string") {
                state.assistantFallback += block.text;
                if (!state.sawStreamDelta && block.text.length > 0) {
                  appendText(block.text);
                }
              } else if (
                block.type === "tool_use" &&
                typeof block.name === "string" &&
                block.name
              ) {
                const input =
                  block.input &&
                  typeof block.input === "object" &&
                  !Array.isArray(block.input)
                    ? (block.input as Record<string, unknown>)
                    : undefined;
                upsertTool(
                  typeof block.id === "string" ? block.id : "",
                  block.name,
                  "running",
                  input,
                );
              }
            }
          }
          continue;
        }

        if (rec.type === "user") {
          // Replayed user messages (`--replay-user-messages`) are plain text
          // or text-only blocks and are never drawn as agent output (#Q4894).
          // Only `tool_result` blocks advance tool trace steps.
          const message = rec.message as Record<string, unknown> | undefined;
          const content = message?.content;
          if (Array.isArray(content)) {
            for (const item of content) {
              if (!item || typeof item !== "object") continue;
              const block = item as Record<string, unknown>;
              if (block.type !== "tool_result") continue;
              const id =
                typeof block.tool_use_id === "string" ? block.tool_use_id : "";
              const target =
                (id ? state.tools.find((it) => it.id === id) : undefined) ??
                state.tools.toReversed().find((it) => it.state === "running");
              if (!target) continue;
              const isErr = block.is_error === true;
              target.state = isErr ? "failed" : "done";
              finishStepTiming(target);
              const normalized = normalizeTraceStep({
                format: "claude",
                name: target.rawName ?? target.name,
                input: target.input,
                result: block.content,
              });
              target.kind = normalized.kind;
              if (normalized.target) target.target = normalized.target;
              if (normalized.preview !== undefined) {
                target.preview = normalized.preview;
                if (normalized.previewTruncated) {
                  target.previewTruncated = true;
                } else {
                  delete target.previewTruncated;
                }
              }
              if (!isErr) {
                const contentText = traceContentText(block.content);
                const summary = summarizeChatToolCall({
                  name: target.name,
                  input: target.input,
                  content: contentText,
                });
                if (summary) target.summary = summary;
              }
              toolChanged = true;
            }
          }
          continue;
        }

        if (rec.type === "result") {
          finished = true;
          state.finishedAt = this.dateTime.nowISOString();
          const usage = rec.usage as Record<string, unknown> | undefined;
          if (usage && typeof usage.input_tokens === "number") {
            const cacheCreate =
              typeof usage.cache_creation_input_tokens === "number"
                ? usage.cache_creation_input_tokens
                : 0;
            const cacheRead =
              typeof usage.cache_read_input_tokens === "number"
                ? usage.cache_read_input_tokens
                : 0;
            state.contextTokens = usage.input_tokens + cacheCreate + cacheRead;
          }
          const modelUsage = rec.modelUsage as
            | Record<string, Record<string, unknown>>
            | undefined;
          if (modelUsage && typeof modelUsage === "object") {
            const entry =
              (state.model ? modelUsage[state.model] : undefined) ??
              Object.values(modelUsage).find(
                (v) => v && typeof v.contextWindow === "number",
              );
            if (entry && typeof entry.contextWindow === "number") {
              state.contextWindow = entry.contextWindow;
            }
          }
          if (rec.is_error === true) {
            failed = true;
            error =
              typeof rec.result === "string" && rec.result.trim()
                ? rec.result.trim()
                : Array.isArray(rec.errors) && rec.errors.length
                  ? rec.errors.map(String).join("; ")
                  : "the agent returned an error";
          } else if (typeof rec.result === "string" && rec.result.length > 0) {
            // Reconcile final stored text with Claude's turn result (#Q4894),
            // keeping any pre-card text from before a confirmation decision.
            state.text = state.baseText.trim()
              ? `${state.baseText.trimEnd()}\n\n${rec.result}`
              : rec.result;
          } else {
            state.text = state.text || state.assistantFallback;
          }
          for (const tool of state.tools) {
            if (tool.state === "running") {
              tool.state = failed ? "failed" : "done";
              finishStepTiming(tool);
            }
          }
          break;
        }
      } else {
        // ACP (Copilot CLI, Antigravity CLI): ignore echoed `session/prompt` and user chunks.
        if (rec.method === "session/prompt") continue;
        if (rec.method === "session/set_model") {
          const params = rec.params as Record<string, unknown> | undefined;
          if (typeof params?.modelId === "string" && params.modelId) {
            state.model = params.modelId;
          }
          continue;
        }
        if (rec.method === "session/update") {
          const params = rec.params as Record<string, unknown> | undefined;
          const update = params?.update as Record<string, unknown> | undefined;
          const kind =
            typeof update?.sessionUpdate === "string"
              ? update.sessionUpdate
              : "";
          if (kind === "user_message_chunk") continue;
          if (kind === "agent_message_chunk") {
            const content = update?.content as
              | Record<string, unknown>
              | undefined;
            if (
              content?.type === "text" &&
              typeof content.text === "string" &&
              content.text.length > 0 &&
              // A notice of the CLI's own (Copilot's Connectors warning) is
              // not the agent's reply: the job log keeps it.
              !AgentTranscript.acpNotice(update)
            ) {
              appendText(content.text);
            }
          } else if (kind === "tool_call" || kind === "tool_call_update") {
            const id =
              typeof update?.toolCallId === "string" ? update.toolCallId : "";
            const existing = id
              ? state.tools.find((it) => it.id === id)
              : undefined;
            const rawName =
              typeof update?.toolName === "string" && update.toolName
                ? update.toolName
                : typeof update?.name === "string" && update.name
                  ? update.name
                  : typeof update?.title === "string" && update.title
                    ? update.title
                    : (existing?.rawName ?? existing?.name ?? "tool");
            const acpKind =
              typeof update?.kind === "string" ? update.kind : undefined;
            const title =
              typeof update?.title === "string" ? update.title : undefined;
            const nextState: "running" | "done" | "failed" =
              update?.status === "completed"
                ? "done"
                : update?.status === "failed"
                  ? "failed"
                  : "running";
            const input =
              update?.rawInput &&
              typeof update.rawInput === "object" &&
              !Array.isArray(update.rawInput)
                ? (update.rawInput as Record<string, unknown>)
                : undefined;
            const output = this.extractAcpToolText(update);
            upsertTool(id, rawName, nextState, input, output, {
              acpKind,
              title,
            });
          }
          continue;
        }
        const result = rec.result as Record<string, unknown> | undefined;
        const models = result?.models as Record<string, unknown> | undefined;
        if (
          typeof models?.currentModelId === "string" &&
          models.currentModelId &&
          !state.model
        ) {
          state.model = models.currentModelId;
        }
        if (result && typeof result.stopReason === "string") {
          finished = true;
          state.finishedAt = this.dateTime.nowISOString();
          const usage = AgentTranscript.acpUsage(result.usage);
          if (usage.inputTokens !== undefined) {
            state.contextTokens = usage.inputTokens;
          }
          const rawUsage = result.usage as Record<string, unknown> | undefined;
          if (typeof rawUsage?.contextWindow === "number") {
            state.contextWindow = rawUsage.contextWindow;
          }
          if (result.stopReason === "refusal") {
            failed = true;
            error = "The model refused the prompt";
          }
          for (const tool of state.tools) {
            if (tool.state === "running") {
              tool.state = failed ? "failed" : "done";
              finishStepTiming(tool);
            }
          }
          break;
        }
        const rpcError = rec.error as Record<string, unknown> | undefined;
        const rpcMessage =
          typeof rpcError?.message === "string" ? rpcError.message : "";
        if (rpcError && !rpcMessage.startsWith("bay answers no ")) {
          finished = true;
          state.finishedAt = this.dateTime.nowISOString();
          failed = true;
          error = rpcMessage || "error";
          for (const tool of state.tools) {
            if (tool.state === "running") {
              tool.state = "failed";
              finishStepTiming(tool);
            }
          }
          break;
        }
      }
    }

    const telemetry =
      state.model !== undefined ||
      state.contextTokens !== undefined ||
      state.contextWindow !== undefined
        ? {
            ...(state.model !== undefined ? { model: state.model } : {}),
            ...(state.contextTokens !== undefined
              ? { contextTokens: state.contextTokens }
              : {}),
            ...(state.contextWindow !== undefined
              ? { contextWindow: state.contextWindow }
              : {}),
          }
        : undefined;

    return {
      consumedBytes,
      textChanged,
      toolChanged,
      finished,
      ...(failed ? { failed: true } : {}),
      ...(error ? { error } : {}),
      ...(telemetry ? { telemetry } : {}),
    };
  }

  protected extractBlockText(content: unknown): string {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((item) => {
          if (!item || typeof item !== "object") return "";
          const rec = item as Record<string, unknown>;
          return typeof rec.text === "string" ? rec.text : "";
        })
        .filter(Boolean)
        .join("\n");
    }
    return "";
  }

  protected extractAcpToolText(
    update: Record<string, unknown> | undefined,
  ): string | undefined {
    if (!update) return undefined;
    if (typeof update.rawOutput === "string") return update.rawOutput;
    if (update.rawOutput && typeof update.rawOutput === "object") {
      return JSON.stringify(update.rawOutput);
    }
    if (Array.isArray(update.content)) {
      const parts = update.content
        .map((item) => {
          if (!item || typeof item !== "object") return "";
          const rec = item as Record<string, unknown>;
          if (typeof rec.text === "string") return rec.text;
          const inner = rec.content as Record<string, unknown> | undefined;
          return typeof inner?.text === "string" ? inner.text : "";
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join("\n");
    }
    return undefined;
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

    const prompt = session.pendingMessage;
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
      this.lastLaunchedSource.set(nextSession.sessionId, effective.source);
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

    await this.sessions.updateById(session.id, {
      jobId: null as never,
      activeAnswerId: null as never,
      logOffset: 0,
      pendingCommandId: null as never,
      pendingMessage: null as never,
      ...(job.commit && session.commit !== job.commit
        ? { commit: job.commit }
        : {}),
    });
  }

  /**
   * Resolves effective model and narrow-only source for a job launch, falling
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
  ): { model?: string; source: "read" | "none" } {
    const hostModels = resolved.host.hostAgentModels?.[resolved.agent];
    const override = session.modelOverride?.trim();
    const model =
      override && modelBelongsTo(resolved.agent, override, hostModels)
        ? override
        : resolved.model;
    const source: "read" | "none" =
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
        await this.hostJobs.cancel(jobId, userId).catch(() => undefined);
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
      sourceOverride?: "read" | "none" | null;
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
          await this.hostJobs.cancel(prevJobId, user.id).catch(() => undefined);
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
          await this.hostJobs.cancel(jobId, userId).catch(() => undefined);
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
        const tools = state
          ? this.toStoredTools(state.tools)
          : answer.agentRun?.tools;
        const body = (state?.text ?? answer.body ?? "").trim();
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
  ): Promise<ChatMessage> {
    const state = this.turns.get(answer.id);
    this.turns.delete(answer.id);
    const resolvedTools =
      tools ??
      (state ? this.toStoredTools(state.tools) : answer.agentRun?.tools);
    const line = `${agentName} could not finish: ${reason}`;
    const existing = state?.text ?? answer.body ?? "";
    const body = existing.trim()
      ? `${existing.trimEnd()}\n\n_${line}_`
      : `_${line}_`;
    const stored = await this.messages.updateById(answer.id, {
      body,
      agentRun: {
        ...(answer.agentRun ?? { status: "failed", mentionerId }),
        status: "failed",
        mentionerId,
        ...(jobId ? { jobId } : {}),
        ...((answer.agentRun?.startedAt ?? state?.startedAt)
          ? { startedAt: answer.agentRun?.startedAt ?? state?.startedAt }
          : {}),
        finishedAt: this.dateTime.nowISOString(),
        ...(resolvedTools?.length ? { tools: resolvedTools } : {}),
      },
    });
    await this.publish(room, stored, "message.updated");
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

  protected async agentRowOf(
    session: ChatSession,
  ): Promise<ChatAgent | undefined> {
    if (session.agentKey === "lore") return undefined;
    return this.agents.findOne({
      where: { id: { eq: session.agentKey } },
    });
  }

  protected async agentNameOf(session: ChatSession): Promise<string> {
    const agent = await this.agentRowOf(session);
    return agent?.name ?? "Lore";
  }

  protected async serialize<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(() => fn());
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(key, settled);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === settled) {
        this.locks.delete(key);
      }
    }
  }

  protected async publish(
    room: ChatRoom,
    message: ChatMessage,
    type: "message.created" | "message.updated",
  ): Promise<void> {
    const [resource] = await this.alepha
      .inject(ChatMessageService)
      .decorate([message]);
    await this.live.send(await this.audience.of(room), {
      type,
      projectId: room.projectId,
      roomId: room.id,
      message: resource!,
    });
  }
}
