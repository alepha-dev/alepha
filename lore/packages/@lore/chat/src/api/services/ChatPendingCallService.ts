import {
  type ChatToolApprovalGate,
  type ChatToolApprovalGrant,
  JobKeyService,
  LorePermissions,
  ProjectRoster,
  ProjectSecurityService,
  auditActor,
  auditScope,
} from "@lore/core/api";
import type { JobKey } from "@lore/core/schemas";
import { $inject, Alepha } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import { $repository } from "alepha/orm";
import { SecurityProvider, type UserAccountToken } from "alepha/security";
import { ConflictError, ForbiddenError, NotFoundError } from "alepha/server";

import { type ChatMessage, chatMessages } from "../entities/chatMessages.ts";
import { chatPendingCalls } from "../entities/chatPendingCalls.ts";
import { type ChatRoom, chatRooms } from "../entities/chatRooms.ts";
import { chatSessions } from "../entities/chatSessions.ts";
import { ChatAudience } from "./ChatAudience.ts";
import { ChatAudits } from "./ChatAudits.ts";
import { ChatCredentials } from "./ChatCredentials.ts";
import { ChatHostSessions } from "./ChatHostSessions.ts";
import { ChatLive } from "./ChatLive.ts";
import { ChatMessageService } from "./ChatMessageService.ts";
import { ChatRoomService } from "./ChatRoomService.ts";
import { ChatWriteRights } from "./ChatWriteRights.ts";

/**
 * Holds risky MCP writes from chat job keys in `chat_pending_calls` until the
 * member who started the turn approves or denies them on a confirmation card
 * (#E202, #Q4896).
 *
 * - Registers as `JobKeyService`'s `ChatToolApprovalGate`.
 * - Matches one-shot grants on `(sessionId, userId, tool, argumentsHash)`,
 *   never `jobId` alone, so approvals survive across `--resume` restarts.
 * - Atomically consumes an approved grant (`status: "approved" -> "consumed"`)
 *   so a grant can never run twice and altered arguments are re-held.
 * - Audits decisions directly under `LoreAudits.assistant` (`approve`/`deny`).
 */
export class ChatPendingCallService implements ChatToolApprovalGate {
  /**
   * How long a pending card or approved one-shot grant stays valid (24 hours).
   */
  public static readonly TTL_MS = 24 * 60 * 60 * 1000;

  protected readonly alepha = $inject(Alepha);
  protected readonly pendingCalls = $repository(chatPendingCalls);
  protected readonly sessions = $repository(chatSessions);
  protected readonly messages = $repository(chatMessages);
  protected readonly rooms = $repository(chatRooms);
  protected readonly roomService = $inject(ChatRoomService);
  protected readonly hostSessions = $inject(ChatHostSessions);
  protected readonly writeRights = $inject(ChatWriteRights);
  protected readonly keys = $inject(JobKeyService);
  protected readonly audits = $inject(ChatAudits);
  protected readonly audience = $inject(ChatAudience);
  protected readonly credentials = $inject(ChatCredentials);
  protected readonly live = $inject(ChatLive);
  protected readonly roster = $inject(ProjectRoster);
  protected readonly security = $inject(SecurityProvider);
  protected readonly members = $inject(ProjectSecurityService);
  protected readonly dateTime = $inject(DateTimeProvider);

  constructor() {
    this.keys.registerChatApprovalGate(this);
  }

