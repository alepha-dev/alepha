import { randomUUID } from "node:crypto";

import {
  AgentJobs,
  HostJobs,
  type HostJobSummary,
  type HostJobVisibilityRef,
} from "@lore/core/api";
import { stripMcpLorePrefix, summarizeChatToolCall } from "@lore/core/schemas";
import { $hook, $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";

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

interface TurnToolStep {
  id: string;
  name: string;
  state: "running" | "done" | "failed";
  input?: Record<string, unknown>;
  summary?: string;
}

interface TurnStreamState {
  text: string;
  assistantFallback: string;
  sawStreamDelta: boolean;
  needsParagraphBreak?: boolean;
  tools: TurnToolStep[];
  lastTextFlushedAt: number;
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
 *   their logs are hidden from unauthorized `host:read` viewers.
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

  protected readonly alepha = $inject(Alepha);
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

  constructor() {
    this.hostJobs.registerVisibilityGuard({
      canRead: (job, userId) => this.canReadChatJob(job, userId),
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
   * Privacy guard for `chat`-lane host jobs (#Q4893): only the starter or
   * members currently allowed to read the session's room may view the job or
   * its logs. Fails closed if the session or room cannot be found.
   */
  public async canReadChatJob(
    job: HostJobVisibilityRef,
    userId: string,
  ): Promise<boolean> {
    if (job.kind !== "agent" || job.input.lane !== "chat") return true;
    if (job.startedBy && job.startedBy === userId) return true;
    let session = await this.sessions.findOne({
      where: { jobId: { eq: job.id } },
    });
    if (!session && job.subjectType === "chat_session" && job.subjectId) {
      session = await this.sessions.findOne({
        where: { sessionId: { eq: job.subjectId } },
      });
    }
    if (!session) return false;
    const room = await this.rooms.findOne({
      where: { id: { eq: session.roomId }, projectId: { eq: job.projectId } },
    });
    if (!room) return false;
    const allowed = await this.audience.of(room);
    return allowed.includes(userId);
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
    options?: { pageContext?: ChatPageContext },
  ): Promise<ChatHostStartResult> {
    const resolved = await this.engine.of(room.projectId, target.agent);
    if (!resolved.ok) {
      return { handled: false, refusal: resolved };
    }

    const agentKey = ChatHostSessions.agentKeyOf(target);
    const agentHandle = target.agent?.handle ?? target.handle;
    const agentId = target.agent?.id;
    const agentName = target.agent?.name ?? "Lore";

    let existing = await this.sessions.findOne({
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

    // Create the running answer message immediately so the room sees it.
    const answer = await this.messages.create({
      roomId: room.id,
      agent: agentHandle,
      ...(agentId ? { agentId } : {}),
      body: "",
      references: [],
      agentRun: { status: "running", mentionerId: user.id },
    });
    await this.publish(room, answer, "message.created");

    const now = this.dateTime.nowISOString();
    let session: ChatSession;
    const needsReset =
      !existing ||
      existing.hostId !== resolved.host.id ||
      existing.agentCli !== resolved.agent;
    const prevLastMessageId = needsReset ? undefined : existing?.lastMessageId;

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
      });
    } else {
      session = await this.sessions.updateById(existing.id, {
        activeAnswerId: answer.id,
        lastMessageId: trigger.id,
        lastSpokeAt: now,
      });
    }

    const turnPrompt = await this.preamble.buildTurn({
      room,
      trigger,
      user,
      agent: target.agent,
      source: resolved.source,
      firstTurn: !session.started,
      prevLastMessageId,
      pageContext: options?.pageContext,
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
        resolved,
        turnPrompt,
        user.id,
        session.started,
        target.agent,
      );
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
        error instanceof Error ? error.message : "the session could not start";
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
    await this.serialize(sessionRow.id, async () => {
      const session = await this.sessions.findOne({
        where: { id: { eq: sessionRow.id } },
      });
      if (!session) return;

      const agentRow = await this.agentRowOf(session);
      const agentName = agentRow?.name ?? "Lore";
      const now = this.dateTime.nowISOString();

      // Prepare streaming buffer so post-decision text continues cleanly after any pre-card text.
      this.turns.set(answer.id, {
        text: answer.body ?? "",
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
              user.id,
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
          user.id,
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
        const job = await this.launchJob(
          session,
          resolved,
          note,
          user.id,
          session.started,
          agentRow,
        );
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
          user.id,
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
    });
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
      const session = await this.sessions.findOne({
        where: { jobId: { eq: jobId } },
      });
      if (!session || !session.activeAnswerId) return;
      await this.serialize(session.id, () =>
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
    on: "host:command:progressed",
    handler: async ({ command }) => {
      if (command.kind !== "job-message" || command.status !== "failed") return;
      const session = await this.sessions.findOne({
        where: { pendingCommandId: { eq: command.id } },
      });
      if (!session) return;
      await this.serialize(session.id, () =>
        this.retryPendingUnlocked(session.id, command.id),
      );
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
      const session = await this.sessions.findOne({
        where: { jobId: { eq: job.id } },
      });
      if (!session) return;
      await this.serialize(session.id, () =>
        this.handleJobEndedUnlocked(session.id, job),
      );
    },
  });

  protected async launchJob(
    session: ChatSession,
    resolved: {
      host: { id: string };
      account: { id: string };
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
      agentAccount: resolved.account.id,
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
    const nextOffset = session.logOffset + Buffer.byteLength(complete, "utf8");
    const lines = complete.split("\n").filter((line) => line.trim().length > 0);

    const answer = await this.messages.findOne({
      where: { id: { eq: session.activeAnswerId } },
    });
    if (!answer) {
      await this.sessions.updateById(session.id, {
        logOffset: nextOffset,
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
    const parsed = this.parseTurnLines(session.agentCli, lines, state);
    const storedTools = this.toStoredTools(state.tools);

    if (parsed.finished) {
      this.turns.delete(answer.id);
      const now = this.dateTime.nowISOString();
      // Re-read the answer fresh so a confirmation card paused by MCP during
      // this turn is preserved instead of overwritten with `done` (#Q4896).
      const latestAnswer =
        (await this.messages.findOne({ where: { id: { eq: answer.id } } })) ??
        answer;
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
      } else if (latestAnswer.agentRun?.status === "paused") {
        const stored = await this.messages.updateById(answer.id, {
          body: state.text,
          agentRun: {
            ...latestAnswer.agentRun,
            jobId,
            ...(storedTools.length ? { tools: storedTools } : {}),
          },
        });
        await this.publish(room, stored, "message.updated");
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
      });
      return;
    }

    // Turn still in flight: advance logOffset, then persist and broadcast
    // throttled live updates over `ChatLive` (#Q4894).
    await this.sessions.updateById(session.id, {
      logOffset: nextOffset,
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
        assistantFallback: "",
        sawStreamDelta: false,
        tools: (answer.agentRun?.tools ?? []).map((tool, index) => ({
          id: `restored-${index}`,
          name: stripMcpLorePrefix(tool.name),
          state: tool.state,
          ...(tool.summary ? { summary: tool.summary } : {}),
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
    return tools.map((tool) => ({
      name: tool.name,
      state: tool.state,
      ...(tool.summary ? { summary: tool.summary.slice(0, 500) } : {}),
    }));
  }

  /**
   * Incrementally parses newly arrived stdout JSONL lines for Claude Code
   * (`stream-json` with `--include-partial-messages`) or Copilot CLI (`acp`),
   * updating `state` in place with text deltas and tool trace steps while
   * ignoring replayed/meta/synthetic user lines (#Q4894).
   */
  protected parseTurnLines(
    agentCli: string,
    lines: string[],
    state: TurnStreamState,
  ): {
    textChanged: boolean;
    toolChanged: boolean;
    finished: boolean;
    failed?: boolean;
    error?: string;
  } {
    let textChanged = false;
    let toolChanged = false;
    let finished = false;
    let failed = false;
    let error: string | undefined;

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

    const upsertTool = (
      id: string,
      name: string,
      nextState: "running" | "done" | "failed",
      input?: Record<string, unknown>,
      content?: string,
    ) => {
      const cleanName = stripMcpLorePrefix(name);
      const existing = id ? state.tools.find((it) => it.id === id) : undefined;
      if (existing) {
        existing.name = cleanName || existing.name;
        existing.state = nextState;
        if (input) existing.input = input;
        const summary = summarizeChatToolCall({
          name: existing.name,
          input: existing.input,
          content,
        });
        if (summary) existing.summary = summary;
      } else {
        const summary = summarizeChatToolCall({
          name: cleanName,
          input,
          content,
        });
        state.tools.push({
          id: id || `tool-${state.tools.length}`,
          name: cleanName,
          state: nextState,
          ...(input ? { input } : {}),
          ...(summary ? { summary } : {}),
        });
      }
      toolChanged = true;
    };

    for (const raw of lines) {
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
              if (!isErr) {
                const contentText = this.extractBlockText(block.content);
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
          if (rec.is_error === true) {
            failed = true;
            error =
              typeof rec.result === "string" && rec.result.trim()
                ? rec.result.trim()
                : Array.isArray(rec.errors) && rec.errors.length
                  ? rec.errors.map(String).join("; ")
                  : "the agent returned an error";
          } else if (typeof rec.result === "string" && rec.result.length > 0) {
            if (state.needsParagraphBreak) {
              appendText(rec.result);
            } else if (!state.sawStreamDelta) {
              state.text = rec.result;
            }
          } else {
            state.text = state.text || state.assistantFallback;
          }
          for (const tool of state.tools) {
            if (tool.state === "running") {
              tool.state = failed ? "failed" : "done";
            }
          }
          break;
        }
      } else {
        // ACP (Copilot CLI): ignore echoed `session/prompt` and user chunks.
        if (rec.method === "session/prompt") continue;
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
              content.text.length > 0
            ) {
              appendText(content.text);
            }
          } else if (kind === "tool_call" || kind === "tool_call_update") {
            const id =
              typeof update?.toolCallId === "string" ? update.toolCallId : "";
            const rawName =
              typeof update?.toolName === "string" && update.toolName
                ? update.toolName
                : typeof update?.title === "string" && update.title
                  ? update.title
                  : (state.tools.find((it) => it.id === id)?.name ?? "tool");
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
            upsertTool(id, rawName, nextState, input, output);
          }
          continue;
        }
        const result = rec.result as Record<string, unknown> | undefined;
        if (result && typeof result.stopReason === "string") {
          finished = true;
          if (result.stopReason === "refusal") {
            failed = true;
            error = "The model refused the prompt";
          }
          for (const tool of state.tools) {
            if (tool.state === "running") {
              tool.state = failed ? "failed" : "done";
            }
          }
          break;
        }
        const rpcError = rec.error as Record<string, unknown> | undefined;
        const rpcMessage =
          typeof rpcError?.message === "string" ? rpcError.message : "";
        if (rpcError && !rpcMessage.startsWith("bay answers no ")) {
          finished = true;
          failed = true;
          error = rpcMessage || "error";
          for (const tool of state.tools) {
            if (tool.state === "running") tool.state = "failed";
          }
          break;
        }
      }
    }

    return {
      textChanged,
      toolChanged,
      finished,
      ...(failed ? { failed: true } : {}),
      ...(error ? { error } : {}),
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
      });
      resume = false;
    }

    try {
      const job = await this.launchJob(
        nextSession,
        resolved,
        prompt,
        session.userId,
        resume,
        agentRow,
      );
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
      await this.serialize(session.id, async () => {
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

  protected async serialize(
    sessionId: string,
    fn: () => Promise<void>,
  ): Promise<void> {
    const prev = this.locks.get(sessionId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.locks.set(sessionId, next);
    try {
      await next;
    } finally {
      if (this.locks.get(sessionId) === next) {
        this.locks.delete(sessionId);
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
