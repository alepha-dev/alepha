import { randomUUID } from "node:crypto";

import {
  AgentJobs,
  HostJobs,
  type HostJobSummary,
  type HostJobVisibilityRef,
} from "@lore/core/api";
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
  | { handled: true; sessionId?: string; jobId?: string }
  | { handled: false; refusal: ChatAgentEngineRefusal };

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
  protected readonly live = $inject(ChatLive);
  protected readonly dateTime = $inject(DateTimeProvider);

  /**
   * Per-session serialization chains so concurrent log frames, job-end events
   * and command-progress acks never race on `logOffset` or `activeAnswerId`.
   */
  protected readonly locks = new Map<string, Promise<void>>();

  /**
   * Un-trimmed accumulated text per in-flight `answer.id`, so trailing spaces
   * or newlines between streaming chunks are never stripped by `z.text()` trim.
   */
  protected readonly turnText = new Map<string, string>();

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

    const turnPrompt = this.buildTurnPrompt(
      room,
      trigger,
      target,
      !session.started,
    );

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
      };
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : "the session could not start";
      await this.failAnswer(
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
      return { handled: true, sessionId: session.sessionId };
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
      startedBy,
      subjectType: "chat_session",
      subjectId: session.sessionId,
      timeoutSeconds: ChatHostSessions.SESSION_TIMEOUT_SECONDS,
    });
  }

  /**
   * Builds the prompt sent for one turn. Enriched with the full Lore chat
   * preamble, persona, memory and quoted room delta in #Q4895.
   */
  protected buildTurnPrompt(
    _room: ChatRoom,
    trigger: ChatMessage,
    target: ChatHostTarget,
    firstTurn: boolean,
  ): string {
    if (firstTurn && target.agent?.prePrompt?.trim()) {
      return `${target.agent.prePrompt.trim()}\n\n${trigger.body}`;
    }
    return trigger.body;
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
    const priorText = this.turnText.get(answer.id) ?? answer.body ?? "";
    const parsed = this.parseTurnLines(session.agentCli, lines, priorText);

    if (parsed.finished) {
      this.turnText.delete(answer.id);
      const now = this.dateTime.nowISOString();
      if (parsed.failed) {
        await this.failAnswer(
          room,
          answer,
          agentName,
          session.userId,
          parsed.error ?? "the turn failed",
          jobId,
        );
      } else {
        const finalBody = parsed.text;
        const stored = await this.messages.updateById(answer.id, {
          body: finalBody,
          agentRun: {
            ...(answer.agentRun ?? {
              status: "done",
              mentionerId: session.userId,
            }),
            status: "done",
            jobId,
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

    // Turn still in flight: advance logOffset and preserve un-trimmed text.
    this.turnText.set(answer.id, parsed.text);
    await this.sessions.updateById(session.id, {
      logOffset: nextOffset,
    });
    if (parsed.text.trim() !== (answer.body ?? "").trim()) {
      await this.messages.updateById(answer.id, {
        body: parsed.text,
      });
    }
  }

  /**
   * Extracts turn text and completion state from newly arrived stdout JSONL
   * lines for Claude Code (`stream-json`) or Copilot CLI (`acp`).
   */
  protected parseTurnLines(
    agentCli: string,
    lines: string[],
    priorText: string,
  ): {
    text: string;
    finished: boolean;
    failed?: boolean;
    error?: string;
  } {
    let text = priorText;
    let assistantText = "";
    let finished = false;
    let failed = false;
    let error: string | undefined;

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
        if (rec.type === "stream_event") {
          const inner = rec.event as Record<string, unknown> | undefined;
          const delta = inner?.delta as Record<string, unknown> | undefined;
          if (
            inner?.type === "content_block_delta" &&
            delta?.type === "text_delta" &&
            typeof delta.text === "string"
          ) {
            text += delta.text;
          }
          continue;
        }
        if (rec.type === "assistant") {
          const message = rec.message as Record<string, unknown> | undefined;
          const content = message?.content;
          if (Array.isArray(content)) {
            for (const block of content) {
              if (
                block &&
                typeof block === "object" &&
                (block as { type?: unknown }).type === "text" &&
                typeof (block as { text?: unknown }).text === "string"
              ) {
                assistantText += (block as { text: string }).text;
              }
            }
          }
          continue;
        }
        if (rec.type === "result") {
          finished = true;
          if (rec.is_error === true) {
            failed = true;
            const errResult =
              typeof rec.result === "string" && rec.result.trim()
                ? rec.result.trim()
                : Array.isArray(rec.errors) && rec.errors.length
                  ? rec.errors.map(String).join("; ")
                  : "the agent returned an error";
            error = errResult;
          } else {
            const resultText =
              typeof rec.result === "string" && rec.result.length > 0
                ? rec.result
                : assistantText || text;
            text = resultText;
          }
          break;
        }
      } else {
        // ACP (Copilot CLI): agent_message_chunk deltas + session/prompt stopReason.
        if (rec.method === "session/update") {
          const params = rec.params as Record<string, unknown> | undefined;
          const update = params?.update as Record<string, unknown> | undefined;
          if (update?.sessionUpdate === "agent_message_chunk") {
            const content = update.content as
              | Record<string, unknown>
              | undefined;
            if (content?.type === "text" && typeof content.text === "string") {
              text += content.text;
            }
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
          break;
        }
        const rpcError = rec.error as Record<string, unknown> | undefined;
        const rpcMessage =
          typeof rpcError?.message === "string" ? rpcError.message : "";
        if (rpcError && !rpcMessage.startsWith("bay answers no ")) {
          finished = true;
          failed = true;
          error = rpcMessage || "error";
          break;
        }
      }
    }

    if (!finished && agentCli === "claude" && assistantText && !text) {
      text = assistantText;
    }

    return {
      text,
      finished,
      ...(failed ? { failed: true } : {}),
      ...(error ? { error } : {}),
    };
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
          answer.agentRun?.status === "paused")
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

  protected async failAnswer(
    room: ChatRoom,
    answer: ChatMessage,
    agentName: string,
    mentionerId: string,
    reason: string,
    jobId: string | undefined,
  ): Promise<void> {
    this.turnText.delete(answer.id);
    const line = `${agentName} could not finish: ${reason}`;
    const existing = answer.body ?? "";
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
      },
    });
    await this.publish(room, stored, "message.updated");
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