  /**
   * Called by `JobKeyService` on `mcp:tool:call:begin` when a chat job key
   * invokes a tool requiring confirmation.
   */
  public async checkOrHold(input: {
    key: JobKey;
    tool: string;
    args: Record<string, unknown>;
    argumentsHash: string;
  }): Promise<
    | { kind: "approved"; grant: ChatToolApprovalGrant }
    | { kind: "held"; message: string }
  > {
    const sessionId = input.key.chatSessionId;
    if (!sessionId) {
      throw new ForbiddenError("Missing chat session scope on job key");
    }
    const nowIso = this.dateTime.nowISOString();

    // 1. Look for a live approved one-shot grant matching exact (sessionId, userId, tool, argumentsHash).
    const candidates = await this.pendingCalls.findMany({
      where: {
        sessionId: { eq: sessionId },
        userId: { eq: input.key.userId },
        tool: { eq: input.tool },
        argumentsHash: { eq: input.argumentsHash },
        status: { eq: "approved" },
        expiresAt: { gt: nowIso },
      },
      orderBy: [{ column: "createdAt", direction: "desc" }],
      limit: 5,
    });

    for (const candidate of candidates) {
      // Atomically consume so concurrent calls cannot reuse one approval.
      const consumed = await this.pendingCalls.updateMany(
        { id: { eq: candidate.id }, status: { eq: "approved" } },
        { status: "consumed" },
      );
      if (consumed.length > 0) {
        return {
          kind: "approved",
          grant: {
            callId: candidate.id,
            approvedBy: candidate.userId,
            sessionId: candidate.sessionId,
            tool: candidate.tool,
          },
        };
      }
    }

    // 2. No active grant -> hold the call in `chat_pending_calls` and pause the active answer.
    const session = await this.sessions.findOne({
      where: { sessionId: { eq: sessionId } },
    });
    if (!session || !session.activeAnswerId) {
      throw new ForbiddenError(
        `Tool '${input.tool}' requires member confirmation, but no active chat turn was found`,
      );
    }

    const [answer, room] = await Promise.all([
      this.messages.findOne({ where: { id: { eq: session.activeAnswerId } } }),
      this.rooms.findOne({ where: { id: { eq: session.roomId } } }),
    ]);
    if (!answer || !room) {
      throw new ForbiddenError(
        `Tool '${input.tool}' requires member confirmation, but its room message was not found`,
      );
    }

    // Never overwrite an already-held confirmation card on the same reply (#Q4896).
    const existingPending =
      answer.agentRun?.status === "paused"
        ? true
        : Boolean(
            await this.pendingCalls.findOne({
              where: {
                messageId: { eq: answer.id },
                status: { eq: "pending" },
              },
            }),
          );
    if (existingPending) {
      return {
        kind: "held",
        message:
          "Another write on this reply is already waiting for approval on the confirmation card in Lore. Wait for that decision, then request this action one at a time.",
      };
    }

    const expiresAt = new Date(
      this.dateTime.nowMillis() + ChatPendingCallService.TTL_MS,
    ).toISOString();

    const pending = await this.pendingCalls.create({
      projectId: input.key.projectId,
      roomId: session.roomId,
      messageId: answer.id,
      sessionId,
      jobId: input.key.jobId,
      userId: input.key.userId,
      tool: input.tool,
      arguments: input.args,
      argumentsHash: input.argumentsHash,
      status: "pending",
      expiresAt,
    });

    const mask = await this.credentials.maskOf(session.roomId);
    const updated = await this.messages.updateById(answer.id, {
      agentRun: {
        ...(answer.agentRun ?? {
          status: "paused",
          mentionerId: input.key.userId,
        }),
        status: "paused",
        mentionerId: input.key.userId,
        jobId: input.key.jobId,
        callId: pending.id,
        tool: input.tool,
        input: mask.value(input.args),
      },
    });
    await this.publish(room, updated);

    const memberLabel = await this.memberLabelOf(
      input.key.projectId,
      input.key.userId,
    );
    return {
      kind: "held",
      message: `Waiting for ${memberLabel}'s approval on the confirmation card in Lore. Do not retry this call; tell the member what you asked to do and wait.`,
    };
  }

  /**
   * Handles a member clicking Approve or Deny on a host-session confirmation
   * card (#Q4896).
   *
   * Returns `false` when the message's `callId` does not belong to
   * `chat_pending_calls` so `BotRunner.decide()` can fall back to legacy
   * Alepha AI runs until #Q4899 removes Alepha AI.
   */
  public async decide(
    projectId: number,
    roomId: string,
    messageId: string,
    user: UserAccountToken,
    decision: "approve" | "deny",
  ): Promise<boolean> {
    const room = await this.roomService.visibleRoom(projectId, roomId, user.id);
    const answer = await this.messages.findOne({
      where: { id: { eq: messageId } },
    });
    if (!answer || answer.roomId !== room.id || !answer.agentRun) {
      throw new NotFoundError("Message not found");
    }
    const run = answer.agentRun;
    if (run.mentionerId !== user.id) {
      throw new ForbiddenError(
        "Only the member who asked the agent decides what it may write",
      );
    }
    if (run.status !== "paused" || !run.callId) {
      throw new ConflictError("This answer is not waiting for a decision");
    }

    const pending = await this.pendingCalls.findOne({
      where: { id: { eq: run.callId } },
    });
    if (!pending) {
      // Legacy Alepha AI callId (removed in #Q4899).
      return false;
    }

    // Re-verify caller still holds `ai:chat` and project membership (#Q4783, #Q4896).
    if (
      !this.security.checkUserPermission(user, LorePermissions.AI_CHAT)
        .isAuthorized
    ) {
      throw new ForbiddenError(
        "You need the ai:chat permission to approve or deny agent writes",
      );
    }
    if (!(await this.members.isMemberById(projectId, user.id))) {
      throw new ForbiddenError(
        "Only members of this project may approve or deny agent writes",
      );
    }

    // Whichever page the answer comes from.
    if (await this.writeRights.writesIn(room, user.id)) {
      await this.writeRights.assert(projectId, user.id);
    }

    if (
      pending.projectId !== projectId ||
      pending.messageId !== messageId ||
      pending.userId !== user.id ||
      pending.status !== "pending"
    ) {
      throw new ConflictError("This answer is not waiting for a decision");
    }

    const nowIso = this.dateTime.nowISOString();
    if (pending.expiresAt <= nowIso) {
      const expired = await this.pendingCalls.updateMany(
        { id: { eq: pending.id }, status: { eq: "pending" } },
        { status: "denied", decidedAt: nowIso },
      );
      if (expired.length === 0) {
        throw new ConflictError("This confirmation card was already decided");
      }
      const existingBody = answer.body?.trimEnd() ?? "";
      const note = "_This confirmation card expired._";
      const expiredAnswer = await this.messages.updateById(answer.id, {
        body: existingBody ? `${existingBody}\n\n${note}` : note,
        agentRun: {
          status: "failed",
          mentionerId: run.mentionerId,
          ...(run.jobId ? { jobId: run.jobId } : {}),
          ...(run.tools?.length ? { tools: run.tools } : {}),
        },
      });
      await this.publish(room, expiredAnswer);
      throw new ConflictError("This confirmation card has expired");
    }

    const session = await this.sessions.findOne({
      where: { sessionId: { eq: pending.sessionId } },
    });
    if (!session) {
      throw new ConflictError("This chat session can no longer be resumed");
    }
    if (session.activeAnswerId && session.activeAnswerId !== answer.id) {
      throw new ConflictError(
        "Wait for the agent's current reply to finish before deciding this card",
      );
    }

    // Atomically transition pending -> approved / denied so double-clicks cannot race.
    const nextStatus = decision === "approve" ? "approved" : "denied";
    const updatedRows = await this.pendingCalls.updateMany(
      { id: { eq: pending.id }, status: { eq: "pending" } },
      { status: nextStatus, decidedAt: nowIso },
    );
    if (updatedRows.length === 0) {
      throw new ConflictError("This confirmation card was already decided");
    }

    // Audit directly under `assistant` (`approve` / `deny`) without `ai:call:decided`.
    await this.audits.assistant.logSuccess(decision, {
      ...auditActor(user),
      ...auditScope(projectId),
      resourceType: "tool",
      resourceId: pending.tool,
      description: pending.tool,
      metadata: {
        sessionId: pending.sessionId,
        callId: pending.id,
        fields: Object.keys(pending.arguments ?? {}),
      },
    });

    const memberLabel =
      user.name ??
      user.username ??
      (await this.memberLabelOf(projectId, user.id));
    const note =
      decision === "approve"
        ? `Approved by ${memberLabel}: run ${pending.tool} now with the exact same arguments.`
        : `Denied by ${memberLabel}: do not run ${pending.tool}.`;

    await this.hostSessions.sendDecisionNote(session, answer, room, user, note);
    return true;
  }

  protected async memberLabelOf(
    projectId: number,
    userId: string,
  ): Promise<string> {
    const members = await this.roster.of(projectId);
    return members.find((it) => it.userId === userId)?.label ?? "the member";
  }

  protected async publish(room: ChatRoom, message: ChatMessage): Promise<void> {
    const [resource] = await this.alepha
      .inject(ChatMessageService)
      .decorate([message]);
    await this.live.send(await this.audience.of(room), {
      type: "message.updated",
      projectId: room.projectId,
      roomId: room.id,
      message: resource!,
    });
  }
}
